import './apply-migrations';
import { beforeEach, describe, expect, it } from 'vitest';
import { env, SELF } from 'cloudflare:test';
import {
  AUTH_FEED_TOKEN_KEY,
  AUTH_MCP_TOKEN_ENABLED_KEY,
  AUTH_MCP_TOKEN_KEY,
} from '../src/auth/security';

const MCP_TOKEN = 'test-mcp-token';
const FEED_TOKEN = 'test-feed-token';
const ORIGIN = 'https://rss.example.test';

interface JsonRpcResponse<T = unknown> {
  jsonrpc: '2.0';
  id: number | string;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

interface McpToolCallResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

async function mcpRequest<T = unknown>(
  method: string,
  params?: Record<string, unknown>,
  opts?: { apiKey?: string; origin?: string; id?: number },
): Promise<{ status: number; body: JsonRpcResponse<T> }> {
  const origin = opts?.origin ?? ORIGIN;
  const apiKey = opts?.apiKey ?? MCP_TOKEN;
  const res = await SELF.fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: opts?.id ?? 1,
      method,
      ...(params !== undefined ? { params } : {}),
    }),
  });
  const body = (await res.json()) as JsonRpcResponse<T>;
  return { status: res.status, body };
}

async function callTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown> = {},
  opts?: { apiKey?: string; origin?: string },
): Promise<{ isError: boolean; data: T }> {
  const { status, body } = await mcpRequest<McpToolCallResult>(
    'tools/call',
    { name, arguments: args },
    opts,
  );
  expect(status).toBe(200);
  expect(body.error).toBeUndefined();
  const result = body.result!;
  const text = result.content[0]?.text ?? '{}';
  let data: T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    data = { error: text } as T;
  }
  return {
    isError: Boolean(result.isError),
    data,
  };
}

beforeEach(async () => {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM revisions'),
    env.DB.prepare('DELETE FROM items'),
    env.DB.prepare('DELETE FROM channels'),
    env.DB.prepare('DELETE FROM settings'),
    env.DB.prepare('INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, ?, ?)').bind(
      AUTH_MCP_TOKEN_KEY,
      MCP_TOKEN,
      '2026.12.31.1',
      now,
    ),
    env.DB.prepare('INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, ?, ?)').bind(
      AUTH_MCP_TOKEN_ENABLED_KEY,
      'true',
      '2026.12.31.1',
      now,
    ),
    env.DB.prepare('INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, ?, ?)').bind(
      AUTH_FEED_TOKEN_KEY,
      FEED_TOKEN,
      '2026.12.31.1',
      now,
    ),
  ]);
});

describe('HTTP health and MCP auth', () => {
  it('GET /health returns 200 { ok: true }', async () => {
    const res = await SELF.fetch(`${ORIGIN}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('enforces Bearer auth on /mcp with MCP_TOKEN', async () => {
    const noAuth = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(noAuth.status).toBe(401);
    expect(await noAuth.json()).toEqual({ error: 'Unauthorized' });

    const badAuth = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer invalid-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(badAuth.status).toBe(401);

    const authRes = await mcpRequest('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    expect(authRes.status).toBe(200);
    expect(authRes.body.result).toMatchObject({
      serverInfo: { name: 'rss-mcp', version: '0.1.0' },
    });

    // Stateless JSON-response mode rejects GET /mcp SSE probes cleanly to avoid hanging connections.
    const getMcp = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${MCP_TOKEN}`,
        Accept: 'text/event-stream',
      },
    });
    expect(getMcp.status).toBe(405);
    expect(getMcp.headers.get('Allow')).toBe('POST, DELETE, OPTIONS');
  });
});

