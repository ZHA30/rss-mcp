import { env, SELF } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { ensureSchema } from '../src/db/schema';

const base = 'https://rss.example.test';

it('provisions tables and indexes on the first database-backed request without migrations', async () => {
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
  expect(await schemaObjects()).toEqual([]);

  const [feed, opml] = await Promise.all([
    SELF.fetch(`${base}/feed/missing.xml`),
    SELF.fetch(`${base}/opml.xml`, { headers: { Authorization: `Bearer ${env.FEED_TOKEN}` } }),
  ]);
  expect(feed.status).toBe(404);
  expect(opml.status).toBe(200);
  expect(await opml.text()).toContain('<opml version="2.0">');
  expect(await schemaObjects()).toEqual([
    'channels',
    'idx_channels_status',
    'idx_items_channel_pub',
    'idx_revisions_channel_tag',
    'idx_revisions_channel_ver',
    'items',
    'revisions',
  ]);
});

it('shares one initialization per binding, retries on failure, and reuses success', async () => {
  const error = new Error('D1 unavailable');
  const batch = vi.fn().mockRejectedValueOnce(error).mockResolvedValue([]);
  const db = { prepare: vi.fn(), batch } as unknown as D1Database;

  const first = ensureSchema(db);
  const concurrent = ensureSchema(db);
  expect(concurrent).toBe(first);
  await expect(concurrent).rejects.toBe(error);
  expect(batch).toHaveBeenCalledTimes(1);

  await ensureSchema(db);
  await ensureSchema(db);
  expect(batch).toHaveBeenCalledTimes(2);
});
