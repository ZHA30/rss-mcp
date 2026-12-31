import { Hono } from 'hono';
import { StreamableHTTPTransport } from '@hono/mcp';
import type { Env } from './env';
import { bearerAuthMiddleware, verifyFeedAccess } from './auth/bearer';
import { purgeExpiredOAuthRecords, registerOAuthRoutes } from './auth/oauth';
import { resolveEffectiveFeedToken } from './auth/security';
import { registerAdminRoutes } from './api/admin';
import { createMcpServer } from './mcp/server';
import {
  getChannel,
  listChannelsLite,
  purgeExpiredArchivedChannels,
} from './db/channels';
import { listItems } from './db/items';
import { cleanupExpiredLeases } from './db/leases';
import { ensureSchema } from './db/schema';
import { renderRssXml } from './feed/rss';
import { renderJsonFeed } from './feed/json-feed';
import { renderOpml } from './feed/opml';
import { FAVICON_SVG, getFaviconIcoBytes } from './feed/favicon';
import {
  buildFeedHeaders,
  isNotModified,
} from './feed/cache';

/**
 * Shared feed-token pre-check for /opml.xml and /feed/:file.
 * Returns the effective feed token when the request is authorized, otherwise null
 * (callers respond 404 so feed existence is never disclosed).
 */
async function authorizeFeedRequest(
  env: Env,
  request: Request,
  queryToken: string | undefined,
): Promise<string | null> {
  if (!queryToken?.trim() && !request.headers.get('Authorization')?.trim()) {
    return null;
  }
  await ensureSchema(env.DB);
  const effectiveFeedToken = await resolveEffectiveFeedToken(env.DB);
  const valid = await verifyFeedAccess(request, queryToken, effectiveFeedToken);
  return valid && effectiveFeedToken ? effectiveFeedToken : null;
}

export const app = new Hono<{ Bindings: Env }>();

// Health check
app.get('/health', (c) => c.json({ ok: true }));

// OAuth 2.1 Discovery, DCR, Authorize & Token endpoints
registerOAuthRoutes(app);

// Web Admin Console API
registerAdminRoutes(app);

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
  const effectiveFeedToken = await resolveEffectiveFeedToken(c.env.DB);
  const server = createMcpServer(c.env, origin, effectiveFeedToken);
  const transport = new StreamableHTTPTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);
  return transport.handleRequest(c);
});

// Authenticated OPML 2.0 export (GET + HEAD)
app.on(['GET', 'HEAD'], '/opml.xml', async (c) => {
  const effectiveFeedToken = await authorizeFeedRequest(c.env, c.req.raw, c.req.query('token'));
  if (!effectiveFeedToken) {
    return c.text('Not Found', 404);
  }

  const headers = new Headers({
    'Content-Type': 'application/xml; charset=utf-8',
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

  const channels = await listChannelsLite(c.env.DB, { status, tag });
  const origin = new URL(c.req.url).origin;
  const body = renderOpml(channels, origin, effectiveFeedToken, { groupByTag });
  return new Response(body, { status: 200, headers });
});

// Authenticated RSS 2.0 XML and JSON Feed 1.1 endpoints (GET + HEAD)
app.on(['GET', 'HEAD'], '/feed/:file', async (c) => {
  const file = c.req.param('file');
  const match = /^([a-z0-9-]+)\.(xml|json)$/.exec(file);
  if (!match) {
    return c.text('Not Found', 404);
  }

  const effectiveFeedToken = await authorizeFeedRequest(c.env, c.req.raw, c.req.query('token'));
  if (!effectiveFeedToken) {
    return c.text('Not Found', 404);
  }

  const slug = match[1]!;
  const format = match[2] as 'xml' | 'json';

  const channel = await getChannel(c.env.DB, slug);
  if (!channel || channel.status === 'archived') {
    return c.text('Not Found', 404);
  }

  const origin = new URL(c.req.url).origin;
  const headers = buildFeedHeaders(channel, format);
  const etag = headers.get('ETag')!;

  // Check conditional request headers BEFORE querying items
  if (isNotModified(c.req.raw, etag, channel.updated_at)) {
    return new Response(null, {
      status: 304,
      headers,
    });
  }

  if (c.req.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  const items = await listItems(c.env.DB, slug, {
    limit: channel.max_items,
    includeContent: true,
  });

  const body =
    format === 'xml'
      ? renderRssXml(channel, items, origin)
      : renderJsonFeed(channel, items, origin);

  return new Response(body, { status: 200, headers });
});

// Static Web Admin Console assets (Cloudflare Workers Assets binding) with fallback
app.all('*', async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  if (c.req.path === '/') {
    return c.html(`<!doctype html>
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
</html>`);
  }
  return c.text('Not Found', 404);
});

export default {
  fetch: app.fetch,
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    await ensureSchema(env.DB);
    const [purged] = await Promise.all([
      purgeExpiredArchivedChannels(env.DB),
      purgeExpiredOAuthRecords(env.DB),
      cleanupExpiredLeases(env.DB),
    ]);
    if (purged.length > 0) {
      console.log(`Purged ${purged.length} expired archived channel(s): ${purged.join(', ')}`);
    }
  },
};
