import { env, SELF } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { ensureSchema, resetSchemaCache } from '../src/db/schema';
import { getChannel, upsertChannel } from '../src/db/channels';

const base = 'https://rss.example.test';

it('provisions tables and indexes on the first authenticated database-backed request without migrations', async () => {
  async function schemaObjects() {
    const { results } = await env.DB.prepare(`
      SELECT name FROM sqlite_master
      WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'
      ORDER BY name
    `).all<{ name: string }>();
    return results.map(({ name }) => name);
  }

  expect(await schemaObjects()).toEqual([]);
  expect((await SELF.fetch(`${base}/health`)).status).toBe(200);
  expect((await SELF.fetch(`${base}/mcp`, { method: 'POST' })).status).toBe(401);
  expect((await SELF.fetch(`${base}/opml.xml`)).status).toBe(404);
  expect((await SELF.fetch(`${base}/feed/missing.xml`)).status).toBe(404);
  expect(await schemaObjects()).toEqual([]);

  const [feed, opml] = await Promise.all([
    SELF.fetch(`${base}/feed/missing.xml?token=${env.FEED_TOKEN}`),
    SELF.fetch(`${base}/opml.xml`, { headers: { Authorization: `Bearer ${env.FEED_TOKEN}` } }),
  ]);
  expect(feed.status).toBe(404);
  expect(opml.status).toBe(200);
  expect(opml.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
  expect(await opml.text()).toContain('<opml version="2.0">');
  expect(await schemaObjects()).toEqual([
    'channels',
    'idx_channels_status',
    'idx_items_channel_pub',
    'idx_revisions_channel_tag',
    'idx_revisions_channel_ver',
    'items',
    'revisions',
    'settings',
  ]);
});

it('losslessly migrates a legacy database with is_private while preserving channels, items, and revisions', async () => {
  // Reset tables and schema cache to simulate upgrading an existing legacy D1 database
  await env.DB.batch([
    env.DB.prepare('DROP TABLE IF EXISTS settings'),
    env.DB.prepare('DROP TABLE IF EXISTS revisions'),
    env.DB.prepare('DROP TABLE IF EXISTS items'),
    env.DB.prepare('DROP TABLE IF EXISTS channels'),
  ]);
  resetSchemaCache(env.DB);

  // Seed legacy schema (with is_private, without archived_at)
  await env.DB.batch([
    env.DB.prepare(`
      CREATE TABLE channels (
        slug              TEXT PRIMARY KEY,
        title             TEXT NOT NULL,
        description       TEXT NOT NULL,
        tags_json         TEXT NOT NULL DEFAULT '[]',
        site_url          TEXT,
        image_url         TEXT,
        ttl               INTEGER CHECK (ttl IS NULL OR (ttl >= 1 AND ttl <= 10080)),
        instructions      TEXT,
        language          TEXT NOT NULL DEFAULT 'zh-CN',
        max_items         INTEGER NOT NULL DEFAULT 50 CHECK (max_items >= 1 AND max_items <= 500),
        status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
        is_private        INTEGER NOT NULL CHECK (is_private IN (0, 1)),
        version           INTEGER NOT NULL DEFAULT 1,
        version_tag       TEXT NOT NULL DEFAULT '',
        last_published_at TEXT,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      )
    `),
    env.DB.prepare('CREATE INDEX idx_channels_status ON channels(status)'),
    env.DB.prepare(`
      CREATE TABLE items (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_slug      TEXT NOT NULL,
        guid              TEXT NOT NULL,
        guid_is_permalink INTEGER NOT NULL DEFAULT 0 CHECK (guid_is_permalink IN (0, 1)),
        title             TEXT NOT NULL,
        link              TEXT,
        author            TEXT,
        summary           TEXT,
        content_format    TEXT NOT NULL DEFAULT 'md' CHECK (content_format IN ('md', 'html')),
        content_md        TEXT NOT NULL,
        content_html      TEXT NOT NULL,
        categories_json   TEXT NOT NULL DEFAULT '[]',
        comments          TEXT,
        enclosure_json    TEXT,
        source_json       TEXT,
        image             TEXT,
        published_at      TEXT NOT NULL,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL,
        FOREIGN KEY (channel_slug) REFERENCES channels(slug) ON DELETE CASCADE,
        UNIQUE (channel_slug, guid)
      )
    `),
    env.DB.prepare(`
      CREATE TABLE revisions (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_slug      TEXT NOT NULL,
        version           INTEGER NOT NULL,
        version_tag       TEXT NOT NULL DEFAULT '',
        action            TEXT NOT NULL CHECK (action IN ('create_channel', 'update_channel', 'set_status', 'publish_items', 'delete_item', 'rollback')),
        summary           TEXT NOT NULL,
        diff_json         TEXT NOT NULL,
        created_at        TEXT NOT NULL,
        FOREIGN KEY (channel_slug) REFERENCES channels(slug) ON DELETE CASCADE,
        UNIQUE (channel_slug, version)
      )
    `),
    env.DB.prepare(`
      INSERT INTO channels (
        slug, title, description, tags_json, language, max_items,
        status, is_private, version, version_tag, created_at, updated_at
      ) VALUES
        ('legacy-active', 'Legacy Active', 'Active desc', '["ai"]', 'zh-CN', 50, 'active', 0, 2, '2026.12.29.2', '2026-12-29T00:00:00.000Z', '2026-12-29T01:00:00.000Z'),
        ('legacy-archived', 'Legacy Archived', 'Archived desc', '[]', 'zh-CN', 50, 'archived', 1, 2, '2026.12.29.2', '2026-12-20T00:00:00.000Z', '2026-12-21T02:00:00.000Z')
    `),
    env.DB.prepare(`
      INSERT INTO items (
        channel_slug, guid, guid_is_permalink, title, content_format, content_md, content_html,
        published_at, created_at, updated_at
      ) VALUES
        ('legacy-active', 'guid-1', 0, 'Preserved Post', 'md', 'hello', '<p>hello</p>', '2026-12-29T01:00:00.000Z', '2026-12-29T01:00:00.000Z', '2026-12-29T01:00:00.000Z')
    `),
    env.DB.prepare(`
      INSERT INTO revisions (
        channel_slug, version, version_tag, action, summary, diff_json, created_at
      ) VALUES
        ('legacy-active', 1, '2026.12.29.1', 'create_channel', 'Created', '{}', '2026-12-29T00:00:00.000Z')
    `),
  ]);

  await ensureSchema(env.DB);

  // Verify columns updated
  const { results: cols } = await env.DB.prepare('PRAGMA table_info(channels)').all<{
    name: string;
  }>();
  const colNames = cols.map((c) => c.name);
  expect(colNames).not.toContain('is_private');
  expect(colNames).toContain('archived_at');

  // Verify settings table was also created during legacy migration
  const settingsTable = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
  ).first<{ name: string }>();
  expect(settingsTable?.name).toBe('settings');

  // Verify channels, items, and revisions survived intact
  const activeCh = await getChannel(env.DB, 'legacy-active');
  expect(activeCh?.title).toBe('Legacy Active');
  expect(activeCh?.archived_at).toBeNull();

  const archivedCh = await getChannel(env.DB, 'legacy-archived');
  expect(archivedCh?.status).toBe('archived');
  expect(archivedCh?.archived_at).toBe('2026-12-21T02:00:00.000Z');

  const itemRow = await env.DB.prepare(
    'SELECT title FROM items WHERE channel_slug = ? AND guid = ?',
  )
    .bind('legacy-active', 'guid-1')
    .first<{ title: string }>();
  expect(itemRow?.title).toBe('Preserved Post');

  const revRow = await env.DB.prepare(
    'SELECT summary FROM revisions WHERE channel_slug = ? AND version = 1',
  )
    .bind('legacy-active')
    .first<{ summary: string }>();
  expect(revRow?.summary).toBe('Created');

  // Verify inserting a brand-new channel works after migration
  const created = await upsertChannel(env.DB, {
    slug: 'post-migration',
    title: 'Post Migration',
    description: 'Works cleanly',
    max_items: 20,
    language: 'en-US',
    tags: ['new'],
  });
  expect(created.created).toBe(true);
});

it('shares one initialization per binding, retries on failure, and reuses success', async () => {
  const error = new Error('D1 unavailable');
  const batch = vi.fn().mockRejectedValueOnce(error).mockResolvedValue([]);
  const prepare = vi.fn().mockReturnValue({
    all: vi.fn().mockResolvedValue({
      results: [{ name: 'slug' }, { name: 'archived_at' }],
    }),
  });
  const db = { prepare, batch } as unknown as D1Database;

  const first = ensureSchema(db);
  const concurrent = ensureSchema(db);
  expect(concurrent).toBe(first);
  await expect(concurrent).rejects.toBe(error);
  expect(batch).toHaveBeenCalledTimes(1);

  await ensureSchema(db);
  await ensureSchema(db);
  expect(batch).toHaveBeenCalledTimes(2);
});
