import './apply-migrations';
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ARCHIVE_RETENTION_DAYS,
  computePurgeAfter,
  DbError,
  getChannel,
  listActiveSlugs,
  listChannels,
  listChannelsLite,
  MAX_REVISIONS,
  purgeExpiredArchivedChannels,
  setChannelStatus,
  SLUG_REGEX,
  upsertChannel,
  withOptimisticRetry,
} from '../src/db/channels.js';
import worker from '../src/index.js';
import {
  countItems,
  deleteItem,
  deleteItems,
  getRecentItemTitles,
  listItems,
  listItemsWithMeta,
  type PreparedItem,
  publishItems,
  searchItems,
} from '../src/db/items.js';
import { listRevisions, rollbackChannel } from '../src/db/revisions.js';
import {
  getGlobalInstructions,
  MAX_GLOBAL_INSTRUCTIONS_LENGTH,
  setGlobalInstructions,
} from '../src/db/settings.js';
import { computeNextVersion, formatDatePrefix } from '../src/db/version-tag.js';
const tv = (n: number, tz = 'UTC') => formatDatePrefix(new Date(), tz) + '.' + n;

function makeItem(
  guid: string,
  title: string,
  publishedAt: string,
  overrides: Partial<PreparedItem> = {},
): PreparedItem {
  return {
    guid,
    guid_is_permalink: false,
    title,
    link: `https://example.com/${guid}`,
    author: 'Agent',
    summary: `Summary for ${title}`,
    content_format: 'md',
    content_md: `# ${title}\n\nBody for ${guid}`,
    content_html: `<h1>${title}</h1><p>Body for ${guid}</p>`,
    categories: [],
    comments: null,
    enclosure: null,
    source: null,
    image: null,
    published_at: publishedAt,
    pubDateExplicit: false,
    ...overrides,
  };
}

