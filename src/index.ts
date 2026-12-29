import { Hono, type Context } from 'hono';
import { StreamableHTTPTransport } from '@hono/mcp';
import type { Env } from './env';
import { bearerAuthMiddleware, verifyFeedAccess } from './auth/bearer';
import { createMcpServer } from './mcp/server';
import { getChannel, listChannelsLite } from './db/channels';
import { listItems } from './db/items';
import { ensureSchema } from './db/schema';
import { renderRssXml } from './feed/rss';
import { renderJsonFeed } from './feed/json-feed';
import { renderOpml } from './feed/opml';
import { FAVICON_SVG, getFaviconIcoBytes } from './feed/favicon';
import {
  buildEtag,
  buildFeedHeaders,
  getEdgeCacheKey,
  isNotModified,
} from './feed/cache';

function getExecutionCtx(c: Context<{ Bindings: Env }>): Pick<ExecutionContext, 'waitUntil'> {
  try {
    return c.executionCtx;
  } catch {
    return {
      waitUntil: () => {},
    };
  }
}

function getDefaultCache(): Cache | undefined {
  if (typeof caches === 'undefined') {
    return undefined;
  }
  return (caches as CacheStorage & { default?: Cache }).default;
}

export const app = new Hono<{ Bindings: Env }>();

// Health check
app.get('/health', (c) => c.json({ ok: true }));

app.get('/', (c) => c.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>rss-mcp</title>
  <link rel="icon" href="/favicon.ico?v=2" sizes="16x16 32x32 48x48 64x64 128x128 256x256">
  <link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml" sizes="any">
</head>
<body>
  <h1>rss-mcp</h1>
  <p><a href="https://github.com/ZHA30/rss-mcp">Documentation</a></p>
</body>
</html>`));

// Site favicons (GET + HEAD)
app.on(['GET', 'HEAD'], '/favicon.ico', (c) => {
  const bytes = getFaviconIcoBytes();
  const headers = new Headers({
    'Content-Type': 'image/x-icon',
    'Cache-Control': 'public, max-age=604800, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
  return new Response(c.req.method === 'HEAD' ? null : bytes, {
    status: 200,
    headers,
  });
});

app.on(['GET', 'HEAD'], '/favicon.svg', (c) => {
  const headers = new Headers({
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Cache-Control': 'public, max-age=604800, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
  return new Response(c.req.method === 'HEAD' ? null : FAVICON_SVG, {
    status: 200,
    headers,
  });
});

// Stateless Streamable HTTP MCP endpoint
app.all('/mcp', bearerAuthMiddleware, async (c) => {
  await ensureSchema(c.env.DB);
  const origin = new URL(c.req.url).origin;
  const ctx = getExecutionCtx(c);
  const server = createMcpServer(c.env, origin, ctx);
  const transport = new StreamableHTTPTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);
  return transport.handleRequest(c);
});

// Authenticated OPML 2.0 export (GET + HEAD)
app.on(['GET', 'HEAD'], '/opml.xml', async (c) => {
  const valid = await verifyFeedAccess(
    c.req.raw,
    c.req.query('token'),
    c.env.FEED_TOKEN,
  );
  if (!valid) {
    return c.text('Not Found', 404);
  }

  const headers = new Headers({
    'Content-Type': 'text/x-opml; charset=utf-8',
    'Cache-Control': 'private, no-cache',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });

  if (c.req.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  const rawStatus = c.req.query('status');
  const status = rawStatus === 'active' || rawStatus === 'paused' ? rawStatus : undefined;
  const tag = c.req.query('tag')?.trim() || undefined;
  const groupByTag = c.req.query('group_by') === 'tag';

  await ensureSchema(c.env.DB);
  const channels = await listChannelsLite(c.env.DB, { status, tag });
  const origin = new URL(c.req.url).origin;
  const body = renderOpml(channels, origin, c.env.FEED_TOKEN!.trim(), { groupByTag });
  return new Response(body, { status: 200, headers });
});

// RSS 2.0 XML and JSON Feed 1.1 endpoints (GET + HEAD)
app.on(['GET', 'HEAD'], '/feed/:file', async (c) => {
  const file = c.req.param('file');
  const match = /^([a-z0-9-]+)\.(xml|json)$/.exec(file);
  if (!match) {
    return c.text('Not Found', 404);
  }

  const slug = match[1]!;
  const format = match[2] as 'xml' | 'json';

  await ensureSchema(c.env.DB);
  const channel = await getChannel(c.env.DB, slug);
  if (!channel || channel.status === 'archived') {
    return c.text('Not Found', 404);
  }

  const origin = new URL(c.req.url).origin;
  const etag = buildEtag(slug, channel.version);

  if (channel.is_private) {
    const valid = await verifyFeedAccess(
      c.req.raw,
      c.req.query('token'),
      c.env.FEED_TOKEN,
    );
    if (!valid) {
      return c.text('Not Found', 404);
    }
  } else {
    const cache = getDefaultCache();
    if (cache) {
      const cacheKey = getEdgeCacheKey(origin, slug, format);
      const cached = await cache.match(cacheKey);
      if (cached && cached.headers.get('ETag') === etag) {
        if (isNotModified(c.req.raw, etag, channel.updated_at)) {
          return new Response(null, {
            status: 304,
            headers: buildFeedHeaders(channel, format),
          });
        }
        if (c.req.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: cached.headers,
          });
        }
        return cached;
      }
    }
  }

  // Check conditional request headers BEFORE querying items
  if (isNotModified(c.req.raw, etag, channel.updated_at)) {
    return new Response(null, {
      status: 304,
      headers: buildFeedHeaders(channel, format),
    });
  }

  const items = await listItems(c.env.DB, slug, {
    limit: channel.max_items,
    includeContent: true,
  });

  const body =
    format === 'xml'
      ? renderRssXml(channel, items, origin)
      : renderJsonFeed(channel, items, origin);

  const headers = buildFeedHeaders(channel, format);
  const fullResponse = new Response(body, { status: 200, headers });
  const isHead = c.req.method === 'HEAD';

  if (!channel.is_private) {
    const cache = getDefaultCache();
    if (cache) {
      const cacheKey = getEdgeCacheKey(origin, slug, format);
      getExecutionCtx(c).waitUntil(
        cache.put(cacheKey, isHead ? fullResponse : fullResponse.clone()),
      );
    }
  }

  if (isHead) {
    return new Response(null, { status: 200, headers });
  }

  return fullResponse;
});

export default app;