describe('MCP tools, resources, and end-to-end feed serving', () => {
  it('lists all 16 tools with expected annotations and guardrail description', async () => {
    const { status, body } = await mcpRequest<{
      tools: Array<{
        name: string;
        description?: string;
        annotations?: Record<string, boolean>;
      }>;
    }>('tools/list');

    expect(status).toBe(200);
    const tools = body.result!.tools;
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'acquire_lease',
      'delete_items',
      'get_channel',
      'get_global_instructions',
      'get_revision',
      'get_started',
      'list_channels',
      'list_items',
      'publish_items',
      'release_lease',
      'rename_channel',
      'rollback_channel',
      'search_items',
      'set_channel_status',
      'set_global_instructions',
      'upsert_channel',
    ]);

    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.get('get_started')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('acquire_lease')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('release_lease')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('list_channels')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('get_channel')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('list_items')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('upsert_channel')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('upsert_channel')?.description).toContain('NO server defaults');
    expect(byName.get('upsert_channel')?.description).toContain('patch semantics');
    expect(byName.get('upsert_channel')?.description).toContain('override global instructions');
    expect(byName.get('set_channel_status')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('delete_items')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(byName.get('rollback_channel')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(byName.get('get_global_instructions')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('set_global_instructions')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('rename_channel')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(byName.get('search_items')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(byName.get('get_revision')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });

    const publishTool = byName.get('publish_items');
    expect(publishTool?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(publishTool?.description).toContain('per-item action');
    expect(publishTool?.description).toContain('published_at_source');
    expect(publishTool?.description).toContain('new version');
    expect(publishTool?.description).not.toContain('call list_channels');
    expect(publishTool?.description).not.toContain('known_global_version');
  });

  it('supports channel creation, resources/read, publishing, item listing, rollback, and status lifecycle', async () => {
    // 1. Reject creating a channel when any of the 5 required config fields is missing
    const missingRequired = await callTool<{
      error: string;
      code?: string;
      missing_fields?: string[];
    }>('upsert_channel', {
      channel: 'ai-news',
      title: 'AI News',
      description: 'Daily AI digest',
    });
    expect(missingRequired.isError).toBe(true);
    expect(missingRequired.data.code).toBe('INVALID_INPUT');
    expect(missingRequired.data.missing_fields).toEqual([
      'max_items',
      'language',
      'tags',
    ]);

    const missingMaxItemsAndLang = await callTool<{
      error: string;
      code?: string;
      missing_fields?: string[];
    }>('upsert_channel', {
      channel: 'ai-news',
      title: 'AI News',
      description: 'Daily AI digest',
      tags: ['ai'],
    });
    expect(missingMaxItemsAndLang.isError).toBe(true);
    expect(missingMaxItemsAndLang.data.code).toBe('INVALID_INPUT');
    expect(missingMaxItemsAndLang.data.missing_fields).toEqual(['max_items', 'language']);

    const missingTags = await callTool<{
      error: string;
      code?: string;
      missing_fields?: string[];
    }>('upsert_channel', {
      channel: 'ai-news',
      title: 'AI News',
      description: 'Daily AI digest',
      max_items: 50,
      language: 'en-US',
    });
    expect(missingTags.isError).toBe(true);
    expect(missingTags.data.code).toBe('INVALID_INPUT');
    expect(missingTags.data.missing_fields).toEqual(['tags']);

    // 1b. Reject unsafe URL schemes (e.g. javascript:) for site_url and item link
    const unsafeSiteUrl = await callTool('upsert_channel', {
      channel: 'ai-news',
      title: 'AI News',
      description: 'Daily AI digest',
      max_items: 50,
      language: 'en-US',
      tags: ['ai'],
      site_url: 'javascript:alert(1)',
    });
    expect(unsafeSiteUrl.isError).toBe(true);

    // 2. Create channels with all 5 required fields (all feeds use FEED_TOKEN)
    const aiCreate = await callTool<{
      created: boolean;
      version: string;
      pruned: number;
      channel: {
        slug: string;
        version: string;
        max_items: number;
        language: string;
        tags: string[];
        archived_at: string | null;
        purge_after: string | null;
        feed_url: string;
        json_feed_url: string;
      };
    }>('upsert_channel', {
      channel: 'ai-news',
      title: 'AI News',
      description: 'Daily AI digest',
      max_items: 50,
      language: 'en-US',
      tags: ['ai', 'tech'],
    });
    expect(aiCreate.isError).toBe(false);
    expect(aiCreate.data.created).toBe(true);
    expect(aiCreate.data.pruned).toBe(0);
    expect('feed_url' in aiCreate.data).toBe(false);
    expect('json_feed_url' in aiCreate.data).toBe(false);
    expect(aiCreate.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.1$/);
    expect(aiCreate.data.channel.version).toBe(aiCreate.data.version);
    expect(aiCreate.data.channel.max_items).toBe(50);
    expect(aiCreate.data.channel.language).toBe('en-US');
    expect(aiCreate.data.channel.tags).toEqual(['ai', 'tech']);
    expect(aiCreate.data.channel.archived_at).toBeNull();
    expect(aiCreate.data.channel.purge_after).toBeNull();
    expect(aiCreate.data.channel.feed_url).toBe(`${ORIGIN}/feed/ai-news.xml`);
    expect(aiCreate.data.channel.json_feed_url).toBe(`${ORIGIN}/feed/ai-news.json`);

    const notesCreate = await callTool<{
      created: boolean;
      pruned: number;
      channel: { slug: string; tags: string[]; feed_url: string; json_feed_url: string };
    }>('upsert_channel', {
      channel: 'secret-notes',
      title: 'Secret Notes',
      description: 'Private research feed',
      max_items: 30,
      language: 'zh-CN',
      tags: [],
    });
    expect(notesCreate.isError).toBe(false);
    expect(notesCreate.data.pruned).toBe(0);
    expect(notesCreate.data.channel.tags).toEqual([]);
    expect(notesCreate.data.channel.feed_url).toBe(`${ORIGIN}/feed/secret-notes.xml`);
    expect(notesCreate.data.channel.json_feed_url).toBe(
      `${ORIGIN}/feed/secret-notes.json`,
    );

    // 2b. Patch-update an existing channel with partial fields preserves all other fields
    const patchSecret = await callTool<{
      created: boolean;
      version: number;
      pruned: number;
      channel: { title: string; description: string; max_items: number; language: string; tags: string[] };
    }>('upsert_channel', {
      channel: 'secret-notes',
      max_items: 40,
    });
    expect(patchSecret.isError).toBe(false);
    expect(patchSecret.data.created).toBe(false);
    expect(patchSecret.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.2$/);
    expect(patchSecret.data.pruned).toBe(0);
    expect(patchSecret.data.channel.max_items).toBe(40);
    expect(patchSecret.data.channel.title).toBe('Secret Notes');
    expect(patchSecret.data.channel.language).toBe('zh-CN');

    // 3. Verify resources/list and resources/read (rss://channels)
    const resList = await mcpRequest<{ resources: Array<{ uri: string }> }>('resources/list');
    const resourceUris = resList.body.result!.resources.map((r) => r.uri);
    expect(resourceUris).toContain('rss://channels');
    expect(resourceUris).toContain('rss://instructions');

    const resRead = await mcpRequest<{
      contents: Array<{ uri: string; mimeType: string; text: string }>;
    }>('resources/read', { uri: 'rss://channels' });
    const resourceDirectory = JSON.parse(resRead.body.result!.contents[0]!.text) as {
      global_instructions: { configured: boolean; version: string | null; updated_at: string | null };
      channels: Array<{ slug: string; feed_url: string }>;
      count: number;
    };
    expect(resourceDirectory.global_instructions).toEqual({
      configured: false,
      version: null,
      updated_at: null,
      length: 0,
      max_length: 8000,
      remaining: 8000,
    });
    expect(resourceDirectory.count).toBe(2);
    expect('opml_url' in resourceDirectory).toBe(false);
    expect(resourceDirectory.channels.map((c) => c.slug).sort()).toEqual([
      'ai-news',
      'secret-notes',
    ]);

    // 4. Publishing to an unknown channel returns error with available_channels
    const unknownPub = await callTool<{
      error: string;
      code: string;
      channel?: string;
      available_channels?: string[];
    }>('publish_items', {
      channel: 'nonexistent-slug',
      items: [{ title: 'Oops', content_md: 'Hello' }],
    });
    expect(unknownPub.isError).toBe(true);
    expect(unknownPub.data.code).toBe('CHANNEL_NOT_FOUND');
    expect(unknownPub.data.channel).toBe('nonexistent-slug');
    expect(unknownPub.data.available_channels).toContain('ai-news');

    // 4b. Reject unsafe URL scheme in publish_items link
    const unsafeItemLink = await callTool('publish_items', {
      channel: 'ai-news',
      items: [
        {
          title: 'Bad Link',
          content_md: 'Body',
          link: 'javascript:alert(1)',
        },
      ],
    });
    expect(unsafeItemLink.isError).toBe(true);

    // 5. Publish Markdown items and verify idempotent update + no-op unchanged
    const pub1 = await callTool<{
      version: number;
      inserted: number;
      updated: number;
      unchanged: number;
      pruned: number;
      feed_url: string;
      items: Array<{ guid: string; action: string }>;
    }>('publish_items', {
      channel: 'ai-news',
      items: [
        {
          guid: 'post-1',
          title: 'First Post',
          link: 'https://example.org/posts/1',
          content_md: '# Hello\n\nSafe **Markdown** with <script>alert(1)</script> stripped.',
          published_at: '2026-06-01T10:00:00Z',
          author: 'Alice',
          summary: '   ',
        },
        {
          guid: 'post-2',
          title: 'Second Post',
          content_md: 'Another update.',
          published_at: '2026-06-02T10:00:00Z',
        },
      ],
    });
    expect(pub1.isError).toBe(false);
    expect(pub1.data.inserted).toBe(2);
    expect(pub1.data.updated).toBe(0);
    expect(pub1.data.unchanged).toBe(0);
    expect(pub1.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.2$/);

    const pubUpdate = await callTool<{
      inserted: number;
      updated: number;
      unchanged: number;
      version: number;
      version_tag: string;
    }>('publish_items', {
      channel: 'ai-news',
      items: [
        {
          guid: 'post-1',
          title: 'First Post (Updated)',
          link: 'https://example.org/posts/1',
          content_md: 'Updated **content**.',
        },
      ],
    });
    expect(pubUpdate.isError).toBe(false);
    expect(pubUpdate.data.inserted).toBe(0);
    expect(pubUpdate.data.updated).toBe(1);
    expect(pubUpdate.data.unchanged).toBe(0);
    expect(pubUpdate.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.3$/);

    // 5b. Re-publishing identical item is a no-op: unchanged > 0 and version + version_tag stay 3
    const pubNoOp = await callTool<{
      inserted: number;
      updated: number;
      unchanged: number;
      version: number;
      version_tag: string;
      items: Array<{ guid: string; action: string }>;
    }>('publish_items', {
      channel: 'ai-news',
      items: [
        {
          guid: 'post-1',
          title: 'First Post (Updated)',
          link: 'https://example.org/posts/1',
          content_md: 'Updated **content**.',
        },
      ],
    });
    expect(pubNoOp.isError).toBe(false);
    expect(pubNoOp.data.inserted).toBe(0);
    expect(pubNoOp.data.updated).toBe(0);
    expect(pubNoOp.data.unchanged).toBe(1);
    expect(pubNoOp.data.version).toBe(pubUpdate.data.version);
    expect(pubNoOp.data.items[0]?.action).toBe('unchanged');

    // 5c. list_channels returns global_instructions metadata and recent_titles (no opml_url or token)
    const listed = await callTool<{
      global_instructions: { configured: boolean; version: string | null; updated_at: string | null };
      channels: Array<{ slug: string; recent_titles: string[]; feed_url: string }>;
    }>('list_channels');
    expect(listed.isError).toBe(false);
    expect(listed.data.global_instructions).toEqual({
      configured: false,
      version: null,
      updated_at: null,
      length: 0,
      max_length: 8000,
      remaining: 8000,
    });
    expect('opml_url' in listed.data).toBe(false);
    expect(listed.data.channels.every((ch) => !ch.feed_url.includes('token='))).toBe(true);
    const aiChannel = listed.data.channels.find((ch) => ch.slug === 'ai-news');
    expect(aiChannel?.recent_titles).toEqual(['Second Post', 'First Post (Updated)']);
    const secretChannel = listed.data.channels.find((ch) => ch.slug === 'secret-notes');
    expect(secretChannel?.recent_titles).toEqual([]);

    // 6. list_items with and without include_content (and pagination metadata)
    const listNoContent = await callTool<{
      total_count: number;
      has_more: boolean;
      items: Array<{ guid: string; title: string; content_md?: string; content_html?: string }>;
    }>('list_items', { channel: 'ai-news' });
    expect(listNoContent.isError).toBe(false);
    expect(listNoContent.data.total_count).toBe(2);
    expect(listNoContent.data.has_more).toBe(false);
    expect(listNoContent.data.items).toHaveLength(2);
    expect(listNoContent.data.items[0]?.content_md).toBeUndefined();
    expect(listNoContent.data.items[0]?.content_html).toBeUndefined();

    const listWithContent = await callTool<{
      total_count: number;
      has_more: boolean;
      items: Array<{ guid: string; content_format: string; content_md?: string; content_html?: string }>;
    }>('list_items', { channel: 'ai-news', guids: ['post-1'], include_content: true });
    expect(listWithContent.isError).toBe(false);
    expect(listWithContent.data.total_count).toBe(1);
    expect(listWithContent.data.has_more).toBe(false);
    expect(listWithContent.data.items).toHaveLength(1);
    expect(listWithContent.data.items[0]?.content_format).toBe('md');
    expect(listWithContent.data.items[0]?.content_md).toBe('Updated **content**.');
    expect(listWithContent.data.items[0]?.content_html).toBeUndefined();

    // 7. get_channel returns nested channel, global_instructions, recent_items & recent_revisions
    const details = await callTool<{
      channel: { slug: string; feed_url: string };
      global_instructions: { status: string; version: number; updated_at: string | null };
      recent_items: Array<{ guid: string; title: string }>;
      recent_revisions: Array<{ version: number; action: string }>;
    }>('get_channel', { channel: 'ai-news' });
    expect(details.isError).toBe(false);
    expect(details.data.channel.slug).toBe('ai-news');
    expect(details.data.global_instructions).toEqual({
      status: 'empty',
      version: null,
      updated_at: null,
      length: 0,
      max_length: 8000,
      remaining: 8000,
    });
    expect(details.data.recent_items).toHaveLength(2);
    expect(details.data.recent_revisions.length).toBeGreaterThanOrEqual(3);

    // 8. Authenticated feed serving (XML + JSON Feed + HEAD + dynamic origin + 304 ETag + security headers)
    const customOrigin = 'https://feeds.custom-domain.io';
    expect((await SELF.fetch(`${customOrigin}/feed/ai-news.xml`)).status).toBe(404);
    expect((await SELF.fetch(`${customOrigin}/feed/ai-news.json`)).status).toBe(404);

    const xmlRes = await SELF.fetch(`${customOrigin}/feed/ai-news.xml?token=${FEED_TOKEN}`);
    expect(xmlRes.status).toBe(200);
    expect(xmlRes.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    expect(xmlRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(xmlRes.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(xmlRes.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(xmlRes.headers.get('Referrer-Policy')).toBe('no-referrer');
    const etag = xmlRes.headers.get('ETag');
    expect(etag).toBe(`"rss-ai-news-xml-${pubUpdate.data.version}"`);
    const xmlText = await xmlRes.text();
    expect(xmlText).toContain(`href="${customOrigin}/feed/ai-news.xml"`);
    expect(xmlText).not.toContain(FEED_TOKEN);
    expect(xmlText).toContain('First Post (Updated)');
    expect(xmlText).not.toContain('<script>');

    const notModifiedRes = await SELF.fetch(`${customOrigin}/feed/ai-news.xml?token=${FEED_TOKEN}`, {
      headers: { 'If-None-Match': etag! },
    });
    expect(notModifiedRes.status).toBe(304);

    const headRes = await SELF.fetch(`${customOrigin}/feed/ai-news.xml?token=${FEED_TOKEN}`, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');

    const jsonRes = await SELF.fetch(`${customOrigin}/feed/ai-news.json?token=${FEED_TOKEN}`);
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get('Content-Type')).toBe('application/feed+json; charset=utf-8');
    const jsonFeed = (await jsonRes.json()) as {
      version: string;
      feed_url: string;
      items: Array<{ id: string; title: string }>;
    };
    expect(jsonFeed.version).toBe('https://jsonfeed.org/version/1.1');
    expect(jsonFeed.feed_url).toBe(`${customOrigin}/feed/ai-news.json`);
    expect(jsonFeed.items).toHaveLength(2);

    // 9. Feed auth rejection & Bearer auth (404 without/wrong token, 200 with ?token= or Authorization: Bearer)
    await callTool('publish_items', {
      channel: 'secret-notes',
      items: [{ guid: 's1', title: 'Top Secret', content_md: 'Classified.' }],
    });

    const privNoToken = await SELF.fetch(`${ORIGIN}/feed/secret-notes.xml`);
    expect(privNoToken.status).toBe(404);

    const privWrongQueryToken = await SELF.fetch(`${ORIGIN}/feed/secret-notes.xml?token=wrong`);
    expect(privWrongQueryToken.status).toBe(404);

    const privWrongBearer = await SELF.fetch(`${ORIGIN}/feed/secret-notes.xml`, {
      headers: { Authorization: 'Bearer wrong' },
    });
    expect(privWrongBearer.status).toBe(404);

    const privQueryOk = await SELF.fetch(`${ORIGIN}/feed/secret-notes.xml?token=${FEED_TOKEN}`);
    expect(privQueryOk.status).toBe(200);
    expect(privQueryOk.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    expect(privQueryOk.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(privQueryOk.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(privQueryOk.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(privQueryOk.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const privQueryXml = await privQueryOk.text();
    expect(privQueryXml).toContain('Top Secret');
    expect(privQueryXml).not.toContain(FEED_TOKEN);

    const privBearerOk = await SELF.fetch(`${ORIGIN}/feed/secret-notes.xml`, {
      headers: { Authorization: `Bearer ${FEED_TOKEN}` },
    });
    expect(privBearerOk.status).toBe(200);
    expect(privBearerOk.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    expect(privBearerOk.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(privBearerOk.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(privBearerOk.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(privBearerOk.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const privBearerXml = await privBearerOk.text();
    expect(privBearerXml).toContain('Top Secret');
    expect(privBearerXml).not.toContain(FEED_TOKEN);

    // 10. delete_items + rollback_channel (by version_tag string, integer, and unknown tag error)
    const del = await callTool<{ version: number; version_tag: string }>('delete_items', {
      channel: 'ai-news',
      guids: ['post-2'],
    });
    expect(del.isError).toBe(false);
    expect(del.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.4$/);

    const rbUnknown = await callTool<{ code: string; available_revisions?: unknown[] }>(
      'rollback_channel',
      { channel: 'ai-news', target_version: '2099.01.01.99' },
    );
    expect(rbUnknown.isError).toBe(true);
    expect(rbUnknown.data.code).toBe('REVISION_NOT_FOUND');
    expect(Array.isArray(rbUnknown.data.available_revisions)).toBe(true);

    const rb = await callTool<{
      version: number;
      version_tag: string;
      rolled_back_to: number;
      rolled_back_to_tag?: string;
      items_restored: number;
    }>('rollback_channel', {
      channel: 'ai-news',
      target_version: pubUpdate.data.version,
    });
    expect(rb.isError).toBe(false);
    expect(rb.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.5$/);
    expect(rb.data.rolled_back_to).toBe(pubUpdate.data.version);
    expect(rb.data.items_restored).toBe(1);

    // 11. set_channel_status: paused freezes feed & rejects publish; archived returns 404
    const pause = await callTool<{ status: string; version: string }>('set_channel_status', {
      channel: 'ai-news',
      status: 'paused',
    });
    expect(pause.isError).toBe(false);
    expect(pause.data.status).toBe('paused');
    expect(pause.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.6$/);

    const pausedPub = await callTool('publish_items', {
      channel: 'ai-news',
      items: [{ title: 'Blocked', content_md: 'Nope' }],
    });
    expect(pausedPub.isError).toBe(true);

    const pausedFeed = await SELF.fetch(`${ORIGIN}/feed/ai-news.xml?token=${FEED_TOKEN}`);
    expect(pausedFeed.status).toBe(200);

    const archive = await callTool<{
      status: string;
      archived_at: string | null;
      purge_after: string | null;
    }>('set_channel_status', {
      channel: 'ai-news',
      status: 'archived',
    });
    expect(archive.isError).toBe(false);
    expect(archive.data.status).toBe('archived');
    expect(archive.data.archived_at).toBeTruthy();
    expect(archive.data.purge_after).toBeTruthy();

    const archivedFeed = await SELF.fetch(`${ORIGIN}/feed/ai-news.xml?token=${FEED_TOKEN}`);
    expect(archivedFeed.status).toBe(404);
  });

  it('supports content_html publishing, rejects both/neither content_md & content_html, and roundtrips full RSS 2.0 fields', async () => {
    await callTool('upsert_channel', {
      channel: 'translated-feed',
      title: 'Translated Feed',
      description: 'Translated RSS items with full RSS 2.0 metadata',
      max_items: 50,
      language: 'zh-CN',
      tags: ['translation'],
    });

    // Reject providing neither content_md nor content_html
    const neither = await callTool('publish_items', {
      channel: 'translated-feed',
      items: [{ title: 'Missing Content' }],
    });
    expect(neither.isError).toBe(true);

    // Reject providing both content_md and content_html
    const both = await callTool('publish_items', {
      channel: 'translated-feed',
      items: [
        {
          title: 'Conflicting Content',
          content_md: '# Hello',
          content_html: '<h1>Hello</h1>',
        },
      ],
    });
    expect(both.isError).toBe(true);

    // Publish indented raw HTML with XSS stripped + all RSS 2.0 optional fields
    const pubHtml = await callTool<{
      version: number;
      inserted: number;
    }>('publish_items', {
      channel: 'translated-feed',
      items: [
        {
          guid: 'html-post-1',
          title: 'Translated Article',
          link: 'https://blog.example.com/posts/1',
          author: 'Translator Bot',
          categories: ['AI', 'Translation'],
          comments: 'https://blog.example.com/posts/1#comments',
          enclosure: {
            url: 'https://cdn.example.com/episode.mp3',
            length: 654321,
            type: 'audio/mpeg',
          },
          source: {
            title: 'Original Source',
            url: 'https://origin.example.com/rss.xml',
          },
          image: 'https://cdn.example.com/cover.jpg',
          content_html: [
            '<div>',
            '    <p>Indented translated <mark>HTML</mark> with <a href="/docs">relative link</a>.</p>',
            '    <script>alert("xss")</script>',
            '</div>',
          ].join('\n'),
        },
      ],
    });
    expect(pubHtml.isError).toBe(false);
    expect(pubHtml.data.inserted).toBe(1);
    expect(pubHtml.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.2$/);

    // list_items with include_content: true (html items omit content_md)
    const listed = await callTool<{
      items: Array<{
        guid: string;
        content_format: string;
        content_md?: string | null;
        content_html: string;
        categories: string[];
        comments: string | null;
        enclosure: { url: string; length?: number; type: string } | null;
        source: { title: string; url: string } | null;
        image: string | null;
      }>;
    }>('list_items', {
      channel: 'translated-feed',
      include_content: true,
    });
    expect(listed.isError).toBe(false);
    const item = listed.data.items[0]!;
    expect(item.content_format).toBe('html');
    expect(item.content_md).toBeUndefined();
    expect(item.content_html).toContain('<div>');
    expect(item.content_html).toContain('<mark>HTML</mark>');
    expect(item.content_html).toContain('href="https://blog.example.com/docs"');
    expect(item.content_html).not.toContain('<pre>');
    expect(item.content_html).not.toContain('<script');
    expect(item.categories).toEqual(['AI', 'Translation']);
    expect(item.comments).toBe('https://blog.example.com/posts/1#comments');
    expect(item.enclosure).toEqual({
      url: 'https://cdn.example.com/episode.mp3',
      length: 654321,
      type: 'audio/mpeg',
    });
    expect(item.source).toEqual({
      title: 'Original Source',
      url: 'https://origin.example.com/rss.xml',
    });
    expect(item.image).toBe('https://cdn.example.com/cover.jpg');

    // Verify RSS 2.0 XML output
    const xmlRes = await SELF.fetch(`${ORIGIN}/feed/translated-feed.xml?token=${FEED_TOKEN}`);
    expect(xmlRes.status).toBe(200);
    expect(xmlRes.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    const xml = await xmlRes.text();
    expect(xml).toContain('<dc:creator>Translator Bot</dc:creator>');
    expect(xml).toContain('<category>AI</category>');
    expect(xml).toContain('<category>Translation</category>');
    expect(xml).toContain('<comments>https://blog.example.com/posts/1#comments</comments>');
    expect(xml).toContain(
      '<enclosure url="https://cdn.example.com/episode.mp3" length="654321" type="audio/mpeg" />',
    );
    expect(xml).toContain(
      '<source url="https://origin.example.com/rss.xml">Original Source</source>',
    );
    expect(xml).toContain('<media:thumbnail url="https://cdn.example.com/cover.jpg" />');

    // Verify JSON Feed 1.1 output
    const jsonRes = await SELF.fetch(`${ORIGIN}/feed/translated-feed.json?token=${FEED_TOKEN}`);
    expect(jsonRes.status).toBe(200);
    const jsonFeed = (await jsonRes.json()) as {
      items: Array<{
        tags?: string[];
        image?: string;
        attachments?: Array<{ url: string; mime_type: string; size_in_bytes?: number }>;
      }>;
    };
    expect(jsonFeed.items[0]?.tags).toEqual(['AI', 'Translation']);
    expect(jsonFeed.items[0]?.image).toBe('https://cdn.example.com/cover.jpg');
    expect(jsonFeed.items[0]?.attachments).toEqual([
      {
        url: 'https://cdn.example.com/episode.mp3',
        mime_type: 'audio/mpeg',
        size_in_bytes: 654321,
      },
    ]);

    // Delete and rollback restores content_html and all RSS 2.0 fields
    const del = await callTool('delete_items', {
      channel: 'translated-feed',
      guids: ['html-post-1'],
    });
    expect(del.isError).toBe(false);

    const rb = await callTool<{ items_restored: number }>('rollback_channel', {
      channel: 'translated-feed',
      target_version: pubHtml.data.version,
    });
    expect(rb.isError).toBe(false);
    expect(rb.data.items_restored).toBe(1);

    const afterRb = await callTool<{
      items: Array<{
        content_format: string;
        content_md?: string | null;
        categories: string[];
        image: string | null;
      }>;
    }>('list_items', {
      channel: 'translated-feed',
      include_content: true,
    });
    expect(afterRb.data.items[0]).toMatchObject({
      content_format: 'html',
      categories: ['AI', 'Translation'],
      image: 'https://cdn.example.com/cover.jpg',
    });
    expect(afterRb.data.items[0]?.content_md).toBeUndefined();
  });

  it('serves authenticated GET/HEAD /opml.xml with tokenized feeds for all channels and excludes archived channels', async () => {
    await callTool('upsert_channel', {
      channel: 'pub-chan',
      title: 'Tech Channel',
      description: 'Tech desc',
      max_items: 20,
      language: 'en-US',
      tags: ['pub'],
      site_url: 'https://pub.example.com',
      image_url: 'https://cdn.example.com/pub.png',
      ttl: 120,
    });
    await callTool('upsert_channel', {
      channel: 'priv-chan',
      title: 'Notes Channel',
      description: 'Notes desc',
      max_items: 20,
      language: 'en-US',
      tags: ['priv'],
    });
    await callTool('upsert_channel', {
      channel: 'paused-chan',
      title: 'Paused Channel',
      description: 'Paused desc',
      max_items: 20,
      language: 'en-US',
      tags: [],
    });
    await callTool('set_channel_status', { channel: 'paused-chan', status: 'paused' });
    await callTool('upsert_channel', {
      channel: 'arch-chan',
      title: 'Archived Channel',
      description: 'Archived desc',
      max_items: 20,
      language: 'en-US',
      tags: [],
    });
    await callTool('set_channel_status', { channel: 'arch-chan', status: 'archived' });

    // Unauthenticated / wrong token -> 404
    expect((await SELF.fetch(`${ORIGIN}/opml.xml`)).status).toBe(404);
    expect((await SELF.fetch(`${ORIGIN}/opml.xml?token=wrong`)).status).toBe(404);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/opml.xml`, {
          headers: { Authorization: 'Bearer wrong' },
        })
      ).status,
    ).toBe(404);

    // Valid ?token= -> 200 with security headers and expected outlines
    const queryRes = await SELF.fetch(`${ORIGIN}/opml.xml?token=${FEED_TOKEN}`);
    expect(queryRes.status).toBe(200);
    expect(queryRes.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    expect(queryRes.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(queryRes.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(queryRes.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(queryRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const opml = await queryRes.text();
    expect(opml).toContain('<opml version="2.0">');
    expect(opml).toContain(`xmlUrl="${ORIGIN}/feed/pub-chan.xml?token=${FEED_TOKEN}"`);
    expect(opml).toContain('htmlUrl="https://pub.example.com"');
    expect(opml).toContain(`xmlUrl="${ORIGIN}/feed/priv-chan.xml?token=${FEED_TOKEN}"`);
    expect(opml).not.toContain(`htmlUrl="${ORIGIN}/feed/priv-chan.xml"`);
    expect(opml).toContain(`xmlUrl="${ORIGIN}/feed/paused-chan.xml?token=${FEED_TOKEN}"`);
    expect(opml).not.toContain('arch-chan');

    // OPML query params: group_by=tag, status=active, tag=...
    const groupedRes = await SELF.fetch(
      `${ORIGIN}/opml.xml?token=${FEED_TOKEN}&group_by=tag&status=active`,
    );
    expect(groupedRes.status).toBe(200);
    const groupedOpml = await groupedRes.text();
    expect(groupedOpml).toContain('<outline text="pub" title="pub">');
    expect(groupedOpml).toContain('<outline text="priv" title="priv">');
    expect(groupedOpml).not.toContain('paused-chan');
    expect(groupedOpml).not.toContain('arch-chan');

    const taggedRes = await SELF.fetch(
      `${ORIGIN}/opml.xml?token=${FEED_TOKEN}&tag=pub`,
    );
    expect(taggedRes.status).toBe(200);
    const taggedOpml = await taggedRes.text();
    expect(taggedOpml).toContain('pub-chan');
    expect(taggedOpml).not.toContain('priv-chan');

    // Valid Bearer auth -> 200
    const bearerRes = await SELF.fetch(`${ORIGIN}/opml.xml`, {
      headers: { Authorization: `Bearer ${FEED_TOKEN}` },
    });
    expect(bearerRes.status).toBe(200);
    expect(await bearerRes.text()).toContain('Notes Channel');

    // HEAD /opml.xml -> 200 empty body with same headers
    const headRes = await SELF.fetch(`${ORIGIN}/opml.xml?token=${FEED_TOKEN}`, {
      method: 'HEAD',
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    expect(await headRes.text()).toBe('');

    // Verify channel <image>, <ttl>, and JSON Feed icon/favicon end-to-end
    const pubXml = await (
      await SELF.fetch(`${ORIGIN}/feed/pub-chan.xml?token=${FEED_TOKEN}`)
    ).text();
    expect(pubXml).toContain('<url>https://cdn.example.com/pub.png</url>');
    expect(pubXml).toContain('<ttl>120</ttl>');

    const pubJson = (await (
      await SELF.fetch(`${ORIGIN}/feed/pub-chan.json?token=${FEED_TOKEN}`)
    ).json()) as {
      icon?: string;
      favicon?: string;
    };
    expect(pubJson.icon).toBe('https://cdn.example.com/pub.png');
    expect(pubJson.favicon).toBe('https://cdn.example.com/pub.png');
  });

  it('enforces publish_items 50-item cap and revision diff size guard, and supports list_items limit 100 and query filter', async () => {
    await callTool('upsert_channel', {
      channel: 'batch-cap',
      title: 'Batch Cap',
      description: 'Tests 50-item cap, 100-item list limit, and search',
      max_items: 150,
      language: 'en-US',
      tags: [],
    });

    const tooMany = Array.from({ length: 51 }, (_, idx) => ({
      guid: `g-${idx}`,
      title: `Item ${idx}`,
      content_md: `Body ${idx}`,
    }));
    const rejected = await callTool('publish_items', {
      channel: 'batch-cap',
      items: tooMany,
    });
    expect(rejected.isError).toBe(true);

    // 50 items succeeds in a single batch
    const fiftyBatch = Array.from({ length: 50 }, (_, idx) => ({
      guid: `b-${idx}`,
      title: `Batch Item ${idx}`,
      content_md: `Body ${idx}`,
    }));
    const okFifty = await callTool<{ inserted: number }>('publish_items', {
      channel: 'batch-cap',
      items: fiftyBatch,
    });
    expect(okFifty.isError).toBe(false);
    expect(okFifty.data.inserted).toBe(50);

    // Oversized revision diff is rejected with a clear INVALID_INPUT error
    const bigBody = 'x'.repeat(200_000);
    const oversized = await callTool<{ code: string; error: string }>('publish_items', {
      channel: 'batch-cap',
      items: Array.from({ length: 5 }, (_, idx) => ({
        guid: `big-${idx}`,
        title: `Big ${idx}`,
        content_md: bigBody,
      })),
    });
    expect(oversized.isError).toBe(true);
    expect(oversized.data.code).toBe('INVALID_INPUT');
    expect(oversized.data.error).toContain('too large');

    // list_items supports limit: 100 and guids array up to 100 without hitting D1 bind limit
    const allGuids = Array.from({ length: 100 }, (_, idx) => `b-${idx}`);
    const list100 = await callTool<{ count: number }>('list_items', {
      channel: 'batch-cap',
      limit: 100,
      guids: allGuids,
    });
    expect(list100.isError).toBe(false);
    expect(list100.data.count).toBe(50);

    const okBatch = await callTool<{ inserted: number }>('publish_items', {
      channel: 'batch-cap',
      items: [
        { guid: 'q1', title: 'Cloudflare Workers Guide', content_md: 'Edge compute' },
        { guid: 'q2', title: 'SQLite FTS Notes', summary: 'Works with D1', content_md: 'Database' },
      ],
    });
    expect(okBatch.isError).toBe(false);
    expect(okBatch.data.inserted).toBe(2);

    const filtered = await callTool<{ items: Array<{ guid: string }> }>('list_items', {
      channel: 'batch-cap',
      query: 'd1',
    });
    expect(filtered.isError).toBe(false);
    expect(filtered.data.items.map((i) => i.guid)).toEqual(['q2']);
  });

  it('supports compact revisions vs full diffs, rollback dry_run, list_items pagination/since, batch delete_items, and site_url null clear', async () => {
    // 1. Create channel with site_url
    const created = await callTool<{
      channel: { site_url: string | null };
    }>('upsert_channel', {
      channel: 'p1-features',
      title: 'P1 Features',
      description: 'Testing P0/P1 MCP improvements',
      max_items: 10,
      language: 'en-US',
      tags: ['dev'],
      site_url: 'https://p1.example.com',
    });
    expect(created.isError).toBe(false);
    expect(created.data.channel.site_url).toBe('https://p1.example.com');

    // Clear site_url to null
    const cleared = await callTool<{
      version: string;
      channel: { site_url: string | null };
    }>('upsert_channel', {
      channel: 'p1-features',
      site_url: null,
    });
    expect(cleared.isError).toBe(false);
    expect(cleared.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.2$/);
    expect(cleared.data.channel.site_url).toBeNull();

    // 2. Publish 3 items with distinct timestamps
    const pub = await callTool<{ version: string; inserted: number }>('publish_items', {
      channel: 'p1-features',
      items: [
        {
          guid: 'item-1',
          title: 'Oldest Item',
          content_md: 'Body **one** with unique-marker-alpha',
          published_at: '2026-01-01T00:00:00Z',
        },
        {
          guid: 'item-2',
          title: 'Middle Item',
          content_md: 'Body **two** with unique-marker-beta',
          published_at: '2026-06-01T00:00:00Z',
        },
        {
          guid: 'item-3',
          title: 'Newest Item',
          content_md: 'Body **three** with unique-marker-gamma',
          published_at: '2026-12-01T00:00:00Z',
        },
      ],
    });
    expect(pub.isError).toBe(false);
    expect(pub.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.3$/);

    // 3. list_items pagination (total_count, has_more) and since filter
    const page1 = await callTool<{
      count: number;
      total_count: number;
      has_more: boolean;
      items: Array<{ guid: string }>;
    }>('list_items', {
      channel: 'p1-features',
      limit: 2,
      offset: 0,
    });
    expect(page1.isError).toBe(false);
    expect(page1.data.count).toBe(2);
    expect(page1.data.total_count).toBe(3);
    expect(page1.data.has_more).toBe(true);
    expect(page1.data.items.map((i) => i.guid)).toEqual(['item-3', 'item-2']);

    const sinceFiltered = await callTool<{
      total_count: number;
      has_more: boolean;
      items: Array<{ guid: string }>;
    }>('list_items', {
      channel: 'p1-features',
      since: '2026-05-01T00:00:00Z',
    });
    expect(sinceFiltered.isError).toBe(false);
    expect(sinceFiltered.data.total_count).toBe(2);
    expect(sinceFiltered.data.has_more).toBe(false);
    expect(sinceFiltered.data.items.map((i) => i.guid)).toEqual(['item-3', 'item-2']);

    const invalidSince = await callTool<{ code: string }>('list_items', {
      channel: 'p1-features',
      since: 'not-a-date',
    });
    expect(invalidSince.isError).toBe(true);
    expect(invalidSince.data.code).toBe('INVALID_INPUT');

    // 4. get_channel compact revisions by default (no raw content_html/diff) vs include_revision_diffs: true
    const compact = await callTool<{
      recent_revisions: Array<{
        version: string;
        action: string;
        diff?: unknown;
        channel_fields?: string[];
        items?: Array<{ guid: string; op: string; title: string }>;
      }>;
    }>('get_channel', { channel: 'p1-features', revisions_limit: 2 });
    expect(compact.isError).toBe(false);
    expect(compact.data.recent_revisions).toHaveLength(2);
    const compactPublishRev = compact.data.recent_revisions[0]!;
    expect(compactPublishRev.version).toBe(pub.data.version);
    expect(compactPublishRev.diff).toBeUndefined();
    expect(JSON.stringify(compactPublishRev)).not.toContain('unique-marker-alpha');
    expect(compactPublishRev.items).toEqual([
      { guid: 'item-1', op: 'insert', title: 'Oldest Item' },
      { guid: 'item-2', op: 'insert', title: 'Middle Item' },
      { guid: 'item-3', op: 'insert', title: 'Newest Item' },
    ]);
    const compactUpdateRev = compact.data.recent_revisions[1]!;
    expect(compactUpdateRev.version).toBe(cleared.data.version);
    expect(compactUpdateRev.channel_fields).toEqual(['site_url']);

    const fullDiffs = await callTool<{
      recent_revisions: Array<{
        version: number;
        diff?: { items?: Array<{ after?: { content_html?: string } }> };
      }>;
    }>('get_channel', {
      channel: 'p1-features',
      revisions_limit: 1,
      include_revision_diffs: true,
    });
    expect(fullDiffs.isError).toBe(false);
    expect(fullDiffs.data.recent_revisions).toHaveLength(1);
    expect(fullDiffs.data.recent_revisions[0]?.diff?.items?.[0]?.after?.content_html).toContain(
      'unique-marker-alpha',
    );

    // 5. Batch delete_items with guids (and reject missing or empty guids)
    const missingGuids = await callTool('delete_items', {
      channel: 'p1-features',
    });
    expect(missingGuids.isError).toBe(true);

    const emptyGuids = await callTool('delete_items', {
      channel: 'p1-features',
      guids: [],
    });
    expect(emptyGuids.isError).toBe(true);

    const batchDel = await callTool<{
      version: string;
      deleted_count: number;
      deleted: Array<{ guid: string; title: string }>;
    }>('delete_items', {
      channel: 'p1-features',
      guids: ['item-1', 'item-2'],
    });
    expect(batchDel.isError).toBe(false);
    expect(batchDel.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.4$/);
    expect(batchDel.data.deleted_count).toBe(2);
    expect(batchDel.data.deleted.map((d) => d.guid)).toEqual(['item-1', 'item-2']);

    // 6. rollback_channel with dry_run: true previews without mutating DB
    const dryRb = await callTool<{
      dry_run: boolean;
      version: string;
      rolled_back_to: string;
      items_restored: number;
    }>('rollback_channel', {
      channel: 'p1-features',
      target_version: pub.data.version,
      dry_run: true,
    });
    expect(dryRb.isError).toBe(false);
    expect(dryRb.data.dry_run).toBe(true);
    expect(dryRb.data.rolled_back_to).toBe(pub.data.version);
    expect(dryRb.data.items_restored).toBe(2);

    // Confirm DB was NOT mutated by dry_run
    const afterDry = await callTool<{ total_count: number }>('list_items', {
      channel: 'p1-features',
    });
    expect(afterDry.data.total_count).toBe(1);

    // Real rollback restores both deleted items
    const realRb = await callTool<{
      dry_run: boolean;
      version: string;
      items_restored: number;
    }>('rollback_channel', {
      channel: 'p1-features',
      target_version: pub.data.version,
    });
    expect(realRb.isError).toBe(false);
    expect(realRb.data.dry_run).toBe(false);
    expect(realRb.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.5$/);
    expect(realRb.data.items_restored).toBe(2);

    const afterReal = await callTool<{ total_count: number }>('list_items', {
      channel: 'p1-features',
    });
    expect(afterReal.data.total_count).toBe(3);

    // 7. Shrinking max_items via upsert_channel prunes excess items and reports pruned count
    const shrunk = await callTool<{ pruned?: number; channel: { max_items: number } }>(
      'upsert_channel',
      {
        channel: 'p1-features',
        max_items: 2,
      },
    );
    expect(shrunk.isError).toBe(false);
    expect(shrunk.data.channel.max_items).toBe(2);
    expect(shrunk.data.pruned).toBe(1);
  });

  it('exposes server instructions, progressive channel instructions loading, and rss://channels/{slug}/instructions resource template', async () => {
    // 1. initialize returns non-empty server instructions with workflow + security boundary
    const initRes = await mcpRequest<{
      serverInfo: { name: string; version: string };
      instructions?: string;
    }>('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    expect(initRes.status).toBe(200);
    const serverInstructions = initRes.body.result?.instructions;
    expect(typeof serverInstructions).toBe('string');
    expect(serverInstructions!.trim().length).toBeGreaterThan(0);
    expect(serverInstructions).toContain('list_channels');
    expect(serverInstructions).toContain('global_instructions.version');
    expect(serverInstructions).toContain('instructions_hash');
    expect(serverInstructions).toContain('get_channel');
    expect(serverInstructions).toContain('known_global_version');
    expect(serverInstructions).toContain('known_instructions_hash');
    expect(serverInstructions).toContain('dry_run');

    // 2. Create one channel with instructions and one without
    const guideText = '# Editorial Guide\n- Summarize in 3 bullet points.\n- Include source links.';
    const withGuide = await callTool<{
      created: boolean;
      channel: { slug: string; instructions: string | null; has_instructions: boolean };
    }>('upsert_channel', {
      channel: 'guided-feed',
      title: 'Guided Feed',
      description: 'Channel with editorial instructions',
      max_items: 20,
      language: 'en-US',
      tags: ['editorial'],
      instructions: guideText,
    });
    expect(withGuide.isError).toBe(false);
    expect(withGuide.data.channel.instructions).toBe(guideText);
    expect(withGuide.data.channel.has_instructions).toBe(true);

    const withoutGuide = await callTool<{
      created: boolean;
      channel: { slug: string; instructions: string | null; has_instructions: boolean };
    }>('upsert_channel', {
      channel: 'plain-feed',
      title: 'Plain Feed',
      description: 'Channel without editorial instructions',
      max_items: 20,
      language: 'en-US',
      tags: [],
    });
    expect(withoutGuide.isError).toBe(false);
    expect(withoutGuide.data.channel.instructions).toBeNull();
    expect(withoutGuide.data.channel.has_instructions).toBe(false);

    // 3. list_channels returns has_instructions flag WITHOUT full instructions text
    const listed = await callTool<{
      channels: Array<Record<string, unknown>>;
    }>('list_channels');
    expect(listed.isError).toBe(false);
    const listedGuided = listed.data.channels.find((c) => c.slug === 'guided-feed');
    const listedPlain = listed.data.channels.find((c) => c.slug === 'plain-feed');
    expect(listedGuided?.has_instructions).toBe(true);
    expect('instructions' in (listedGuided ?? {})).toBe(false);
    expect(listedPlain?.has_instructions).toBe(false);
    expect('instructions' in (listedPlain ?? {})).toBe(false);

    // 3b. rss://channels resource also omits full instructions and includes has_instructions + global_instructions
    const listRes = await mcpRequest<{
      contents: Array<{ uri: string; mimeType: string; text: string }>;
    }>('resources/read', { uri: 'rss://channels' });
    const resourceDirectory = JSON.parse(listRes.body.result!.contents[0]!.text) as {
      global_instructions: { configured: boolean; version: string | null; updated_at: string | null };
      channels: Array<Record<string, unknown>>;
      count: number;
    };
    expect(resourceDirectory.global_instructions).toEqual({
      configured: false,
      version: null,
      updated_at: null,
      length: 0,
      max_length: 8000,
      remaining: 8000,
    });
    const resGuided = resourceDirectory.channels.find((c) => c.slug === 'guided-feed');
    expect(resGuided?.has_instructions).toBe(true);
    expect(resGuided?.instructions_hash).toMatch(/^[a-f0-9]{12}$/);
    expect(resGuided?.instructions_length).toBe(guideText.length);
    expect(resGuided?.instructions_max_length).toBe(4000);
    expect('instructions' in (resGuided ?? {})).toBe(false);

    // 4. get_channel returns full instructions, hash, quota, and supports known_instructions_hash
    const detail = await callTool<{
      channel: {
        slug: string;
        instructions?: string | null;
        has_instructions: boolean;
        instructions_hash: string | null;
        instructions_status: string;
        instructions_length: number;
        instructions_max_length: number;
        instructions_remaining: number;
      };
    }>('get_channel', { channel: 'guided-feed' });
    expect(detail.isError).toBe(false);
    expect(detail.data.channel.instructions).toBe(guideText);
    expect(detail.data.channel.has_instructions).toBe(true);
    expect(detail.data.channel.instructions_hash).toBe(resGuided?.instructions_hash);
    expect(detail.data.channel.instructions_status).toBe('included');
    expect(detail.data.channel.instructions_length).toBe(guideText.length);
    expect(detail.data.channel.instructions_max_length).toBe(4000);
    expect(detail.data.channel.instructions_remaining).toBe(4000 - guideText.length);

    // Passing matching known_instructions_hash omits channel instructions body
    const detailUnchanged = await callTool<{
      channel: Record<string, unknown>;
    }>('get_channel', {
      channel: 'guided-feed',
      known_instructions_hash: detail.data.channel.instructions_hash!,
    });
    expect(detailUnchanged.isError).toBe(false);
    expect(detailUnchanged.data.channel.instructions_status).toBe('unchanged');
    expect('instructions' in detailUnchanged.data.channel).toBe(false);

    // Passing stale known_instructions_hash returns full body
    const detailStale = await callTool<{
      channel: { instructions?: string | null; instructions_status: string };
    }>('get_channel', {
      channel: 'guided-feed',
      known_instructions_hash: '000000000000',
    });
    expect(detailStale.isError).toBe(false);
    expect(detailStale.data.channel.instructions_status).toBe('included');
    expect(detailStale.data.channel.instructions).toBe(guideText);

    // 5. resources/read on rss://channels/<slug>/instructions returns markdown text
    const instRes = await mcpRequest<{
      contents: Array<{ uri: string; mimeType: string; text: string }>;
    }>('resources/read', { uri: 'rss://channels/guided-feed/instructions' });
    expect(instRes.status).toBe(200);
    expect(instRes.body.error).toBeUndefined();
    expect(instRes.body.result!.contents[0]).toEqual({
      uri: 'rss://channels/guided-feed/instructions',
      mimeType: 'text/markdown',
      text: guideText,
    });

    // Plain channel returns empty markdown text
    const emptyInstRes = await mcpRequest<{
      contents: Array<{ uri: string; mimeType: string; text: string }>;
    }>('resources/read', { uri: 'rss://channels/plain-feed/instructions' });
    expect(emptyInstRes.status).toBe(200);
    expect(emptyInstRes.body.result!.contents[0]?.text).toBe('');

    // 6. Clearing instructions via upsert_channel sets instructions: null and has_instructions: false
    const cleared = await callTool<{
      channel: { instructions: string | null; has_instructions: boolean };
    }>('upsert_channel', {
      channel: 'guided-feed',
      instructions: null,
    });
    expect(cleared.isError).toBe(false);
    expect(cleared.data.channel.instructions).toBeNull();
    expect(cleared.data.channel.has_instructions).toBe(false);
  });

  it('supports layered global instructions (L1), rss://instructions resource, and get_channel known_global_version negotiation', async () => {
    await callTool('upsert_channel', {
      channel: 'layered-feed',
      title: 'Layered Feed',
      description: 'Tests L1 + L2 instructions negotiation',
      max_items: 20,
      language: 'en-US',
      tags: ['editorial'],
      instructions: 'Channel rule: keep titles under 60 chars.',
    });

    // 1. Unconfigured initial state
    const initialGet = await callTool<{
      configured: boolean;
      version: number;
      updated_at: string | null;
      instructions: string | null;
    }>('get_global_instructions');
    expect(initialGet.isError).toBe(false);
    expect(initialGet.data).toEqual({
      configured: false,
      version: null,
      updated_at: null,
      length: 0,
      max_length: 8000,
      remaining: 8000,
      instructions: null,
    });

    const initialRes = await mcpRequest<{
      contents: Array<{ uri: string; mimeType: string; text: string }>;
    }>('resources/read', { uri: 'rss://instructions' });
    expect(initialRes.status).toBe(200);
    expect(initialRes.body.result!.contents[0]).toEqual({
      uri: 'rss://instructions',
      mimeType: 'text/markdown',
      text: '',
    });

    const emptyChannelGet = await callTool<{
      global_instructions: Record<string, unknown>;
    }>('get_channel', { channel: 'layered-feed' });
    expect(emptyChannelGet.isError).toBe(false);
    expect(emptyChannelGet.data.global_instructions).toEqual({
      status: 'empty',
      version: null,
      updated_at: null,
      length: 0,
      max_length: 8000,
      remaining: 8000,
    });

    // 2. Clearing when already unconfigured is a no-op; whitespace-only string is rejected
    const clearNoOp = await callTool<{
      configured: boolean;
      changed: boolean;
      version: number;
      updated_at: string | null;
      instructions: string | null;
    }>('set_global_instructions', { instructions: null });
    expect(clearNoOp.isError).toBe(false);
    expect(clearNoOp.data).toEqual({
      configured: false,
      changed: false,
      version: null,
      updated_at: null,
      length: 0,
      max_length: 8000,
      remaining: 8000,
      instructions: null,
    });

    const whitespaceRejected = await callTool('set_global_instructions', {
      instructions: '   \n\t  ',
    });
    expect(whitespaceRejected.isError).toBe(true);

    // 3. Set global instructions -> .1
    const v1Text = '# Global Editorial Policy\n- Always cite original sources.';
    const setV1 = await callTool<{
      configured: boolean;
      changed: boolean;
      version: string;
      updated_at: string | null;
      length: number;
      max_length: number;
      remaining: number;
      instructions: string | null;
    }>('set_global_instructions', { instructions: `  ${v1Text}  ` });
    expect(setV1.isError).toBe(false);
    expect(setV1.data.configured).toBe(true);
    expect(setV1.data.changed).toBe(true);
    expect(setV1.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.1$/);
    const v1 = setV1.data.version;
    expect(setV1.data.updated_at).toBeTruthy();
    expect(setV1.data.length).toBe(v1Text.length);
    expect(setV1.data.max_length).toBe(8000);
    expect(setV1.data.remaining).toBe(8000 - v1Text.length);
    expect(setV1.data.instructions).toBe(v1Text);

    // Identical write is a no-op
    const setV1Repeat = await callTool<{
      configured: boolean;
      changed: boolean;
      version: string;
    }>('set_global_instructions', { instructions: v1Text });
    expect(setV1Repeat.isError).toBe(false);
    expect(setV1Repeat.data.changed).toBe(false);
    expect(setV1Repeat.data.version).toBe(v1);

    // get_global_instructions & rss://instructions return v1 text
    const getV1 = await callTool<{
      configured: boolean;
      version: string;
      updated_at: string | null;
      instructions: string | null;
    }>('get_global_instructions');
    expect(getV1.isError).toBe(false);
    expect(getV1.data).toEqual({
      configured: true,
      version: v1,
      updated_at: setV1.data.updated_at,
      length: v1Text.length,
      max_length: 8000,
      remaining: 8000 - v1Text.length,
      instructions: v1Text,
    });

    const resV1 = await mcpRequest<{
      contents: Array<{ uri: string; mimeType: string; text: string }>;
    }>('resources/read', { uri: 'rss://instructions' });
    expect(resV1.body.result!.contents[0]).toEqual({
      uri: 'rss://instructions',
      mimeType: 'text/markdown',
      text: v1Text,
    });

    // list_channels & rss://channels expose metadata only (no full instructions text)
    const listedV1 = await callTool<{
      global_instructions: Record<string, unknown>;
    }>('list_channels');
    expect(listedV1.data.global_instructions).toEqual({
      configured: true,
      version: v1,
      updated_at: setV1.data.updated_at,
      length: v1Text.length,
      max_length: 8000,
      remaining: 8000 - v1Text.length,
    });
    expect('instructions' in listedV1.data.global_instructions).toBe(false);

    // 4. get_channel negotiation: without known_global_version -> included
    const chIncludedV1 = await callTool<{
      channel: { slug: string; instructions: string | null };
      global_instructions: Record<string, unknown>;
    }>('get_channel', { channel: 'layered-feed' });
    expect(chIncludedV1.isError).toBe(false);
    expect(chIncludedV1.data.channel.instructions).toBe(
      'Channel rule: keep titles under 60 chars.',
    );
    expect(chIncludedV1.data.global_instructions).toEqual({
      status: 'included',
      version: v1,
      updated_at: setV1.data.updated_at,
      length: v1Text.length,
      max_length: 8000,
      remaining: 8000 - v1Text.length,
      instructions: v1Text,
      precedence:
        'Channel instructions override global instructions where they conflict; otherwise follow both.',
    });

    // get_channel with matching known_global_version -> unchanged (omits instructions & precedence)
    const chUnchangedV1 = await callTool<{
      global_instructions: Record<string, unknown>;
    }>('get_channel', { channel: 'layered-feed', known_global_version: v1 });
    expect(chUnchangedV1.isError).toBe(false);
    expect(chUnchangedV1.data.global_instructions).toEqual({
      status: 'unchanged',
      version: v1,
      updated_at: setV1.data.updated_at,
      length: v1Text.length,
      max_length: 8000,
      remaining: 8000 - v1Text.length,
    });
    expect('instructions' in chUnchangedV1.data.global_instructions).toBe(false);
    expect('precedence' in chUnchangedV1.data.global_instructions).toBe(false);

    // 5. Version bump to v2 -> stale known_global_version receives included v2
    const v2Text = '# Global Editorial Policy v2\n- Cite sources and include publication dates.';
    const setV2 = await callTool<{
      configured: boolean;
      changed: boolean;
      version: string;
      updated_at: string | null;
      instructions: string | null;
    }>('set_global_instructions', { instructions: v2Text });
    expect(setV2.isError).toBe(false);
    expect(setV2.data.changed).toBe(true);
    expect(setV2.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.2$/);
    const v2 = setV2.data.version;

    const chStale = await callTool<{
      global_instructions: Record<string, unknown>;
    }>('get_channel', { channel: 'layered-feed', known_global_version: v1 });
    expect(chStale.isError).toBe(false);
    expect(chStale.data.global_instructions).toEqual({
      status: 'included',
      version: v2,
      updated_at: setV2.data.updated_at,
      length: v2Text.length,
      max_length: 8000,
      remaining: 8000 - v2Text.length,
      instructions: v2Text,
      precedence:
        'Channel instructions override global instructions where they conflict; otherwise follow both.',
    });

    // 6. Clear to null -> version .3, status becomes empty
    const clearedGlobal = await callTool<{
      configured: boolean;
      changed: boolean;
      version: string;
      updated_at: string | null;
      instructions: string | null;
    }>('set_global_instructions', { instructions: null });
    expect(clearedGlobal.isError).toBe(false);
    expect(clearedGlobal.data.configured).toBe(false);
    expect(clearedGlobal.data.changed).toBe(true);
    expect(clearedGlobal.data.version).toMatch(/^\d{4}\.\d{2}\.\d{2}\.3$/);
    const v3 = clearedGlobal.data.version;
    expect(clearedGlobal.data.updated_at).toBeTruthy();
    expect(clearedGlobal.data.instructions).toBeNull();

    const resAfterClear = await mcpRequest<{
      contents: Array<{ uri: string; mimeType: string; text: string }>;
    }>('resources/read', { uri: 'rss://instructions' });
    expect(resAfterClear.body.result!.contents[0]?.text).toBe('');

    const chAfterClear = await callTool<{
      global_instructions: Record<string, unknown>;
    }>('get_channel', { channel: 'layered-feed', known_global_version: v3 });
    expect(chAfterClear.isError).toBe(false);
    expect(chAfterClear.data.global_instructions).toEqual({
      status: 'empty',
      version: v3,
      updated_at: clearedGlobal.data.updated_at,
      length: 0,
      max_length: 8000,
      remaining: 8000,
    });
  });

  it('reports publish_items receipt details (batch_duplicates, pruned_guids, published_at_source) and searches body/link in list_items', async () => {
    await callTool('upsert_channel', {
      channel: 'receipt-feed',
      title: 'Receipt Feed',
      description: 'Tests publish receipt details and full-text query',
      max_items: 2,
      language: 'en-US',
      tags: ['test'],
    });

    const pub = await callTool<{
      inserted: number;
      pruned: number;
      pruned_guids: string[];
      batch_duplicates: Array<{ guid: string; count: number }>;
      items: Array<{
        guid: string;
        title: string;
        action: string;
        published_at: string;
        published_at_source: string;
      }>;
    }>('publish_items', {
      channel: 'receipt-feed',
      items: [
        {
          guid: 'dup-1',
          title: 'Draft One',
          content_md: 'Initial body',
          published_at: '2026-12-28T00:00:00.000Z',
        },
        {
          guid: 'dup-1',
          title: 'Final One',
          link: 'https://unique-domain.example.org/articles/alpha-99',
          content_md: 'Unique markdown needle: zephyr-token-42.',
          published_at: '2026-12-28T01:00:00.000Z',
        },
        {
          guid: 'auto-ts',
          title: 'Server Timestamp Item',
          content_html: '<p>Unique html needle: quasar-signal-77</p>',
        },
      ],
    });
    expect(pub.isError).toBe(false);
    expect(pub.data.inserted).toBe(2);
    expect(pub.data.pruned).toBe(0);
    expect(pub.data.pruned_guids).toEqual([]);
    expect(pub.data.batch_duplicates).toEqual([{ guid: 'dup-1', count: 2 }]);
    const byGuid = new Map(pub.data.items.map((i) => [i.guid, i]));
    expect(byGuid.get('dup-1')?.published_at_source).toBe('explicit');
    expect(byGuid.get('auto-ts')?.published_at_source).toBe('server_default');

    // list_items query matches link, content_md, and content_html without include_content
    const byLink = await callTool<{ items: Array<{ guid: string }> }>('list_items', {
      channel: 'receipt-feed',
      query: 'alpha-99',
    });
    expect(byLink.data.items.map((i) => i.guid)).toEqual(['dup-1']);

    const byMdBody = await callTool<{ items: Array<{ guid: string }> }>('list_items', {
      channel: 'receipt-feed',
      query: 'zephyr-token-42',
    });
    expect(byMdBody.data.items.map((i) => i.guid)).toEqual(['dup-1']);

    const byHtmlBody = await callTool<{ items: Array<{ guid: string }> }>('list_items', {
      channel: 'receipt-feed',
      query: 'quasar-signal-77',
    });
    expect(byHtmlBody.data.items.map((i) => i.guid)).toEqual(['auto-ts']);

    // Publishing a 3rd newer item prunes dup-1 and returns pruned_guids
    const pubPrune = await callTool<{
      pruned: number;
      pruned_guids: string[];
    }>('publish_items', {
      channel: 'receipt-feed',
      items: [
        {
          guid: 'newest-3',
          title: 'Newest Item',
          content_md: 'Latest news',
          published_at: '2026-12-30T12:00:00.000Z',
        },
      ],
    });
    expect(pubPrune.isError).toBe(false);
    expect(pubPrune.data.pruned).toBe(1);
    expect(pubPrune.data.pruned_guids).toEqual(['dup-1']);
  });

  it('serves /favicon.ico and /favicon.svg (GET and HEAD)', async () => {
    const icoRes = await SELF.fetch(`${ORIGIN}/favicon.ico`);
    expect(icoRes.status).toBe(200);
    expect(icoRes.headers.get('Content-Type')).toBe('image/x-icon');
    expect(icoRes.headers.get('Cache-Control')).toContain('immutable');
    const icoBytes = new Uint8Array(await icoRes.arrayBuffer());
    expect(icoBytes.length).toBeGreaterThan(100);
    // Standard ICO magic header: 00 00 01 00
    expect(Array.from(icoBytes.slice(0, 4))).toEqual([0, 0, 1, 0]);

    const icoHead = await SELF.fetch(`${ORIGIN}/favicon.ico`, { method: 'HEAD' });
    expect(icoHead.status).toBe(200);
    expect(await icoHead.text()).toBe('');

    const svgRes = await SELF.fetch(`${ORIGIN}/favicon.svg`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('Content-Type')).toBe('image/svg+xml; charset=utf-8');
    expect(await svgRes.text()).toContain('<svg');
  });

  it('supports get_started onboarding summary', async () => {
    const res = await callTool<{
      server_version: string;
      workflow: string;
      ttl_semantics: string;
      global_instructions: { configured: boolean; version: number };
      channels_count: number;
    }>('get_started', {});

    expect(res.isError).toBe(false);
    expect(res.data.server_version).toBe('0.1.0');
    expect(res.data.workflow).toContain('acquire_lease');
    expect(res.data.ttl_semantics).toContain('minutes');
    expect(typeof res.data.channels_count).toBe('number');
    expect(res.data.global_instructions).toHaveProperty('version');
    expect('opml_url' in res.data).toBe(false);
  });

  it('supports cooperative channel run leases (acquire, renew, conflict, release, expiry takeover)', async () => {
    await callTool('upsert_channel', {
      channel: 'lease-feed',
      title: 'Lease Feed',
      description: 'Testing run leases',
      max_items: 10,
      language: 'en-US',
      tags: ['test'],
    });

    const acq1 = await callTool<{
      acquired: boolean;
      lease: { channel_slug: string; holder: string; lease_token: string; expires_at: string };
    }>('acquire_lease', {
      channel: 'lease-feed',
      holder: 'agent-a',
      ttl_seconds: 120,
    });
    expect(acq1.isError).toBe(false);
    expect(acq1.data.acquired).toBe(true);
    expect(acq1.data.lease.holder).toBe('agent-a');
    const tokenA = acq1.data.lease.lease_token;

    // Different holder hits conflict without exposing lease_token
    const conflict = await callTool<{
      acquired: boolean;
      conflict: { holder: string; expires_at: string; lease_token?: string };
    }>('acquire_lease', {
      channel: 'lease-feed',
      holder: 'agent-b',
      ttl_seconds: 120,
    });
    expect(conflict.isError).toBe(false);
    expect(conflict.data.acquired).toBe(false);
    expect(conflict.data.conflict.holder).toBe('agent-a');
    expect(conflict.data.conflict.lease_token).toBeUndefined();

    // Same holder renews lease
    const renew = await callTool<{
      acquired: boolean;
      lease: { holder: string; lease_token: string };
    }>('acquire_lease', {
      channel: 'lease-feed',
      holder: 'agent-a',
      ttl_seconds: 180,
    });
    expect(renew.isError).toBe(false);
    expect(renew.data.acquired).toBe(true);
    const renewedToken = renew.data.lease.lease_token;
    expect(renewedToken).not.toBe(tokenA);

    // Release with wrong token fails with holder_mismatch
    const mismatch = await callTool<{
      released: boolean;
      reason: string;
    }>('release_lease', {
      channel: 'lease-feed',
      lease_token: 'wrong-token',
    });
    expect(mismatch.isError).toBe(false);
    expect(mismatch.data.released).toBe(false);
    expect(mismatch.data.reason).toBe('holder_mismatch');

    // Expire lease in DB so agent-b can take over
    await env.DB.prepare(
      "UPDATE channel_leases SET expires_at = '2000-01-01T00:00:00.000Z' WHERE channel_slug = ?",
    )
      .bind('lease-feed')
      .run();

    const takeover = await callTool<{
      acquired: boolean;
      lease: { holder: string; lease_token: string };
    }>('acquire_lease', {
      channel: 'lease-feed',
      holder: 'agent-b',
      ttl_seconds: 60,
    });
    expect(takeover.isError).toBe(false);
    expect(takeover.data.acquired).toBe(true);
    expect(takeover.data.lease.holder).toBe('agent-b');

    // Release with valid lease_token succeeds
    const rel = await callTool<{
      released: boolean;
      reason: string;
    }>('release_lease', {
      channel: 'lease-feed',
      lease_token: takeover.data.lease.lease_token,
    });
    expect(rel.isError).toBe(false);
    expect(rel.data.released).toBe(true);
    expect(rel.data.reason).toBe('released');

    // Releasing again returns not_found
    const relAgain = await callTool<{
      released: boolean;
      reason: string;
    }>('release_lease', {
      channel: 'lease-feed',
      holder: 'agent-b',
    });
    expect(relAgain.isError).toBe(false);
    expect(relAgain.data.released).toBe(false);
    expect(relAgain.data.reason).toBe('not_found');
  });

  it('returns channel stats when get_channel is called with include_stats: true', async () => {
    await callTool('upsert_channel', {
      channel: 'stats-feed',
      title: 'Stats Feed',
      description: 'Testing channel stats',
      max_items: 20,
      language: 'en-US',
      tags: ['stats'],
    });

    const recent1 = new Date(Date.now() - 1 * 86_400_000).toISOString();
    const recent2 = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const recent3 = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const oldItem = new Date(Date.now() - 14 * 86_400_000).toISOString();

    await callTool('publish_items', {
      channel: 'stats-feed',
      items: [
        {
          guid: 's1',
          title: 'Item 1',
          link: 'https://www.example.com/a',
          content_md: 'One',
          published_at: recent1,
        },
        {
          guid: 's2',
          title: 'Item 2',
          link: 'https://example.com/b',
          content_md: 'Two',
          published_at: recent2,
        },
        {
          guid: 's3',
          title: 'Item 3',
          link: 'https://news.ycombinator.com/item?id=1',
          content_md: 'Three',
          published_at: recent3,
        },
        {
          guid: 's4',
          title: 'Old Item',
          link: 'https://old.example.org/post',
          content_md: 'Four',
          published_at: oldItem,
        },
      ],
    });

    const ch = await callTool<{
      stats?: {
        window_days: number;
        total_items: number;
        recent_items_count: number;
        source_domains: Array<{ domain: string; count: number }>;
      };
    }>('get_channel', {
      channel: 'stats-feed',
      include_stats: true,
    });

    expect(ch.isError).toBe(false);
    expect(ch.data.stats).toEqual({
      window_days: 7,
      total_items: 4,
      recent_items_count: 3,
      source_domains: [
        { domain: 'example.com', count: 2 },
        { domain: 'news.ycombinator.com', count: 1 },
      ],
    });
  });

  it('atomically renames channel slug while moving items, revision history, and active lease', async () => {
    await callTool('upsert_channel', {
      channel: 'old-slug',
      title: 'Rename Target',
      description: 'Original channel',
      max_items: 20,
      language: 'zh-CN',
      tags: ['news'],
    });
    const pub = await callTool<{ version: string }>('publish_items', {
      channel: 'old-slug',
      items: [{ guid: 'r1', title: 'Moved Item', content_md: 'Keep me intact' }],
    });
    await callTool('upsert_channel', {
      channel: 'old-slug',
      description: 'Updated description',
    });
    const lease = await callTool<{ acquired: boolean; lease?: { lease_token: string } }>('acquire_lease', {
      channel: 'old-slug',
      holder: 'agent-1',
    });
    expect(lease.data.acquired).toBe(true);

    // Reject renaming into an existing slug
    await callTool('upsert_channel', {
      channel: 'taken-slug',
      title: 'Taken',
      description: 'Already exists',
      max_items: 10,
      language: 'zh-CN',
      tags: [],
    });
    const conflict = await callTool<{ code: string }>('rename_channel', {
      channel: 'old-slug',
      new_slug: 'taken-slug',
    });
    expect(conflict.isError).toBe(true);
    expect(conflict.data.code).toBe('CONFLICT');

    // Perform atomic rename
    const renamed = await callTool<{
      old_slug: string;
      new_slug: string;
      renamed: boolean;
      channel: { slug: string; feed_url: string; description: string };
    }>('rename_channel', {
      channel: 'old-slug',
      new_slug: 'new-slug',
    });
    expect(renamed.isError).toBe(false);
    expect(renamed.data.renamed).toBe(true);
    expect(renamed.data.old_slug).toBe('old-slug');
    expect(renamed.data.new_slug).toBe('new-slug');
    expect(renamed.data.channel.feed_url).toBe(`${ORIGIN}/feed/new-slug.xml`);
    expect(renamed.data.channel.description).toBe('Updated description');

    // Old slug returns 404 on feed and CHANNEL_NOT_FOUND on MCP
    const oldFeed = await SELF.fetch(`${ORIGIN}/feed/old-slug.xml?token=${FEED_TOKEN}`);
    expect(oldFeed.status).toBe(404);
    const oldGet = await callTool<{ code: string }>('get_channel', { channel: 'old-slug' });
    expect(oldGet.isError).toBe(true);
    expect(oldGet.data.code).toBe('CHANNEL_NOT_FOUND');

    // New slug serves feed with migrated item
    const newFeed = await SELF.fetch(`${ORIGIN}/feed/new-slug.xml?token=${FEED_TOKEN}`);
    expect(newFeed.status).toBe(200);
    expect(await newFeed.text()).toContain('Moved Item');

    // Active lease moved with channel
    const releaseRes = await callTool<{ released: boolean }>('release_lease', {
      channel: 'new-slug',
      lease_token: lease.data.lease!.lease_token,
    });
    expect(releaseRes.data.released).toBe(true);

    // Revision history preserved and rollback across rename works
    const detail = await callTool<{
      recent_revisions: Array<{ version: string; renamed_from?: string; renamed_to?: string }>;
    }>('get_channel', { channel: 'new-slug', revisions_limit: 10 });
    expect(detail.data.recent_revisions[0]?.renamed_from).toBe('old-slug');
    expect(detail.data.recent_revisions[0]?.renamed_to).toBe('new-slug');
    expect(detail.data.recent_revisions.length).toBe(4);

    // Rolling back across a rename revision must fail explicitly rather than silently leaving the slug unchanged
    const crossedRollback = await callTool<{ code: string; error: string }>('rollback_channel', {
      channel: 'new-slug',
      target_version: pub.data.version,
    });
    expect(crossedRollback.isError).toBe(true);
    expect(crossedRollback.data.code).toBe('INVALID_ROLLBACK');
    expect(crossedRollback.data.error).toContain('old-slug');

    // Rolling back a post-rename change to the rename version itself succeeds cleanly
    await callTool('upsert_channel', {
      channel: 'new-slug',
      description: 'Post-rename edit',
    });
    const postRenameRollback = await callTool<{ channel_fields_reverted: string[] }>('rollback_channel', {
      channel: 'new-slug',
      target_version: detail.data.recent_revisions[0]!.version,
    });
    expect(postRenameRollback.isError).toBe(false);
    expect(postRenameRollback.data.channel_fields_reverted).toContain('description');

    // Compact JSON output check (no pretty-print newlines/indentation)
    const rawResp = await mcpRequest<{ content: Array<{ text: string }> }>('tools/call', {
      name: 'get_started',
      arguments: {},
    });
    expect(rawResp.body.result!.content[0]!.text).not.toContain('\n  ');

    // Archived channels cannot be renamed
    await callTool('set_channel_status', { channel: 'new-slug', status: 'archived' });
    const archivedErr = await callTool<{ code: string }>('rename_channel', {
      channel: 'new-slug',
      new_slug: 'after-archive',
    });
    expect(archivedErr.isError).toBe(true);
    expect(archivedErr.data.code).toBe('CHANNEL_ARCHIVED');
  });

  it('supports cross-channel search_items with status, tag, since, and include_content filters', async () => {
    await callTool('upsert_channel', {
      channel: 'alpha',
      title: 'Alpha News',
      description: 'Tech channel',
      max_items: 20,
      language: 'en-US',
      tags: ['tech'],
    });
    await callTool('upsert_channel', {
      channel: 'beta',
      title: 'Beta Digest',
      description: 'Daily channel',
      max_items: 20,
      language: 'zh-CN',
      tags: ['daily'],
    });
    await callTool('upsert_channel', {
      channel: 'gamma-arch',
      title: 'Gamma Archived',
      description: 'Old channel',
      max_items: 20,
      language: 'en-US',
      tags: ['tech'],
    });

    await callTool('publish_items', {
      channel: 'alpha',
      items: [
        {
          guid: 'a1',
          title: 'Release of Quantum Widget',
          content_md: 'Alpha body mentioning cobalt.',
          published_at: '2026-12-20T00:00:00.000Z',
        },
      ],
    });
    await callTool('publish_items', {
      channel: 'beta',
      items: [
        {
          guid: 'b1',
          title: 'Weekly Roundup',
          content_md: 'Mentions Quantum Widget in body.',
          published_at: '2026-12-25T00:00:00.000Z',
        },
      ],
    });
    await callTool('publish_items', {
      channel: 'gamma-arch',
      items: [
        {
          guid: 'g1',
          title: 'Archived Quantum Widget',
          content_md: 'Hidden by default.',
          published_at: '2026-12-26T00:00:00.000Z',
        },
      ],
    });
    await callTool('set_channel_status', { channel: 'gamma-arch', status: 'archived' });

    const defaultSearch = await callTool<{
      total_count: number;
      has_more: boolean;
      items: Array<{ channel_slug: string; channel_title: string; guid: string; content_md?: string }>;
    }>('search_items', { query: 'quantum widget' });
    expect(defaultSearch.isError).toBe(false);
    expect(defaultSearch.data.total_count).toBe(2);
    expect(defaultSearch.data.has_more).toBe(false);
    expect(defaultSearch.data.items.map((i) => i.channel_slug)).toEqual(['beta', 'alpha']);
    expect(defaultSearch.data.items[0]?.channel_title).toBe('Beta Digest');
    expect('content_md' in (defaultSearch.data.items[0] ?? {})).toBe(false);

    const withAll = await callTool<{ total_count: number }>('search_items', {
      query: 'quantum widget',
      status: 'all',
    });
    expect(withAll.data.total_count).toBe(3);

    const byTag = await callTool<{ items: Array<{ channel_slug: string; content_md?: string }> }>('search_items', {
      query: 'cobalt',
      tag: 'tech',
      include_content: true,
    });
    expect(byTag.data.items.length).toBe(1);
    expect(byTag.data.items[0]?.channel_slug).toBe('alpha');
    expect(byTag.data.items[0]?.content_md).toContain('cobalt');

    const bySince = await callTool<{ items: Array<{ channel_slug: string }> }>('search_items', {
      query: 'quantum widget',
      since: '2026-12-22T00:00:00.000Z',
    });
    expect(bySince.data.items.map((i) => i.channel_slug)).toEqual(['beta']);
  });

  it('fetches a single full revision diff via get_revision and reports REVISION_NOT_FOUND with hints', async () => {
    await callTool('upsert_channel', {
      channel: 'rev-tool',
      title: 'Rev Tool',
      description: 'Tests single revision fetch',
      max_items: 10,
      language: 'en-US',
      tags: ['test'],
    });
    const pub = await callTool<{ version: string }>('publish_items', {
      channel: 'rev-tool',
      items: [{ guid: 'rv1', title: 'Revision Item', content_md: 'Full markdown body' }],
    });

    const single = await callTool<{
      channel: string;
      revision: {
        version: string;
        action: string;
        diff: { items?: Array<{ guid: string; op: string; after?: { content_md?: string } }> };
      };
    }>('get_revision', {
      channel: 'rev-tool',
      version: pub.data.version,
    });
    expect(single.isError).toBe(false);
    expect(single.data.channel).toBe('rev-tool');
    expect(single.data.revision.version).toBe(pub.data.version);
    expect(single.data.revision.action).toBe('publish_items');
    expect(single.data.revision.diff.items?.[0]?.after?.content_md).toBe('Full markdown body');

    const missing = await callTool<{ code: string; available_revisions: string[] }>('get_revision', {
      channel: 'rev-tool',
      version: '2099.01.01.99',
    });
    expect(missing.isError).toBe(true);
    expect(missing.data.code).toBe('REVISION_NOT_FOUND');
    expect(missing.data.available_revisions).toContain(pub.data.version);
  });
});