describe('D1 data layer (channels, items, revisions & rollback)', () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM settings'),
      env.DB.prepare('DELETE FROM revisions'),
      env.DB.prepare('DELETE FROM items'),
      env.DB.prepare('DELETE FROM channels'),
    ]);
  });

  describe('channels: slug validation, create, patch update, listing', () => {
    it('validates SLUG_REGEX', () => {
      expect(SLUG_REGEX.test('ab')).toBe(true);
      expect(SLUG_REGEX.test('ai-daily-2026')).toBe(true);
      expect(SLUG_REGEX.test('a')).toBe(false);
      expect(SLUG_REGEX.test('-bad')).toBe(false);
      expect(SLUG_REGEX.test('bad-')).toBe(false);
      expect(SLUG_REGEX.test('BadSlug')).toBe(false);
      expect(SLUG_REGEX.test('a'.repeat(64))).toBe(true);
      expect(SLUG_REGEX.test('a'.repeat(65))).toBe(false);
    });

    it('requires all 5 config fields (title, description, max_items, language, tags) with no defaults when creating a channel', async () => {
      // Missing max_items, language, tags
      await expect(
        upsertChannel(env.DB, {
          slug: 'tech-news',
          title: 'Tech News',
          description: 'Daily tech digest',
        }),
      ).rejects.toMatchObject({
        name: 'DbError',
        code: 'INVALID_INPUT',
        details: {
          channel: 'tech-news',
          missing_fields: ['max_items', 'language', 'tags'],
        },
      });

      // Missing only max_items
      await expect(
        upsertChannel(env.DB, {
          slug: 'tech-news',
          title: 'Tech News',
          description: 'Daily tech digest',
          language: 'en-US',
          tags: ['tech'],
        }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        details: {
          channel: 'tech-news',
          missing_fields: ['max_items'],
        },
      });

      // Missing only language
      await expect(
        upsertChannel(env.DB, {
          slug: 'tech-news',
          title: 'Tech News',
          description: 'Daily tech digest',
          max_items: 100,
          tags: ['tech'],
        }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        details: {
          channel: 'tech-news',
          missing_fields: ['language'],
        },
      });

      // Missing only tags
      await expect(
        upsertChannel(env.DB, {
          slug: 'tech-news',
          title: 'Tech News',
          description: 'Daily tech digest',
          max_items: 100,
          language: 'en-US',
        }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        details: {
          channel: 'tech-news',
          missing_fields: ['tags'],
        },
      });

      // Invalid slug still throws INVALID_SLUG
      await expect(
        upsertChannel(env.DB, {
          slug: 'BAD_SLUG',
          title: 'Bad',
          description: 'Bad',
          max_items: 50,
          language: 'zh-CN',
          tags: [],
        }),
      ).rejects.toMatchObject({ code: 'INVALID_SLUG' });

      const created = await upsertChannel(env.DB, {
        slug: 'tech-news',
        title: 'Tech News',
        description: 'Daily tech digest',
        tags: ['ai', 'tech'],
        max_items: 80,
        language: 'en-US',
      });

      expect(created.created).toBe(true);
      expect(created.version).toBe(tv(1));
      expect(created.channel.status).toBe('active');
      expect(created.channel.archived_at).toBeNull();
      expect(created.channel.max_items).toBe(80);
      expect(created.channel.language).toBe('en-US');
      expect(created.channel.tags).toEqual(['ai', 'tech']);
      expect(created.channel.site_url).toBeNull();

      // Empty tags array [] is explicitly allowed
      const emptyTagsCreated = await upsertChannel(env.DB, {
        slug: 'no-tags-chan',
        title: 'No Tags',
        description: 'Channel with empty tags',
        max_items: 25,
        language: 'zh-CN',
        tags: [],
      });
      expect(emptyTagsCreated.created).toBe(true);
      expect(emptyTagsCreated.channel.tags).toEqual([]);

      const revs = await listRevisions(env.DB, 'tech-news');
      expect(revs).toHaveLength(1);
      expect(revs[0]?.action).toBe('create_channel');
      expect(revs[0]?.version).toBe(tv(1));
    });

    it('supports patch updates without clobbering omitted fields', async () => {
      await upsertChannel(env.DB, {
        slug: 'digest',
        title: 'Original Title',
        description: 'Original Desc',
        tags: ['news'],
        site_url: 'https://example.com',
        max_items: 50,
        language: 'zh-CN',
      });

      // No-op patch does not bump version
      const noop = await upsertChannel(env.DB, { slug: 'digest', title: 'Original Title' });
      expect(noop.created).toBe(false);
      expect(noop.version).toBe(tv(1));

      // Patch only title
      const patched = await upsertChannel(env.DB, {
        slug: 'digest',
        title: 'Updated Title',
      });

      expect(patched.created).toBe(false);
      expect(patched.version).toBe(tv(2));
      expect(patched.channel.title).toBe('Updated Title');
      expect(patched.channel.description).toBe('Original Desc');
      expect(patched.channel.tags).toEqual(['news']);
      expect(patched.channel.site_url).toBe('https://example.com');

      const revs = await listRevisions(env.DB, 'digest');
      expect(revs[0]?.action).toBe('update_channel');
      expect(revs[0]?.diff.channel?.before).toEqual({
        title: 'Original Title',
      });
      expect(revs[0]?.diff.channel?.after).toEqual({
        title: 'Updated Title',
      });
    });

    it('lists channels with item_count, recent_titles (max 3 newest), status filtering, and tag filtering', async () => {
      await upsertChannel(env.DB, {
        slug: 'chan-a',
        title: 'Channel A',
        description: 'Desc A',
        tags: ['ai', 'daily'],
        max_items: 50,
        language: 'zh-CN',
      });
      await upsertChannel(env.DB, {
        slug: 'chan-b',
        title: 'Channel B',
        description: 'Desc B',
        tags: ['finance'],
        max_items: 50,
        language: 'zh-CN',
      });
      await upsertChannel(env.DB, {
        slug: 'chan-c',
        title: 'Channel C',
        description: 'Desc C',
        tags: ['ai'],
        max_items: 50,
        language: 'zh-CN',
      });

      await publishItems(env.DB, 'chan-a', [
        makeItem('g1', 'Post 1', '2026-01-01T00:00:00.000Z'),
        makeItem('g2', 'Post 2', '2026-01-02T00:00:00.000Z'),
        makeItem('g3', 'Post 3', '2026-01-03T00:00:00.000Z'),
        makeItem('g4', 'Post 4', '2026-01-04T00:00:00.000Z'),
      ]);
      await setChannelStatus(env.DB, 'chan-b', 'paused');
      await setChannelStatus(env.DB, 'chan-c', 'archived');

      // Default excludes archived
      const defaultList = await listChannels(env.DB);
      expect(defaultList.map((c) => c.slug).sort()).toEqual(['chan-a', 'chan-b']);
      const chanA = defaultList.find((c) => c.slug === 'chan-a');
      const chanB = defaultList.find((c) => c.slug === 'chan-b');
      expect(chanA?.item_count).toBe(4);
      expect(chanA?.recent_titles).toEqual(['Post 4', 'Post 3', 'Post 2']);
      expect(chanB?.item_count).toBe(0);
      expect(chanB?.recent_titles).toEqual([]);

      // status: 'all' includes archived
      const allList = await listChannels(env.DB, { status: 'all' });
      expect(allList).toHaveLength(3);

      // tag filter
      const aiList = await listChannels(env.DB, { status: 'all', tag: 'ai' });
      expect(aiList.map((c) => c.slug).sort()).toEqual(['chan-a', 'chan-c']);

      // listActiveSlugs excludes archived
      const slugs = await listActiveSlugs(env.DB);
      expect(slugs).toEqual(['chan-a', 'chan-b']);
    });

    it('retries CONFLICT errors in withOptimisticRetry up to maxRetries', async () => {
      let attempts = 0;
      const result = await withOptimisticRetry(async () => {
        attempts++;
        if (attempts < 3) {
          throw new DbError('CONFLICT', 'Concurrent update');
        }
        return 'ok';
      }, 2);
      expect(result).toBe('ok');
      expect(attempts).toBe(3);

      let failedAttempts = 0;
      await expect(
        withOptimisticRetry(async () => {
          failedAttempts++;
          throw new DbError('CONFLICT', 'Always conflicting');
        }, 2),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(failedAttempts).toBe(3);

      let nonConflictAttempts = 0;
      await expect(
        withOptimisticRetry(async () => {
          nonConflictAttempts++;
          throw new DbError('INVALID_INPUT', 'Bad input');
        }, 2),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(nonConflictAttempts).toBe(1);
    });
  });

  describe('status transitions and lifecycle guards', () => {
    it('paused rejects publish/delete but allows rollback; archived rejects both', async () => {
      await upsertChannel(env.DB, {
        slug: 'guarded',
        title: 'Guarded',
        description: 'Desc',
        max_items: 50,
        language: 'zh-CN',
        tags: [],
      });

      // v2: publish an item
      await publishItems(env.DB, 'guarded', [
        makeItem('item-1', 'Item 1', '2026-01-01T00:00:00.000Z'),
      ]);

      // v3: pause channel
      const paused = await setChannelStatus(env.DB, 'guarded', 'paused');
      expect(paused.version).toBe(tv(3));
      expect(paused.channel.status).toBe('paused');

      // Paused rejects publishItems & deleteItem
      await expect(
        publishItems(env.DB, 'guarded', [
          makeItem('item-2', 'Item 2', '2026-01-02T00:00:00.000Z'),
        ]),
      ).rejects.toMatchObject({ code: 'CHANNEL_NOT_ACTIVE' });

      await expect(deleteItem(env.DB, 'guarded', 'item-1')).rejects.toMatchObject({
        code: 'CHANNEL_NOT_ACTIVE',
      });

      // Paused ALLOWS rollback (v4 rolls back v3 -> v2, restoring active status)
      const rb = await rollbackChannel(env.DB, 'guarded', tv(2));
      expect(rb.version).toBe(tv(4));
      expect(rb.channel.status).toBe('active');

      // v5: archive channel
      const archived = await setChannelStatus(env.DB, 'guarded', 'archived');
      expect(archived.version).toBe(tv(5));
      expect(archived.channel.status).toBe('archived');

      // Archived rejects publish, delete, and rollback
      await expect(
        publishItems(env.DB, 'guarded', [
          makeItem('item-2', 'Item 2', '2026-01-02T00:00:00.000Z'),
        ]),
      ).rejects.toMatchObject({ code: 'CHANNEL_ARCHIVED' });

      await expect(deleteItem(env.DB, 'guarded', 'item-1')).rejects.toMatchObject({
        code: 'CHANNEL_ARCHIVED',
      });

      await expect(rollbackChannel(env.DB, 'guarded')).rejects.toMatchObject({
        code: 'CHANNEL_ARCHIVED',
      });
    });
  });

  describe('items: publish idempotency, deduplication, listing, max_items prune, delete', () => {
    it('throws structured error with available slugs when channel does not exist', async () => {
      await upsertChannel(env.DB, {
        slug: 'real-chan',
        title: 'Real',
        description: 'Real desc',
        max_items: 50,
        language: 'zh-CN',
        tags: [],
      });

      try {
        await publishItems(env.DB, 'missing-chan', [
          makeItem('g1', 'Title', '2026-01-01T00:00:00.000Z'),
        ]);
        expect.fail('Expected DbError');
      } catch (err) {
        expect(err).toBeInstanceOf(DbError);
        const dbErr = err as DbError;
        expect(dbErr.code).toBe('CHANNEL_NOT_FOUND');
        expect(dbErr.details?.channel).toBe('missing-chan');
        expect(dbErr.details?.available_channels).toEqual(['real-chan']);
        expect(dbErr.message).toContain('real-chan');
      }
    });

    it('deduplicates within batch (last wins) and preserves published_at unless pubDateExplicit is true', async () => {
      await upsertChannel(env.DB, {
        slug: 'idempotent',
        title: 'Idempotent',
        description: 'Desc',
        max_items: 50,
        language: 'zh-CN',
        tags: [],
      });

      // Batch with duplicate guid -> last wins
      const first = await publishItems(env.DB, 'idempotent', [
        makeItem('g1', 'First Draft', '2026-01-01T10:00:00.000Z'),
        makeItem('g1', 'Final Draft', '2026-01-01T12:00:00.000Z'),
      ]);
      expect(first.inserted).toBe(1);
      expect(first.updated).toBe(0);
      expect(first.batch_duplicates).toEqual([{ guid: 'g1', count: 2 }]);
      expect(first.pruned_guids).toEqual([]);
      expect(first.items).toEqual([
        {
          guid: 'g1',
          title: 'Final Draft',
          action: 'inserted',
          published_at: '2026-01-01T12:00:00.000Z',
          published_at_source: 'server_default',
        },
      ]);

      const [afterFirst] = await listItems(env.DB, 'idempotent');
      expect(afterFirst?.title).toBe('Final Draft');
      expect(afterFirst?.published_at).toBe('2026-01-01T12:00:00.000Z');

      // Re-publish same guid with pubDateExplicit: false -> preserves original published_at
      const second = await publishItems(env.DB, 'idempotent', [
        makeItem('g1', 'Edited Title', '2026-02-01T00:00:00.000Z', {
          pubDateExplicit: false,
        }),
      ]);
      expect(second.inserted).toBe(0);
      expect(second.updated).toBe(1);
      expect(second.batch_duplicates).toEqual([]);
      expect(second.items[0]?.published_at_source).toBe('preserved');

      const [afterSecond] = await listItems(env.DB, 'idempotent');
      expect(afterSecond?.title).toBe('Edited Title');
      expect(afterSecond?.published_at).toBe('2026-01-01T12:00:00.000Z');
      expect(afterSecond?.created_at).toBe(afterFirst?.created_at);

      // Re-publish same guid with pubDateExplicit: true -> updates published_at
      const third = await publishItems(env.DB, 'idempotent', [
        makeItem('g1', 'Republished Title', '2026-03-01T00:00:00.000Z', {
          pubDateExplicit: true,
        }),
      ]);
      expect(third.items[0]?.published_at_source).toBe('explicit');
      const [afterThird] = await listItems(env.DB, 'idempotent');
      expect(afterThird?.title).toBe('Republished Title');
      expect(afterThird?.published_at).toBe('2026-03-01T00:00:00.000Z');

      // includeContent: false omits content body
      const [noContent] = await listItems(env.DB, 'idempotent', { includeContent: false });
      expect(noContent?.content_md).toBe('');
      expect(noContent?.content_html).toBe('');
      expect(noContent?.title).toBe('Republished Title');

      const recent = await getRecentItemTitles(env.DB, 'idempotent', 5);
      expect(recent).toEqual([
        { guid: 'g1', title: 'Republished Title', published_at: '2026-03-01T00:00:00.000Z' },
      ]);
    });

    it('enforces max_items rolling prune and supports delete_item', async () => {
      await upsertChannel(env.DB, {
        slug: 'small-window',
        title: 'Small Window',
        description: 'Keeps only 3 items',
        max_items: 3,
        language: 'zh-CN',
        tags: [],
      });

      const r1 = await publishItems(env.DB, 'small-window', [
        makeItem('i1', 'Item 1', '2026-01-01T00:00:00.000Z'),
        makeItem('i2', 'Item 2', '2026-01-02T00:00:00.000Z'),
        makeItem('i3', 'Item 3', '2026-01-03T00:00:00.000Z'),
      ]);
      expect(r1.pruned).toBe(0);

      // Publish 2 newer items -> i1 and i2 should be pruned
      const r2 = await publishItems(env.DB, 'small-window', [
        makeItem('i4', 'Item 4', '2026-01-04T00:00:00.000Z'),
        makeItem('i5', 'Item 5', '2026-01-05T00:00:00.000Z'),
      ]);
      expect(r2.inserted).toBe(2);
      expect(r2.pruned).toBe(2);
      expect(r2.pruned_guids).toEqual(['i2', 'i1']);

      const remaining = await listItems(env.DB, 'small-window');
      expect(remaining.map((x) => x.guid)).toEqual(['i5', 'i4', 'i3']);

      // Delete i4
      const del = await deleteItem(env.DB, 'small-window', 'i4');
      expect(del.deleted.guid).toBe('i4');
      expect(del.version).toBe(tv(4));

      const afterDel = await listItems(env.DB, 'small-window');
      expect(afterDel.map((x) => x.guid)).toEqual(['i5', 'i3']);

      // Deleting missing guid throws ITEM_NOT_FOUND
      await expect(deleteItem(env.DB, 'small-window', 'does-not-exist')).rejects.toMatchObject({
        code: 'ITEM_NOT_FOUND',
      });
    });

    it('marks identical re-published items as unchanged and skips version bump on full no-op batch', async () => {
      await upsertChannel(env.DB, {
        slug: 'noop-test',
        title: 'No-op Test',
        description: 'Tests unchanged optimization',
        max_items: 50,
        language: 'zh-CN',
        tags: [],
      });

      // v2: initial publish
      const item1 = makeItem('u1', 'Same Title', '2026-01-01T00:00:00.000Z');
      const r1 = await publishItems(env.DB, 'noop-test', [item1]);
      expect(r1.version).toBe(tv(2));
      expect(r1.inserted).toBe(1);
      expect(r1.updated).toBe(0);
      expect(r1.unchanged).toBe(0);

      // Re-publish exact same item (even with different default published_at when pubDateExplicit=false)
      const rNoop = await publishItems(env.DB, 'noop-test', [
        makeItem('u1', 'Same Title', '2026-05-05T00:00:00.000Z', { pubDateExplicit: false }),
      ]);
      expect(rNoop.version).toBe(tv(2)); // version NOT bumped
      expect(rNoop.channel.version).toBe(tv(2));
      expect(rNoop.inserted).toBe(0);
      expect(rNoop.updated).toBe(0);
      expect(rNoop.unchanged).toBe(1);
      expect(rNoop.pruned).toBe(0);
      expect(rNoop.pruned_guids).toEqual([]);
      expect(rNoop.items).toEqual([
        {
          guid: 'u1',
          title: 'Same Title',
          action: 'unchanged',
          published_at: '2026-01-01T00:00:00.000Z',
          published_at_source: 'preserved',
        },
      ]);

      // Revision count should still be 2 (create_channel + initial publish)
      const revsAfterNoop = await listRevisions(env.DB, 'noop-test', 10);
      expect(revsAfterNoop).toHaveLength(2);
      expect(revsAfterNoop[0]?.version).toBe(tv(2));

      // Mixed batch: u1 unchanged + u2 inserted -> bumps to v3, only u2 in revision diff
      const rMixed = await publishItems(env.DB, 'noop-test', [
        makeItem('u1', 'Same Title', '2026-05-05T00:00:00.000Z', { pubDateExplicit: false }),
        makeItem('u2', 'New Item', '2026-01-02T00:00:00.000Z'),
      ]);
      expect(rMixed.version).toBe(tv(3));
      expect(rMixed.inserted).toBe(1);
      expect(rMixed.updated).toBe(0);
      expect(rMixed.unchanged).toBe(1);
      expect(rMixed.items).toEqual([
        {
          guid: 'u1',
          title: 'Same Title',
          action: 'unchanged',
          published_at: '2026-01-01T00:00:00.000Z',
          published_at_source: 'preserved',
        },
        {
          guid: 'u2',
          title: 'New Item',
          action: 'inserted',
          published_at: '2026-01-02T00:00:00.000Z',
          published_at_source: 'server_default',
        },
      ]);

      const revsAfterMixed = await listRevisions(env.DB, 'noop-test', 10);
      expect(revsAfterMixed).toHaveLength(3);
      expect(revsAfterMixed[0]?.version).toBe(tv(3));
      expect(revsAfterMixed[0]?.diff.items?.map((d) => d.guid)).toEqual(['u2']);
    });
  });

  describe('revisions: multi-step rollback, undo-of-rollback, and 30-revision cap', () => {
    it('performs multi-step rollback restoring pruned/deleted items and reverting updates & metadata, then undoes the rollback', async () => {
      // v1: create channel with max_items = 2
      const { channel: v1Chan } = await upsertChannel(env.DB, {
        slug: 'time-machine',
        title: 'Title v1',
        description: 'Desc v1',
        tags: ['v1'],
        max_items: 2,
        language: 'zh-CN',
      });

      // v2: publish i1, i2
      await publishItems(env.DB, 'time-machine', [
        makeItem('i1', 'Item 1 Original', '2026-01-01T00:00:00.000Z'),
        makeItem('i2', 'Item 2 Original', '2026-01-02T00:00:00.000Z'),
      ]);

      // v3: update channel metadata
      await upsertChannel(env.DB, {
        slug: 'time-machine',
        title: 'Title v3',
        tags: ['v3', 'updated'],
      });

      // v4: update i2, insert i3 -> prunes i1
      const v4 = await publishItems(env.DB, 'time-machine', [
        makeItem('i2', 'Item 2 Modified', '2026-01-02T00:00:00.000Z'),
        makeItem('i3', 'Item 3 New', '2026-01-03T00:00:00.000Z'),
      ]);
      expect(v4.pruned).toBe(1);

      // v5: delete i3
      await deleteItem(env.DB, 'time-machine', 'i3');

      // Verify state at v5: only i2 (Modified), Title v3
      const itemsAtV5 = await listItems(env.DB, 'time-machine');
      expect(itemsAtV5.map((x) => ({ guid: x.guid, title: x.title }))).toEqual([
        { guid: 'i2', title: 'Item 2 Modified' },
      ]);
      const chanAtV5 = await getChannel(env.DB, 'time-machine');
      expect(chanAtV5?.title).toBe('Title v3');
      expect(chanAtV5?.version).toBe(tv(5));

      // Multi-step rollback from v5 -> v2 (creates v6)
      const rb1 = await rollbackChannel(env.DB, 'time-machine', tv(2));
      expect(rb1.version).toBe(tv(6));
      expect(rb1.rolled_back_to).toBe(tv(2));
      expect(rb1.items_restored).toBe(1); // i1 restored
      expect(rb1.items_reverted).toBe(1); // i2 reverted to Original
      expect(rb1.items_deleted).toBe(0); // i3 was already deleted at v5
      expect(rb1.channel_fields_reverted.sort()).toEqual(['tags', 'title']);
      expect(rb1.channel.title).toBe(v1Chan.title);
      expect(rb1.channel.tags).toEqual(['v1']);

      const itemsAtV6 = await listItems(env.DB, 'time-machine');
      expect(itemsAtV6.map((x) => ({ guid: x.guid, title: x.title }))).toEqual([
        { guid: 'i2', title: 'Item 2 Original' },
        { guid: 'i1', title: 'Item 1 Original' },
      ]);

      // Undo-of-rollback: default targetVersion (6 - 1 = 5) creates v7, restoring exact v5 state!
      const undoRb = await rollbackChannel(env.DB, 'time-machine');
      expect(undoRb.version).toBe(tv(7));
      expect(undoRb.rolled_back_to).toBe(tv(5));
      expect(undoRb.channel.title).toBe('Title v3');
      expect(undoRb.channel.tags).toEqual(['v3', 'updated']);

      const itemsAtV7 = await listItems(env.DB, 'time-machine');
      expect(itemsAtV7.map((x) => ({ guid: x.guid, title: x.title }))).toEqual([
        { guid: 'i2', title: 'Item 2 Modified' },
      ]);

      // Verify rollback revisions are recorded with rolled_back_to
      const revs = await listRevisions(env.DB, 'time-machine', 5);
      expect(revs[0]?.version).toBe(tv(7));
      expect(revs[0]?.action).toBe('rollback');
      expect(revs[0]?.diff.rolled_back_to).toBe(tv(5));
      expect(revs[1]?.version).toBe(tv(6));
      expect(revs[1]?.action).toBe('rollback');
      expect(revs[1]?.diff.rolled_back_to).toBe(tv(2));
    });

    it('prunes revisions beyond MAX_REVISIONS and rejects rollback past retained history', async () => {
      await upsertChannel(env.DB, {
        slug: 'many-revs',
        title: 'Title 1',
        description: 'Desc',
        max_items: 50,
        language: 'zh-CN',
        tags: [],
      });

      // Perform 32 updates -> versions 2..33 (total 33 versions, only 30 retained: v4..v33)
      for (let v = 2; v <= 33; v++) {
        await upsertChannel(env.DB, {
          slug: 'many-revs',
          title: `Title ${v}`,
        });
      }

      const revs = await listRevisions(env.DB, 'many-revs', 50);
      expect(revs).toHaveLength(MAX_REVISIONS);
      expect(revs[0]?.version).toBe(tv(33));
      expect(revs[revs.length - 1]?.version).toBe(tv(4));

      // Rolling back to v4 is allowed (oldest retained row of 30: .4..33)
      // Rolling back to v2 is NOT allowed (pruned from history -> REVISION_NOT_FOUND)
      await expect(rollbackChannel(env.DB, 'many-revs', tv(2))).rejects.toMatchObject({
        code: 'REVISION_NOT_FOUND',
      });

      const rb = await rollbackChannel(env.DB, 'many-revs', tv(4));
      expect(rb.version).toBe(tv(34));
      expect(rb.channel.title).toBe('Title 4');
    });
  });

  describe('dual-track version_tag (YYYY.MM.DD.<seq>) and timezone support', () => {
    it('formats date prefix in default UTC vs custom Asia/Shanghai across midnight boundary and falls back on invalid timezone', () => {
      // 2026-12-29T16:30:00Z is 2026-12-29 in UTC, but 2026-12-30 00:30 in Asia/Shanghai (UTC+8)
      const boundary = new Date('2026-12-29T16:30:00.000Z');
      expect(formatDatePrefix(boundary)).toBe('2026.12.29');
      expect(formatDatePrefix(boundary, 'UTC')).toBe('2026.12.29');
      expect(formatDatePrefix(boundary, 'Asia/Shanghai')).toBe('2026.12.30');
      expect(formatDatePrefix(boundary, '')).toBe('2026.12.29');
      expect(formatDatePrefix(boundary, '   ')).toBe('2026.12.29');
      expect(formatDatePrefix(boundary, 'Invalid/Timezone')).toBe('2026.12.29');
    });

    it('increments same-day sequence (.1 -> .2 -> .3), preserves version_tag on no-op publish, and avoids collision past 30 revisions', async () => {
      const tz = 'Asia/Shanghai';
      const todayPrefix = formatDatePrefix(new Date(), tz);

      const created = await upsertChannel(
        env.DB,
        {
          slug: 'calver-chan',
          title: 'CalVer Channel',
          description: 'Testing dual-track tags',
          max_items: 50,
          language: 'zh-CN',
          tags: [],
        },
        tz,
      );
      expect(created.version).toBe(`${todayPrefix}.1`);
      expect(created.channel.version).toBe(`${todayPrefix}.1`);

      // v2: publish item
      const pub = await publishItems(
        env.DB,
        'calver-chan',
        [makeItem('c1', 'Post 1', '2026-12-29T00:00:00.000Z')],
        tz,
      );
      expect(pub.version).toBe(`${todayPrefix}.2`);
      expect(pub.channel.version).toBe(`${todayPrefix}.2`);

      // No-op publish keeps version and version_tag unchanged
      const noop = await publishItems(
        env.DB,
        'calver-chan',
        [makeItem('c1', 'Post 1', '2026-12-29T05:00:00.000Z', { pubDateExplicit: false })],
        tz,
      );
      expect(noop.version).toBe(`${todayPrefix}.2`);
      expect(noop.channel.version).toBe(`${todayPrefix}.2`);

      // Simulate >30 updates in one day (versions 3..33) so early revisions are pruned
      let lastTag = pub.version;
      for (let v = 3; v <= 33; v++) {
        const res = await upsertChannel(
          env.DB,
          { slug: 'calver-chan', title: `CalVer Title ${v}` },
          tz,
        );
        expect(res.version).toBe(`${todayPrefix}.${v}`);
        
        lastTag = res.version;
      }
      expect(lastTag).toBe(`${todayPrefix}.33`);

      // Even if revisions were cleared, computeNextVersionTag still respects currentChannelTag
      const nextTag = await computeNextVersion(
        env.DB,
        'calver-chan',
        new Date(),
        `${todayPrefix}.40`,
        tz,
      );
      expect(nextTag).toBe(`${todayPrefix}.41`);
    });

    it('supports rollbackChannel by version_tag string and integer, and throws REVISION_NOT_FOUND for unknown tag', async () => {
      const tz = 'UTC';
      const todayPrefix = formatDatePrefix(new Date(), tz);

      // v1: create
      const c1 = await upsertChannel(
        env.DB,
        {
          slug: 'tag-rb',
          title: 'Title V1',
          description: 'Desc V1',
          max_items: 50,
          language: 'zh-CN',
          tags: [],
        },
        tz,
      );
      expect(c1.version).toBe(`${todayPrefix}.1`);

      // v2: publish item
      const c2 = await publishItems(
        env.DB,
        'tag-rb',
        [makeItem('r1', 'Item 1', '2026-12-29T00:00:00.000Z')],
        tz,
      );
      expect(c2.version).toBe(`${todayPrefix}.2`);

      // v3: update title
      const c3 = await upsertChannel(
        env.DB,
        { slug: 'tag-rb', title: 'Title V3' },
        tz,
      );
      expect(c3.version).toBe(`${todayPrefix}.3`);

      // Unknown version_tag throws REVISION_NOT_FOUND with available_revisions
      try {
        await rollbackChannel(env.DB, 'tag-rb', '2099.01.01.99', tz);
        expect.fail('Expected DbError REVISION_NOT_FOUND');
      } catch (err) {
        expect(err).toBeInstanceOf(DbError);
        const dbErr = err as DbError;
        expect(dbErr.code).toBe('REVISION_NOT_FOUND');
        const avail = dbErr.details?.available_revisions as string[];
        expect(avail).toHaveLength(3);
        expect(avail[0]).toBe(`${todayPrefix}.3`);
      }

      // Rollback by version_tag string to v2
      const rbByTag = await rollbackChannel(env.DB, 'tag-rb', `${todayPrefix}.2`, tz);
      expect(rbByTag.version).toBe(tv(4));
      
      expect(rbByTag.rolled_back_to).toBe(tv(2));
      
      expect(rbByTag.channel.title).toBe('Title V1');

      // Rollback by integer version to v3
      const rbByInt = await rollbackChannel(env.DB, 'tag-rb', `${todayPrefix}.3`, tz);
      expect(rbByInt.version).toBe(tv(5));
      
      expect(rbByInt.rolled_back_to).toBe(tv(3));
      
      expect(rbByInt.channel.title).toBe('Title V3');
    });

    it('persists, deduplicates, updates, and rolls back content_html and full RSS 2.0 fields (including legacy revisions)', async () => {
      await upsertChannel(env.DB, {
        slug: 'rss2-chan',
        title: 'RSS2 Channel',
        description: 'Testing full RSS 2.0 item fields',
        max_items: 50,
        language: 'en-US',
        tags: ['rss'],
      });

      const htmlItem = makeItem('html-1', 'Translated Post', '2026-12-29T10:00:00.000Z', {
        content_format: 'html',
        content_md: null,
        content_html: '<div><p>Translated HTML</p></div>',
        categories: ['tech', 'translation'],
        comments: 'https://example.com/html-1#comments',
        enclosure: {
          url: 'https://cdn.example.com/audio.mp3',
          length: 4096,
          type: 'audio/mpeg',
        },
        source: {
          title: 'Original Blog',
          url: 'https://origin.example.com/feed.xml',
        },
        image: 'https://cdn.example.com/thumb.png',
      });

      // v2: insert html item with full RSS 2.0 fields
      const pub1 = await publishItems(env.DB, 'rss2-chan', [htmlItem]);
      expect(pub1.version).toBe(tv(2));
      expect(pub1.inserted).toBe(1);

      const listed = await listItems(env.DB, 'rss2-chan');
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        guid: 'html-1',
        content_format: 'html',
        content_md: null,
        content_html: '<div><p>Translated HTML</p></div>',
        categories: ['tech', 'translation'],
        comments: 'https://example.com/html-1#comments',
        enclosure: {
          url: 'https://cdn.example.com/audio.mp3',
          length: 4096,
          type: 'audio/mpeg',
        },
        source: {
          title: 'Original Blog',
          url: 'https://origin.example.com/feed.xml',
        },
        image: 'https://cdn.example.com/thumb.png',
      });

      // Re-publishing identical item is a no-op
      const noop = await publishItems(env.DB, 'rss2-chan', [htmlItem]);
      expect(noop.version).toBe(tv(2));
      expect(noop.unchanged).toBe(1);
      expect(noop.updated).toBe(0);

      // v3: changing only categories & image triggers update
      const pub2 = await publishItems(env.DB, 'rss2-chan', [
        {
          ...htmlItem,
          categories: ['tech', 'ai'],
          image: 'https://cdn.example.com/thumb-v2.png',
        },
      ]);
      expect(pub2.version).toBe(tv(3));
      expect(pub2.updated).toBe(1);

      // v4: rollback to v2 restores original categories & image & content_format
      const rb = await rollbackChannel(env.DB, 'rss2-chan', tv(2));
      expect(rb.version).toBe(tv(4));
      expect(rb.items_reverted).toBe(1);
      const afterRb = await listItems(env.DB, 'rss2-chan');
      expect(afterRb[0]?.content_format).toBe('html');
      expect(afterRb[0]?.content_md).toBeNull();
      expect(afterRb[0]?.categories).toEqual(['tech', 'translation']);
      expect(afterRb[0]?.image).toBe('https://cdn.example.com/thumb.png');

      // Backwards compatibility: simulate a pre-0003 revision whose before snapshot lacked new fields
      await deleteItem(env.DB, 'rss2-chan', 'html-1'); // v5
      const legacyDiff = {
        items: [
          {
            guid: 'html-1',
            op: 'delete',
            before: {
              guid: 'html-1',
              guid_is_permalink: false,
              title: 'Legacy MD Post',
              link: 'https://example.com/html-1',
              author: 'Legacy Author',
              summary: 'Legacy summary',
              content_md: '# Legacy',
              content_html: '<h1>Legacy</h1>',
              published_at: '2026-12-29T10:00:00.000Z',
              created_at: '2026-12-29T10:00:00.000Z',
              updated_at: '2026-12-29T10:00:00.000Z',
            },
            after: null,
          },
        ],
      };
      await env.DB.prepare(
        `UPDATE revisions SET diff_json = ? WHERE channel_slug = ? AND version = '${tv(5)}'`,
      )
        .bind(JSON.stringify(legacyDiff), 'rss2-chan')
        .run();

      const rbLegacy = await rollbackChannel(env.DB, 'rss2-chan', tv(4));
      expect(rbLegacy.items_restored).toBe(1);
      const restoredLegacy = await listItems(env.DB, 'rss2-chan');
      expect(restoredLegacy[0]).toMatchObject({
        guid: 'html-1',
        title: 'Legacy MD Post',
        content_format: 'md',
        content_md: '# Legacy',
        content_html: '<h1>Legacy</h1>',
        categories: [],
        comments: null,
        enclosure: null,
        source: null,
        image: null,
      });
    });

    it('supports listItems keyword search (query) with case-insensitive matching and %, _, \\ escaping', async () => {
      await upsertChannel(env.DB, {
        slug: 'search-chan',
        title: 'Search Channel',
        description: 'Testing keyword search',
        max_items: 50,
        language: 'en-US',
        tags: [],
      });

      await publishItems(env.DB, 'search-chan', [
        makeItem('s1', 'AI Agents 100% Ready', '2026-01-01T00:00:00.000Z', {
          summary: 'Deep dive into autonomous workflows',
        }),
        makeItem('s2', 'snake_case_identifier guide', '2026-01-02T00:00:00.000Z', {
          summary: 'Formatting tips for TypeScript',
        }),
        makeItem('s3', 'Plain Article', '2026-01-03T00:00:00.000Z', {
          summary: 'Contains path C:\\temp\\notes and AI summary',
        }),
      ]);

      // Whitespace-only query returns all items
      const all = await listItems(env.DB, 'search-chan', { query: '   ' });
      expect(all).toHaveLength(3);

      // Case-insensitive match across title and summary
      const aiMatches = await listItems(env.DB, 'search-chan', { query: 'ai' });
      expect(aiMatches.map((i) => i.guid)).toEqual(['s3', 's1']);

      // Literal % does not act as wildcard
      const percentMatches = await listItems(env.DB, 'search-chan', { query: '100%' });
      expect(percentMatches.map((i) => i.guid)).toEqual(['s1']);

      // Literal _ does not act as single-char wildcard
      const underscoreMatches = await listItems(env.DB, 'search-chan', { query: 'snake_case' });
      expect(underscoreMatches.map((i) => i.guid)).toEqual(['s2']);

      // Literal \ is escaped properly
      const backslashMatches = await listItems(env.DB, 'search-chan', { query: 'C:\\temp' });
      expect(backslashMatches.map((i) => i.guid)).toEqual(['s3']);

      // Non-matching query returns empty
      const none = await listItems(env.DB, 'search-chan', { query: '100X' });
      expect(none).toEqual([]);
    });

    it('supports image_url and ttl patch updates, validation, rollback, and pre-0004 snapshot compatibility', async () => {
      // Reject invalid ttl and non-http(s) image_url
      await expect(
        upsertChannel(env.DB, {
          slug: 'meta-chan',
          title: 'Meta Channel',
          description: 'Desc',
          max_items: 50,
          language: 'en-US',
          tags: [],
          ttl: 0,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      await expect(
        upsertChannel(env.DB, {
          slug: 'meta-chan',
          title: 'Meta Channel',
          description: 'Desc',
          max_items: 50,
          language: 'en-US',
          tags: [],
          ttl: 10081,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      await expect(
        upsertChannel(env.DB, {
          slug: 'meta-chan',
          title: 'Meta Channel',
          description: 'Desc',
          max_items: 50,
          language: 'en-US',
          tags: [],
          image_url: 'javascript:alert(1)',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      // v1: create without image_url / ttl (defaults to null)
      const v1 = await upsertChannel(env.DB, {
        slug: 'meta-chan',
        title: 'Meta Channel',
        description: 'Desc',
        max_items: 50,
        language: 'en-US',
        tags: [],
      });
      expect(v1.channel.image_url).toBeNull();
      expect(v1.channel.ttl).toBeNull();

      // v2: patch image_url and ttl
      const v2 = await upsertChannel(env.DB, {
        slug: 'meta-chan',
        image_url: 'https://cdn.example.com/icon.png',
        ttl: 30,
      });
      expect(v2.version).toBe(tv(2));
      expect(v2.channel.image_url).toBe('https://cdn.example.com/icon.png');
      expect(v2.channel.ttl).toBe(30);

      // v3: clear ttl to null and update image_url
      const v3 = await upsertChannel(env.DB, {
        slug: 'meta-chan',
        image_url: 'https://cdn.example.com/icon-v2.png',
        ttl: null,
      });
      expect(v3.version).toBe(tv(3));
      expect(v3.channel.image_url).toBe('https://cdn.example.com/icon-v2.png');
      expect(v3.channel.ttl).toBeNull();

      // v4: rollback to v2 restores icon.png and ttl 30
      const rbToV2 = await rollbackChannel(env.DB, 'meta-chan', tv(2));
      expect(rbToV2.version).toBe(tv(4));
      expect(rbToV2.channel_fields_reverted.sort()).toEqual(['image_url', 'ttl']);
      expect(rbToV2.channel.image_url).toBe('https://cdn.example.com/icon.png');
      expect(rbToV2.channel.ttl).toBe(30);

      // v5: rollback to v1 restores null image_url and null ttl
      const rbToV1 = await rollbackChannel(env.DB, 'meta-chan', tv(1));
      expect(rbToV1.version).toBe(tv(5));
      expect(rbToV1.channel.image_url).toBeNull();
      expect(rbToV1.channel.ttl).toBeNull();

      // Backwards compatibility with pre-0004 channel revision diff (no image_url/ttl keys)
      await upsertChannel(env.DB, { slug: 'meta-chan', title: 'Renamed' }); // v6
      const legacyChanDiff = {
        channel: {
          before: { title: 'Meta Channel' },
          after: { title: 'Renamed' },
        },
      };
      await env.DB.prepare(
        `UPDATE revisions SET diff_json = ? WHERE channel_slug = ? AND version = '${tv(6)}'`,
      )
        .bind(JSON.stringify(legacyChanDiff), 'meta-chan')
        .run();

      const rbLegacyChan = await rollbackChannel(env.DB, 'meta-chan', tv(5));
      expect(rbLegacyChan.channel.title).toBe('Meta Channel');
      expect(rbLegacyChan.channel.image_url).toBeNull();
      expect(rbLegacyChan.channel.ttl).toBeNull();
    });

    it('P0-4: rejects patching archived channels, allows patching paused channels, validates/clears site_url, and prunes excess items on max_items shrink with rollback', async () => {
      // Invalid site_url rejected on create
      await expect(
        upsertChannel(env.DB, {
          slug: 'p04-chan',
          title: 'P0-4 Channel',
          description: 'Desc',
          site_url: 'javascript:alert(1)',
          max_items: 5,
          language: 'en-US',
          tags: ['ops'],
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      await expect(
        upsertChannel(env.DB, {
          slug: 'p04-chan',
          title: 'P0-4 Channel',
          description: 'Desc',
          site_url: 'not-a-url',
          max_items: 5,
          language: 'en-US',
          tags: ['ops'],
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      // v1: create with valid site_url and max_items = 5
      const v1 = await upsertChannel(env.DB, {
        slug: 'p04-chan',
        title: 'P0-4 Channel',
        description: 'Desc',
        site_url: 'https://example.com/blog',
        max_items: 5,
        language: 'en-US',
        tags: ['ops'],
      });
      expect(v1.channel.site_url).toBe('https://example.com/blog');

      // v2: publish 5 items
      await publishItems(env.DB, 'p04-chan', [
        makeItem('p1', 'Item 1', '2026-01-01T00:00:00.000Z'),
        makeItem('p2', 'Item 2', '2026-01-02T00:00:00.000Z'),
        makeItem('p3', 'Item 3', '2026-01-03T00:00:00.000Z'),
        makeItem('p4', 'Item 4', '2026-01-04T00:00:00.000Z'),
        makeItem('p5', 'Item 5', '2026-01-05T00:00:00.000Z'),
      ]);

      // Invalid site_url rejected on patch
      await expect(
        upsertChannel(env.DB, { slug: 'p04-chan', site_url: 'ftp://example.com' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      // v3: clear site_url with null and shrink max_items 5 -> 3 (should atomically prune p1, p2)
      const v3 = await upsertChannel(env.DB, {
        slug: 'p04-chan',
        site_url: null,
        max_items: 3,
      });
      expect(v3.version).toBe(tv(3));
      expect(v3.channel.site_url).toBeNull();
      expect(v3.channel.max_items).toBe(3);
      expect(v3.pruned).toBe(2);

      const itemsAfterShrink = await listItems(env.DB, 'p04-chan');
      expect(itemsAfterShrink.map((i) => i.guid)).toEqual(['p5', 'p4', 'p3']);

      const revsAfterShrink = await listRevisions(env.DB, 'p04-chan', 1);
      expect(revsAfterShrink[0]?.action).toBe('update_channel');
      expect(revsAfterShrink[0]?.diff.items?.map((d) => ({ guid: d.guid, op: d.op }))).toEqual([
        { guid: 'p2', op: 'prune' },
        { guid: 'p1', op: 'prune' },
      ]);

      // v4: rollback to v2 restores p1, p2, max_items=5, and site_url
      const rb = await rollbackChannel(env.DB, 'p04-chan', tv(2));
      expect(rb.version).toBe(tv(4));
      expect(rb.dry_run).toBe(false);
      expect(rb.items_restored).toBe(2);
      expect(rb.channel.max_items).toBe(5);
      expect(rb.channel.site_url).toBe('https://example.com/blog');
      const itemsAfterRb = await listItems(env.DB, 'p04-chan');
      expect(itemsAfterRb.map((i) => i.guid)).toEqual(['p5', 'p4', 'p3', 'p2', 'p1']);

      // v5: pause channel -> metadata patch IS allowed on paused channel
      await setChannelStatus(env.DB, 'p04-chan', 'paused');
      const pausedPatch = await upsertChannel(env.DB, {
        slug: 'p04-chan',
        title: 'Paused But Patched',
      });
      expect(pausedPatch.version).toBe(tv(6));
      expect(pausedPatch.channel.title).toBe('Paused But Patched');

      // v7: archive channel -> metadata patch MUST be rejected with CHANNEL_ARCHIVED
      await setChannelStatus(env.DB, 'p04-chan', 'archived');
      await expect(
        upsertChannel(env.DB, { slug: 'p04-chan', title: 'Should Fail' }),
      ).rejects.toMatchObject({ code: 'CHANNEL_ARCHIVED' });
    });

    it('P0-7: listChannelsLite filters by status and tag with zero queries against items', async () => {
      await upsertChannel(env.DB, {
        slug: 'lite-a',
        title: 'Lite A',
        description: 'Desc A',
        tags: ['ai', 'daily'],
        max_items: 50,
        language: 'en-US',
      });
      await upsertChannel(env.DB, {
        slug: 'lite-b',
        title: 'Lite B',
        description: 'Desc B',
        tags: ['finance'],
        max_items: 50,
        language: 'en-US',
      });
      await upsertChannel(env.DB, {
        slug: 'lite-c',
        title: 'Lite C',
        description: 'Desc C',
        tags: ['ai'],
        max_items: 50,
        language: 'en-US',
      });
      await setChannelStatus(env.DB, 'lite-b', 'paused');
      await setChannelStatus(env.DB, 'lite-c', 'archived');

      const executedSql: string[] = [];
      const spyDb = new Proxy(env.DB, {
        get(target, prop, receiver) {
          if (prop === 'prepare') {
            return (sql: string) => {
              executedSql.push(sql);
              return target.prepare(sql);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      const defaultLite = await listChannelsLite(spyDb);
      expect(defaultLite.map((c) => c.slug).sort()).toEqual(['lite-a', 'lite-b']);
      expect('item_count' in (defaultLite[0] ?? {})).toBe(false);
      expect('recent_titles' in (defaultLite[0] ?? {})).toBe(false);

      const allLite = await listChannelsLite(spyDb, { status: 'all' });
      expect(allLite).toHaveLength(3);

      const aiLite = await listChannelsLite(spyDb, { status: 'all', tag: 'ai' });
      expect(aiLite.map((c) => c.slug).sort()).toEqual(['lite-a', 'lite-c']);

      const pausedLite = await listChannelsLite(spyDb, { status: 'paused' });
      expect(pausedLite.map((c) => c.slug)).toEqual(['lite-b']);

      // Verify zero queries touched the items table
      expect(executedSql.length).toBeGreaterThanOrEqual(4);
      for (const sql of executedSql) {
        expect(sql.toLowerCase()).not.toContain('items');
      }
    });

    it('P1-1: rollbackChannel dryRun computes exact diff without mutating DB or bumping version', async () => {
      await upsertChannel(env.DB, {
        slug: 'dry-rb',
        title: 'Title v1',
        description: 'Desc v1',
        tags: ['v1'],
        max_items: 50,
        language: 'en-US',
      });

      // v2: publish d1, d2
      await publishItems(env.DB, 'dry-rb', [
        makeItem('d1', 'Item 1', '2026-01-01T00:00:00.000Z'),
        makeItem('d2', 'Item 2', '2026-01-02T00:00:00.000Z'),
      ]);

      // v3: update title, update d2, add d3, delete d1
      await upsertChannel(env.DB, { slug: 'dry-rb', title: 'Title v3' });
      await publishItems(env.DB, 'dry-rb', [
        makeItem('d2', 'Item 2 Edited', '2026-01-02T00:00:00.000Z'),
        makeItem('d3', 'Item 3 New', '2026-01-03T00:00:00.000Z'),
      ]);
      await deleteItem(env.DB, 'dry-rb', 'd1'); // v5

      const beforeChan = await getChannel(env.DB, 'dry-rb');
      expect(beforeChan?.version).toBe(tv(5));
      const beforeRevs = await listRevisions(env.DB, 'dry-rb', 20);

      // Dry-run rollback to v2
      const preview = await rollbackChannel(env.DB, 'dry-rb', tv(2), 'UTC', true);
      expect(preview.dry_run).toBe(true);
      expect(preview.version).toBe(tv(5));
      expect(preview.channel.version).toBe(tv(5));
      expect(preview.rolled_back_to).toBe(tv(2));
      
      expect(preview.items_restored).toBe(1); // d1
      expect(preview.items_reverted).toBe(1); // d2
      expect(preview.items_deleted).toBe(1); // d3
      expect(preview.channel_fields_reverted).toEqual(['title']);

      // Verify DB was NOT modified
      const afterPreviewChan = await getChannel(env.DB, 'dry-rb');
      expect(afterPreviewChan?.version).toBe(tv(5));
      expect(afterPreviewChan?.title).toBe('Title v3');
      const afterPreviewItems = await listItems(env.DB, 'dry-rb');
      expect(afterPreviewItems.map((i) => ({ guid: i.guid, title: i.title }))).toEqual([
        { guid: 'd3', title: 'Item 3 New' },
        { guid: 'd2', title: 'Item 2 Edited' },
      ]);
      const afterPreviewRevs = await listRevisions(env.DB, 'dry-rb', 20);
      expect(afterPreviewRevs).toHaveLength(beforeRevs.length);

      // Real rollback matches preview counts and mutates DB
      const applied = await rollbackChannel(env.DB, 'dry-rb', tv(2), 'UTC', false);
      expect(applied.dry_run).toBe(false);
      expect(applied.version).toBe(tv(6));
      expect(applied.items_restored).toBe(preview.items_restored);
      expect(applied.items_reverted).toBe(preview.items_reverted);
      expect(applied.items_deleted).toBe(preview.items_deleted);
      expect(applied.channel_fields_reverted).toEqual(preview.channel_fields_reverted);
      expect(applied.channel.title).toBe('Title v1');
    });

    it('P1-2: listItemsWithMeta supports since, total_count, has_more; deleteItems supports atomic batch deletion and rollback', async () => {
      await upsertChannel(env.DB, {
        slug: 'p12-chan',
        title: 'P1-2 Channel',
        description: 'Testing since/meta and batch delete',
        max_items: 50,
        language: 'en-US',
        tags: [],
      });

      await publishItems(env.DB, 'p12-chan', [
        makeItem('m1', 'Alpha 1', '2026-01-01T00:00:00.000Z'),
        makeItem('m2', 'Beta 2', '2026-01-02T00:00:00.000Z'),
        makeItem('m3', 'Alpha 3', '2026-01-03T00:00:00.000Z'),
        makeItem('m4', 'Alpha 4', '2026-01-04T00:00:00.000Z'),
        makeItem('m5', 'Beta 5', '2026-01-05T00:00:00.000Z'),
      ]);

      // since filter + pagination meta
      const page1 = await listItemsWithMeta(env.DB, 'p12-chan', {
        since: '2026-01-02T00:00:00.000Z',
        limit: 2,
        offset: 0,
      });
      expect(page1.total_count).toBe(4);
      expect(page1.has_more).toBe(true);
      expect(page1.items.map((i) => i.guid)).toEqual(['m5', 'm4']);

      const page2 = await listItemsWithMeta(env.DB, 'p12-chan', {
        since: '2026-01-02T00:00:00.000Z',
        limit: 2,
        offset: 2,
      });
      expect(page2.total_count).toBe(4);
      expect(page2.has_more).toBe(false);
      expect(page2.items.map((i) => i.guid)).toEqual(['m3', 'm2']);

      // Combined since + query
      const filtered = await listItemsWithMeta(env.DB, 'p12-chan', {
        since: '2026-01-02T00:00:00.000Z',
        query: 'Alpha',
      });
      expect(filtered.total_count).toBe(2);
      expect(filtered.has_more).toBe(false);
      expect(filtered.items.map((i) => i.guid)).toEqual(['m4', 'm3']);

      // Empty guids short-circuit
      const emptyMeta = await listItemsWithMeta(env.DB, 'p12-chan', { guids: [] });
      expect(emptyMeta).toEqual({ items: [], total_count: 0, has_more: false });

      // deleteItems validation: 0 guids or >20 unique guids rejected
      await expect(deleteItems(env.DB, 'p12-chan', [])).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      const tooMany = Array.from({ length: 21 }, (_, idx) => `g-${idx}`);
      await expect(deleteItems(env.DB, 'p12-chan', tooMany)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });

      // deleteItems with any missing guid throws ITEM_NOT_FOUND naming missing guids and mutates nothing
      try {
        await deleteItems(env.DB, 'p12-chan', ['m1', 'missing-a', 'missing-b']);
        expect.fail('Expected ITEM_NOT_FOUND');
      } catch (err) {
        expect(err).toBeInstanceOf(DbError);
        const dbErr = err as DbError;
        expect(dbErr.code).toBe('ITEM_NOT_FOUND');
        expect(dbErr.message).toContain('missing-a');
        expect(dbErr.message).toContain('missing-b');
        expect(dbErr.details?.missing_guids).toEqual(['missing-a', 'missing-b']);
      }
      // Verify m1 was NOT deleted
      expect((await listItems(env.DB, 'p12-chan')).map((i) => i.guid)).toContain('m1');

      // Atomic batch delete (with duplicate guid deduplicated) -> single revision bump (v2 -> v3)
      const batchDel = await deleteItems(env.DB, 'p12-chan', ['m1', 'm3', 'm1', 'm5']);
      expect(batchDel.version).toBe(tv(3));
      expect(batchDel.deleted.map((d) => d.guid)).toEqual(['m1', 'm3', 'm5']);

      const afterBatchDel = await listItems(env.DB, 'p12-chan');
      expect(afterBatchDel.map((i) => i.guid)).toEqual(['m4', 'm2']);

      const revs = await listRevisions(env.DB, 'p12-chan', 1);
      expect(revs[0]?.action).toBe('delete_item');
      expect(revs[0]?.diff.items?.map((d) => d.guid)).toEqual(['m1', 'm3', 'm5']);

      // Rollback restores all 3 batch-deleted items atomically
      const rb = await rollbackChannel(env.DB, 'p12-chan', tv(2));
      expect(rb.items_restored).toBe(3);
      expect((await listItems(env.DB, 'p12-chan')).map((i) => i.guid)).toEqual([
        'm5',
        'm4',
        'm3',
        'm2',
        'm1',
      ]);
    });

    it('supports per-channel instructions create, validation, patch, clear (null), and rollback', async () => {
      // Reject whitespace-only or >4000-char instructions
      await expect(
        upsertChannel(env.DB, {
          slug: 'inst-chan',
          title: 'Instructions Channel',
          description: 'Tests channel instructions',
          max_items: 20,
          language: 'en-US',
          tags: ['editorial'],
          instructions: '   ',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      await expect(
        upsertChannel(env.DB, {
          slug: 'inst-chan',
          title: 'Instructions Channel',
          description: 'Tests channel instructions',
          max_items: 20,
          language: 'en-US',
          tags: ['editorial'],
          instructions: 'x'.repeat(4001),
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      // v1: create with trimmed instructions
      const v1 = await upsertChannel(env.DB, {
        slug: 'inst-chan',
        title: 'Instructions Channel',
        description: 'Tests channel instructions',
        max_items: 20,
        language: 'en-US',
        tags: ['editorial'],
        instructions: '  Use concise bullet points.  ',
      });
      expect(v1.version).toBe(tv(1));
      expect(v1.channel.instructions).toBe('Use concise bullet points.');

      // No-op patch with identical trimmed instructions does not bump version
      const noop = await upsertChannel(env.DB, {
        slug: 'inst-chan',
        instructions: 'Use concise bullet points.',
      });
      expect(noop.version).toBe(tv(1));

      // v2: patch instructions
      const v2 = await upsertChannel(env.DB, {
        slug: 'inst-chan',
        instructions: 'Write in Chinese with TL;DR at the top.',
      });
      expect(v2.version).toBe(tv(2));
      expect(v2.channel.instructions).toBe('Write in Chinese with TL;DR at the top.');

      // v3: clear instructions to null
      const v3 = await upsertChannel(env.DB, {
        slug: 'inst-chan',
        instructions: null,
      });
      expect(v3.version).toBe(tv(3));
      expect(v3.channel.instructions).toBeNull();

      const fetchedV3 = await getChannel(env.DB, 'inst-chan');
      expect(fetchedV3?.instructions).toBeNull();

      // Rollback v3 -> v2 restores patched instructions
      const rbToV2 = await rollbackChannel(env.DB, 'inst-chan', tv(2));
      expect(rbToV2.version).toBe(tv(4));
      expect(rbToV2.channel_fields_reverted).toEqual(['instructions']);
      expect(rbToV2.channel.instructions).toBe('Write in Chinese with TL;DR at the top.');

      // Rollback v4 -> v1 restores original v1 instructions
      const rbToV1 = await rollbackChannel(env.DB, 'inst-chan', tv(1));
      expect(rbToV1.version).toBe(tv(5));
      expect(rbToV1.channel_fields_reverted).toEqual(['instructions']);
      expect(rbToV1.channel.instructions).toBe('Use concise bullet points.');

      // Backwards compatibility: a revision without instructions in diff.channel.before leaves instructions intact
      const v6 = await upsertChannel(env.DB, {
        slug: 'inst-chan',
        title: 'Renamed Instructions Channel',
      });
      expect(v6.version).toBe(tv(6));
      const rbTitleOnly = await rollbackChannel(env.DB, 'inst-chan', tv(5));
      expect(rbTitleOnly.channel_fields_reverted).toEqual(['title']);
      expect(rbTitleOnly.channel.instructions).toBe('Use concise bullet points.');
    });

    it('detects enclosure.duration changes in publishItems no-op check and restores duration on rollback', async () => {
      await upsertChannel(env.DB, {
        slug: 'podcast-chan',
        title: 'Podcast Channel',
        description: 'Audio and video episodes',
        max_items: 50,
        language: 'en-US',
        tags: ['podcast'],
      });

      const ep = makeItem('ep-1', 'Episode 1', '2026-12-29T10:00:00.000Z', {
        enclosure: {
          url: 'https://cdn.example.com/ep1.mp3',
          length: 102400,
          type: 'audio/mpeg',
          duration: 1200,
        },
      });

      // v2: initial publish with duration
      const pub1 = await publishItems(env.DB, 'podcast-chan', [ep]);
      expect(pub1.version).toBe(tv(2));
      expect(pub1.inserted).toBe(1);

      const listed1 = await listItems(env.DB, 'podcast-chan');
      expect(listed1[0]?.enclosure).toEqual({
        url: 'https://cdn.example.com/ep1.mp3',
        length: 102400,
        type: 'audio/mpeg',
        duration: 1200,
      });

      // Identical duration -> no-op (version stays 2)
      const noop = await publishItems(env.DB, 'podcast-chan', [ep]);
      expect(noop.version).toBe(tv(2));
      expect(noop.unchanged).toBe(1);
      expect(noop.updated).toBe(0);

      // v3: changing only enclosure.duration triggers update
      const pub2 = await publishItems(env.DB, 'podcast-chan', [
        {
          ...ep,
          enclosure: {
            url: 'https://cdn.example.com/ep1.mp3',
            length: 102400,
            type: 'audio/mpeg',
            duration: 1260,
          },
        },
      ]);
      expect(pub2.version).toBe(tv(3));
      expect(pub2.updated).toBe(1);
      expect(pub2.unchanged).toBe(0);

      const listed2 = await listItems(env.DB, 'podcast-chan');
      expect(listed2[0]?.enclosure?.duration).toBe(1260);

      // v4: rollback to v2 restores duration 1200
      const rb = await rollbackChannel(env.DB, 'podcast-chan', tv(2));
      expect(rb.version).toBe(tv(4));
      expect(rb.items_reverted).toBe(1);
      const listed3 = await listItems(env.DB, 'podcast-chan');
      expect(listed3[0]?.enclosure?.duration).toBe(1200);
    });
  });

  describe('archived channel 7-day auto-purge', () => {
    it('tracks archived_at on archive/restore and purges only channels archived >= 7 days ago', async () => {
      await upsertChannel(env.DB, {
        slug: 'old-archived',
        title: 'Old Archived',
        description: 'Should be purged',
        max_items: 20,
        language: 'en-US',
        tags: ['old'],
      });
      await publishItems(env.DB, 'old-archived', [
        makeItem('old-1', 'Old Item', '2026-12-01T00:00:00.000Z'),
      ]);
      const archivedOld = await setChannelStatus(env.DB, 'old-archived', 'archived');
      expect(archivedOld.channel.archived_at).toBeTruthy();
      expect(computePurgeAfter(archivedOld.channel.archived_at)).toBe(
        new Date(
          Date.parse(archivedOld.channel.archived_at!) + ARCHIVE_RETENTION_DAYS * 86_400_000,
        ).toISOString(),
      );

      // Set archived_at to 8 days before reference now
      const refNow = new Date('2026-12-30T03:00:00.000Z');
      const eightDaysAgo = new Date(refNow.getTime() - 8 * 86_400_000).toISOString();
      const threeDaysAgo = new Date(refNow.getTime() - 3 * 86_400_000).toISOString();

      await env.DB.prepare('UPDATE channels SET archived_at = ? WHERE slug = ?')
        .bind(eightDaysAgo, 'old-archived')
        .run();

      // Recent archived channel (3 days ago -> must be kept)
      await upsertChannel(env.DB, {
        slug: 'recent-archived',
        title: 'Recent Archived',
        description: 'Still in 7-day grace period',
        max_items: 20,
        language: 'en-US',
        tags: [],
      });
      await setChannelStatus(env.DB, 'recent-archived', 'archived');
      await env.DB.prepare('UPDATE channels SET archived_at = ? WHERE slug = ?')
        .bind(threeDaysAgo, 'recent-archived')
        .run();

      // Restored channel (archived then restored -> archived_at cleared -> must be kept)
      await upsertChannel(env.DB, {
        slug: 'restored-chan',
        title: 'Restored',
        description: 'Unarchived before deadline',
        max_items: 20,
        language: 'en-US',
        tags: [],
      });
      const tmpArch = await setChannelStatus(env.DB, 'restored-chan', 'archived');
      expect(tmpArch.channel.archived_at).toBeTruthy();
      const restored = await setChannelStatus(env.DB, 'restored-chan', 'active');
      expect(restored.channel.archived_at).toBeNull();
      expect(computePurgeAfter(restored.channel.archived_at)).toBeNull();

      // Run purge
      const purged = await purgeExpiredArchivedChannels(env.DB, refNow);
      expect(purged).toEqual(['old-archived']);

      // old-archived channel, items, and revisions are completely gone
      expect(await getChannel(env.DB, 'old-archived')).toBeNull();
      expect(await listItems(env.DB, 'old-archived')).toEqual([]);
      expect(await listRevisions(env.DB, 'old-archived')).toEqual([]);

      // recent-archived and restored-chan remain intact
      expect((await getChannel(env.DB, 'recent-archived'))?.status).toBe('archived');
      expect((await getChannel(env.DB, 'restored-chan'))?.status).toBe('active');

      // Freed slug can be reused cleanly
      const recreated = await upsertChannel(env.DB, {
        slug: 'old-archived',
        title: 'Recreated',
        description: 'Fresh start',
        max_items: 10,
        language: 'zh-CN',
        tags: [],
      });
      expect(recreated.created).toBe(true);
      expect(recreated.version).toBe(tv(1));
    });

    it('scheduled handler purges expired archived channels', async () => {
      await upsertChannel(env.DB, {
        slug: 'cron-expired',
        title: 'Cron Expired',
        description: 'Old archived channel',
        max_items: 10,
        language: 'en-US',
        tags: [],
      });
      await setChannelStatus(env.DB, 'cron-expired', 'archived');
      await env.DB.prepare('UPDATE channels SET archived_at = ? WHERE slug = ?')
        .bind('2020-01-01T00:00:00.000Z', 'cron-expired')
        .run();

      await worker.scheduled(
        {} as ScheduledController,
        env,
        { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
      );

      expect(await getChannel(env.DB, 'cron-expired')).toBeNull();
    });

    it('chunks purgeExpiredArchivedChannels across batches of 20 channels', async () => {
      const refNow = new Date('2026-12-30T03:00:00.000Z');
      const expiredAt = new Date(refNow.getTime() - 10 * 86_400_000).toISOString();

      for (let i = 1; i <= 25; i++) {
        const slug = `batch-arch-${String(i).padStart(2, '0')}`;
        await upsertChannel(env.DB, {
          slug,
          title: `Batch ${i}`,
          description: 'Expired channel',
          max_items: 10,
          language: 'en-US',
          tags: [],
        });
        await setChannelStatus(env.DB, slug, 'archived');
        await env.DB.prepare('UPDATE channels SET archived_at = ? WHERE slug = ?')
          .bind(expiredAt, slug)
          .run();
      }

      const purged = await purgeExpiredArchivedChannels(env.DB, refNow);
      expect(purged).toHaveLength(25);

      const remaining = await listChannels(env.DB, { status: 'all' });
      expect(remaining).toEqual([]);
    });
  });

  describe('global instructions (settings table)', () => {
    it('supports unconfigured v0, set v1, no-op v1, update v2, clear v3, clear no-op v3, re-set v4', async () => {
      // Unconfigured state -> null version
      const initial = await getGlobalInstructions(env.DB);
      expect(initial).toEqual({
        configured: false,
        instructions: null,
        version: null,
        updated_at: null,
      });

      // Clearing when unconfigured is a no-op and does not insert a row
      const clearUnconfigured = await setGlobalInstructions(env.DB, null);
      expect(clearUnconfigured).toEqual({
        configured: false,
        instructions: null,
        version: null,
        updated_at: null,
        changed: false,
      });
      const rowAfterClear = await env.DB.prepare(
        'SELECT * FROM settings WHERE key = ?',
      )
        .bind('global_instructions')
        .first();
      expect(rowAfterClear).toBeNull();

      // Set v1 (trims surrounding whitespace)
      const v1 = await setGlobalInstructions(env.DB, '  Use concise Markdown summaries.  ');
      expect(v1.configured).toBe(true);
      expect(v1.instructions).toBe('Use concise Markdown summaries.');
      expect(v1.version).toBe(tv(1));
      expect(v1.changed).toBe(true);
      expect(v1.updated_at).toBeTruthy();

      expect(await getGlobalInstructions(env.DB)).toEqual({
        configured: true,
        instructions: 'Use concise Markdown summaries.',
        version: tv(1),
        updated_at: v1.updated_at,
      });

      // No-op set with identical trimmed text keeps v1
      const noopV1 = await setGlobalInstructions(env.DB, 'Use concise Markdown summaries.');
      expect(noopV1).toEqual({
        configured: true,
        instructions: 'Use concise Markdown summaries.',
        version: tv(1),
        updated_at: v1.updated_at,
        changed: false,
      });

      // Update -> v2
      const v2 = await setGlobalInstructions(env.DB, 'Always include source attribution.');
      expect(v2.configured).toBe(true);
      expect(v2.instructions).toBe('Always include source attribution.');
      expect(v2.version).toBe(tv(2));
      expect(v2.changed).toBe(true);

      // Clear to null -> v3 (row retained for monotonic version)
      const v3 = await setGlobalInstructions(env.DB, null);
      expect(v3.configured).toBe(false);
      expect(v3.instructions).toBeNull();
      expect(v3.version).toBe(tv(3));
      expect(v3.changed).toBe(true);
      expect(v3.updated_at).toBeTruthy();

      expect(await getGlobalInstructions(env.DB)).toEqual({
        configured: false,
        instructions: null,
        version: tv(3),
        updated_at: v3.updated_at,
      });

      // Clear again -> no-op v3
      const noopV3 = await setGlobalInstructions(env.DB, null);
      expect(noopV3).toEqual({
        configured: false,
        instructions: null,
        version: tv(3),
        updated_at: v3.updated_at,
        changed: false,
      });

      // Re-set -> v4
      const v4 = await setGlobalInstructions(env.DB, 'Back with new global rules.');
      expect(v4.configured).toBe(true);
      expect(v4.instructions).toBe('Back with new global rules.');
      expect(v4.version).toBe(tv(4));
      expect(v4.changed).toBe(true);
    });

    it('validates global instructions length and type', async () => {
      await expect(setGlobalInstructions(env.DB, '')).rejects.toMatchObject({
        name: 'DbError',
        code: 'INVALID_INPUT',
      });
      await expect(setGlobalInstructions(env.DB, '   \n\t  ')).rejects.toMatchObject({
        name: 'DbError',
        code: 'INVALID_INPUT',
      });
      await expect(
        setGlobalInstructions(env.DB, 'x'.repeat(MAX_GLOBAL_INSTRUCTIONS_LENGTH + 1)),
      ).rejects.toMatchObject({
        name: 'DbError',
        code: 'INVALID_INPUT',
      });
      await expect(
        setGlobalInstructions(env.DB, undefined as unknown as string),
      ).rejects.toMatchObject({
        name: 'DbError',
        code: 'INVALID_INPUT',
      });
      await expect(
        setGlobalInstructions(env.DB, 123 as unknown as string),
      ).rejects.toMatchObject({
        name: 'DbError',
        code: 'INVALID_INPUT',
      });

      // Exactly MAX_GLOBAL_INSTRUCTIONS_LENGTH chars is accepted
      const exact = 'a'.repeat(MAX_GLOBAL_INSTRUCTIONS_LENGTH);
      const res = await setGlobalInstructions(env.DB, exact);
      expect(res.configured).toBe(true);
      expect(res.version).toBe(tv(1));
      expect(res.instructions).toBe(exact);
    });
  });

  describe('countItems, archive rollback preservation, and >90 channels chunking', () => {
    it('countItems returns exact item count for a channel', async () => {
      await upsertChannel(env.DB, {
        slug: 'count-ch',
        title: 'Count Channel',
        description: 'Testing countItems',
        tags: ['test'],
        language: 'en-US',
        max_items: 50,
      });
      expect(await countItems(env.DB, 'count-ch')).toBe(0);

      await publishItems(env.DB, 'count-ch', [
        makeItem('g-1', 'One', '2026-05-01T00:00:00Z'),
        makeItem('g-2', 'Two', '2026-05-02T00:00:00Z'),
        makeItem('g-3', 'Three', '2026-05-03T00:00:00Z'),
      ]);
      expect(await countItems(env.DB, 'count-ch')).toBe(3);

      await deleteItem(env.DB, 'count-ch', 'g-2');
      expect(await countItems(env.DB, 'count-ch')).toBe(2);
    });

    it('preserves previous_status and archived_at when rolling back to an archived state', async () => {
      // v1: active
      await upsertChannel(env.DB, {
        slug: 'arch-rb',
        title: 'Archive Rollback',
        description: 'Test archive metadata preservation',
        tags: ['test'],
        language: 'en-US',
        max_items: 20,
      });
      // v2: paused
      await setChannelStatus(env.DB, 'arch-rb', 'paused');
      // v3: archived (previous_status = 'paused', archived_at = T1)
      const v3 = await setChannelStatus(env.DB, 'arch-rb', 'archived');
      const originalArchivedAt = v3.channel.archived_at;
      expect(originalArchivedAt).toBeTruthy();
      expect(v3.channel.previous_status).toBe('paused');

      // Backdate archived_at in DB & revision diff to verify rollback does NOT reset timer to now
      const olderArchivedAt = '2026-01-10T12:00:00.000Z';
      await env.DB.prepare('UPDATE channels SET archived_at = ? WHERE slug = ?')
        .bind(olderArchivedAt, 'arch-rb')
        .run();

      // v4: unarchive back to paused (records before: { status: 'archived', previous_status: 'paused', archived_at: olderArchivedAt })
      const v4 = await setChannelStatus(env.DB, 'arch-rb', 'paused');
      expect(v4.channel.status).toBe('paused');
      expect(v4.channel.archived_at).toBeNull();
      expect(v4.channel.previous_status).toBeNull();

      // Rollback from v4 to v3 (archived)
      const rb = await rollbackChannel(env.DB, 'arch-rb', tv(3));
      expect(rb.channel.status).toBe('archived');
      expect(rb.channel.previous_status).toBe('paused');
      expect(rb.channel.archived_at).toBe(olderArchivedAt);

      const persisted = await getChannel(env.DB, 'arch-rb');
      expect(persisted?.status).toBe('archived');
      expect(persisted?.previous_status).toBe('paused');
      expect(persisted?.archived_at).toBe(olderArchivedAt);
    });

    it('listItems with includeContent: false returns content_md: null for html items', async () => {
      await upsertChannel(env.DB, {
        slug: 'html-meta',
        title: 'HTML Meta',
        description: 'Test includeContent false',
        tags: ['test'],
        language: 'en-US',
        max_items: 20,
      });
      await publishItems(env.DB, 'html-meta', [
        {
          ...makeItem('html-1', 'HTML Item', '2026-05-01T00:00:00Z'),
          content_format: 'html',
          content_md: null,
          content_html: '<p>Raw HTML</p>',
        },
        makeItem('md-1', 'MD Item', '2026-05-02T00:00:00Z'),
      ]);

      const items = await listItems(env.DB, 'html-meta', { includeContent: false });
      const htmlItem = items.find((i) => i.guid === 'html-1');
      const mdItem = items.find((i) => i.guid === 'md-1');
      expect(htmlItem?.content_md).toBeNull();
      expect(htmlItem?.content_html).toBe('');
      expect(mdItem?.content_md).toBe('');
      expect(mdItem?.content_html).toBe('');
    });

    it('listChannels chunks recent_titles queries cleanly when >90 channels exist', async () => {
      const total = 95;
      const now = new Date().toISOString();
      const chStmts: D1PreparedStatement[] = [];
      const itemStmts: D1PreparedStatement[] = [];
      for (let i = 0; i < total; i++) {
        const slug = `bulk-${String(i).padStart(3, '0')}`;
        chStmts.push(
          env.DB.prepare(
            `INSERT INTO channels (
              slug, title, description, tags_json, language, max_items,
              status, version, created_at, updated_at
            ) VALUES (?, ?, ?, '["bulk"]', 'en-US', 10, 'active', '2026.05.01.1', ?, ?)`,
          ).bind(slug, `Bulk ${i}`, `Desc ${i}`, now, now),
        );
        itemStmts.push(
          env.DB.prepare(
            `INSERT INTO items (
              channel_slug, guid, guid_is_permalink, title, content_format,
              content_md, content_html, categories_json, published_at, created_at, updated_at
            ) VALUES (?, ?, 0, ?, 'md', 'body', '<p>body</p>', '[]', ?, ?, ?)`,
          ).bind(slug, `g-${i}`, `Title ${i}`, now, now, now),
        );
      }
      await env.DB.batch(chStmts);
      await env.DB.batch(itemStmts);

      const channels = await listChannels(env.DB, { tag: 'bulk' });
      expect(channels).toHaveLength(total);
      expect(channels.every((ch) => ch.item_count === 1 && ch.recent_titles.length === 1)).toBe(
        true,
      );
      const last = channels.find((ch) => ch.slug === 'bulk-094');
      expect(last?.recent_titles).toEqual(['Title 94']);
    });

    it('searchItems paginates cleanly in SQL via json_each when >80 channels match a tag', async () => {
      const total = 85;
      const now = new Date().toISOString();
      const chStmts: D1PreparedStatement[] = [];
      const itemStmts: D1PreparedStatement[] = [];
      for (let i = 0; i < total; i++) {
        const slug = `tagch-${String(i).padStart(3, '0')}`;
        const pubAt = new Date(Date.parse('2026-12-01T00:00:00.000Z') + i * 1000).toISOString();
        chStmts.push(
          env.DB.prepare(
            `INSERT INTO channels (
              slug, title, description, tags_json, language, max_items,
              status, version, created_at, updated_at
            ) VALUES (?, ?, ?, '["many"]', 'en-US', 10, 'active', '2026.12.01.1', ?, ?)`,
          ).bind(slug, `Many ${i}`, `Desc ${i}`, now, now),
        );
        itemStmts.push(
          env.DB.prepare(
            `INSERT INTO items (
              channel_slug, guid, guid_is_permalink, title, content_format,
              content_md, content_html, categories_json, published_at, created_at, updated_at
            ) VALUES (?, ?, 0, ?, 'md', 'needle body', '<p>needle body</p>', '[]', ?, ?, ?)`,
          ).bind(slug, `m-${i}`, `Needle ${i}`, pubAt, now, now),
        );
      }
      await env.DB.batch(chStmts);
      await env.DB.batch(itemStmts);

      const page = await searchItems(env.DB, {
        query: 'needle',
        tag: 'many',
        limit: 5,
        offset: 10,
      });
      expect(page.total_count).toBe(total);
      expect(page.has_more).toBe(true);
      expect(page.items).toHaveLength(5);
      expect(page.items[0]?.guid).toBe('m-74');
    });

    it('guards prune DELETE statements against optimistic version conflicts when shrinking max_items', async () => {
      await upsertChannel(env.DB, {
        slug: 'shrink-race',
        title: 'Shrink Race',
        description: 'Tests guarded prune deletes',
        max_items: 5,
        language: 'en-US',
        tags: [],
      });
      await publishItems(env.DB, 'shrink-race', [
        makeItem('i1', 'Item 1', '2026-12-01T00:00:01.000Z'),
        makeItem('i2', 'Item 2', '2026-12-01T00:00:02.000Z'),
        makeItem('i3', 'Item 3', '2026-12-01T00:00:03.000Z'),
        makeItem('i4', 'Item 4', '2026-12-01T00:00:04.000Z'),
      ]);

      // Intercept db.batch once to simulate a concurrent writer advancing channels.version
      // right before upsertChannel executes its shrink batch.
      const originalBatch = env.DB.batch.bind(env.DB);
      let injected = false;
      const racingDb = new Proxy(env.DB, {
        get(target, prop, receiver) {
          if (prop === 'batch') {
            return async (stmts: D1PreparedStatement[]) => {
              if (!injected) {
                injected = true;
                await originalBatch([
                  target
                    .prepare("UPDATE channels SET version = '2099.01.01.99' WHERE slug = 'shrink-race'")
                ]);
              }
              return originalBatch(stmts);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      await upsertChannel(racingDb, {
        slug: 'shrink-race',
        max_items: 2,
      });
      // First attempt hit CONFLICT (must not have deleted items under stale version),
      // and retry succeeded cleanly with 2 items left and revision recorded.
      expect(injected).toBe(true);
      expect(await countItems(env.DB, 'shrink-race')).toBe(2);
      const ch = await getChannel(env.DB, 'shrink-race');
      expect(ch?.max_items).toBe(2);

      // Corrupt the latest revision diff_json and confirm rollback fails loudly instead of silently skipping.
      const revs = await listRevisions(env.DB, 'shrink-race', 5);
      await env.DB.prepare('UPDATE revisions SET diff_json = ? WHERE channel_slug = ? AND version = ?')
        .bind('{not-json', 'shrink-race', revs[0]!.version)
        .run();
      await expect(
        rollbackChannel(env.DB, 'shrink-race', revs[1]!.version),
      ).rejects.toMatchObject({
        code: 'INVALID_ROLLBACK',
      });
    });
  });
});
