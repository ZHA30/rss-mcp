import { buildPruneRevisionsStmt, DbError, listChannelsLite, requireChannel } from './channels.js';
import { chunk, executeOptimisticBatch, withOptimisticRetry } from './optimistic.js';
import {
  type Channel,
  type ChannelStatus,
  enclosuresEqual,
  type ItemContentFormat,
  type ItemEnclosure,
  type ItemRow,
  type ItemSnapshot,
  type ItemSource,
  type RevisionDiff,
  type RevisionItemDiff,
  parseCategoriesJson,
  parseEnclosureJson,
  parseSourceJson,
  rowToItemSnapshot,
  sourcesEqual,
} from './types.js';
import { computeNextVersion } from './version-tag.js';

const MAX_LIST_LIMIT = 500;
const MAX_REVISION_DIFF_BYTES = 1_500_000;
const utf8Encoder = new TextEncoder();

export interface PreparedItem {
  guid: string;
  guid_is_permalink: boolean;
  title: string;
  link: string | null;
  author: string | null;
  summary: string | null;
  content_format: ItemContentFormat;
  content_md: string | null;
  content_html: string;
  categories: string[];
  comments: string | null;
  enclosure: ItemEnclosure | null;
  source: ItemSource | null;
  image: string | null;
  published_at: string;
  pubDateExplicit: boolean;
}

export interface ListItemsOptions {
  limit?: number;
  offset?: number;
  guids?: string[];
  query?: string;
  since?: string;
  includeContent?: boolean;
}

export interface ListItemsWithMetaResult {
  items: ItemSnapshot[];
  total_count: number;
  has_more: boolean;
}

export interface RecentItemTitle {
  guid: string;
  title: string;
  published_at: string;
}

export type PublishedAtSource = 'explicit' | 'preserved' | 'server_default';

export interface PublishedItemSummary {
  guid: string;
  title: string;
  action: 'inserted' | 'updated' | 'unchanged';
  published_at: string;
  published_at_source: PublishedAtSource;
}

export interface BatchDuplicateInfo {
  guid: string;
  count: number;
}

export interface PublishItemsResult {
  channel: Channel;
  version: string;
  inserted: number;
  updated: number;
  unchanged: number;
  pruned: number;
  pruned_guids: string[];
  batch_duplicates: BatchDuplicateInfo[];
  items: PublishedItemSummary[];
}

export interface DeleteItemResult {
  channel: Channel;
  version: string;
  deleted: ItemSnapshot;
}

export interface DeleteItemsResult {
  channel: Channel;
  version: string;
  deleted: ItemSnapshot[];
}

function assertChannelActive(channel: Channel, operation: string): void {
  if (channel.status === 'paused') {
    throw new DbError(
      'CHANNEL_NOT_ACTIVE',
      `Channel "${channel.slug}" is paused and cannot ${operation}. Change status to "active" first.`,
      { channel: channel.slug, status: channel.status },
    );
  }
  if (channel.status === 'archived') {
    throw new DbError(
      'CHANNEL_ARCHIVED',
      `Channel "${channel.slug}" is archived and cannot ${operation}. Restore status to "active" first.`,
      { channel: channel.slug, status: channel.status },
    );
  }
}

function buildListItemsWhere(
  slug: string,
  opts?: ListItemsOptions,
): { whereSql: string; binds: unknown[] } {
  let whereSql = 'WHERE channel_slug = ?';
  const binds: unknown[] = [slug];

  if (opts?.guids && opts.guids.length > 0) {
    if (opts.guids.length <= 80) {
      const placeholders = opts.guids.map(() => '?').join(', ');
      whereSql += ` AND guid IN (${placeholders})`;
      binds.push(...opts.guids);
    } else {
      whereSql += ' AND guid IN (SELECT value FROM json_each(?))';
      binds.push(JSON.stringify(opts.guids));
    }
  }

  const trimmedSince = opts?.since?.trim();
  if (trimmedSince) {
    whereSql += ' AND published_at >= ?';
    binds.push(trimmedSince);
  }

  const trimmedQuery = opts?.query?.trim();
  if (trimmedQuery) {
    const escaped = trimmedQuery.replace(/[\\%_]/g, '\\$&');
    const pattern = `%${escaped}%`;
    whereSql +=
      " AND (LOWER(title) LIKE LOWER(?) ESCAPE '\\' OR LOWER(summary) LIKE LOWER(?) ESCAPE '\\' OR LOWER(link) LIKE LOWER(?) ESCAPE '\\' OR LOWER(content_md) LIKE LOWER(?) ESCAPE '\\' OR LOWER(content_html) LIKE LOWER(?) ESCAPE '\\')";
    binds.push(pattern, pattern, pattern, pattern, pattern);
  }

  return { whereSql, binds };
}

export async function listItems(
  db: D1Database,
  slug: string,
  opts?: ListItemsOptions,
): Promise<ItemSnapshot[]> {
  if (opts?.guids !== undefined && opts.guids.length === 0) {
    return [];
  }

  const includeContent = opts?.includeContent ?? true;
  const limit = opts?.limit === undefined ? undefined : Math.min(Math.max(Math.trunc(opts.limit), 0), MAX_LIST_LIMIT);
  const columns = includeContent
    ? 'id, channel_slug, guid, guid_is_permalink, title, link, author, summary, content_format, content_md, content_html, categories_json, comments, enclosure_json, source_json, image, published_at, created_at, updated_at'
    : 'id, channel_slug, guid, guid_is_permalink, title, link, author, summary, content_format, categories_json, comments, enclosure_json, source_json, image, published_at, created_at, updated_at';

  const { whereSql, binds } = buildListItemsWhere(slug, opts);
  let sql = `SELECT ${columns} FROM items ${whereSql} ORDER BY published_at DESC, id DESC`;

  if (limit !== undefined && opts?.offset !== undefined) {
    sql += ' LIMIT ? OFFSET ?';
    binds.push(limit, opts.offset);
  } else if (limit !== undefined) {
    sql += ' LIMIT ?';
    binds.push(limit);
  } else if (opts?.offset !== undefined) {
    sql += ' LIMIT -1 OFFSET ?';
    binds.push(opts.offset);
  }

  const { results } = await db.prepare(sql).bind(...binds).all<ItemRow>();

  return results.map((row) => {
    const contentFormat: ItemContentFormat = row.content_format === 'html' ? 'html' : 'md';
    return {
      guid: row.guid,
      guid_is_permalink: row.guid_is_permalink === 1,
      title: row.title,
      link: row.link,
      author: row.author,
      summary: row.summary,
      content_format: contentFormat,
      content_md: contentFormat === 'html' ? null : includeContent ? row.content_md : '',
      content_html: includeContent ? row.content_html : '',
      categories: parseCategoriesJson(row.categories_json),
      comments: row.comments ?? null,
      enclosure: parseEnclosureJson(row.enclosure_json),
      source: parseSourceJson(row.source_json),
      image: row.image ?? null,
      published_at: row.published_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });
}

export async function listItemsWithMeta(
  db: D1Database,
  slug: string,
  opts?: ListItemsOptions,
): Promise<ListItemsWithMetaResult> {
  if (opts?.guids !== undefined && opts.guids.length === 0) {
    return { items: [], total_count: 0, has_more: false };
  }

  const { whereSql, binds } = buildListItemsWhere(slug, opts);
  const [countRow, items] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM items ${whereSql}`)
      .bind(...binds)
      .first<{ cnt: number }>(),
    listItems(db, slug, opts),
  ]);

  const totalCount = Number(countRow?.cnt ?? 0);
  const offset = opts?.offset ?? 0;
  const hasMore = offset + items.length < totalCount;

  return {
    items,
    total_count: totalCount,
    has_more: hasMore,
  };
}

export async function countItems(db: D1Database, slug: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM items WHERE channel_slug = ?')
    .bind(slug)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

async function fetchItemsByGuids(
  db: D1Database,
  slug: string,
  guids: string[],
): Promise<ItemRow[]> {
  const rows: ItemRow[] = [];
  for (const guidChunk of chunk(guids, 90)) {
    const { results } = await db
      .prepare(
        `SELECT * FROM items WHERE channel_slug = ? AND guid IN (${guidChunk.map(() => '?').join(', ')})`,
      )
      .bind(slug, ...guidChunk)
      .all<ItemRow>();
    rows.push(...results);
  }
  return rows;
}

export async function getRecentItemTitles(
  db: D1Database,
  slug: string,
  limit = 5,
): Promise<RecentItemTitle[]> {
  const { results } = await db
    .prepare(
      `SELECT guid, title, published_at
       FROM items
       WHERE channel_slug = ?
       ORDER BY published_at DESC, id DESC
       LIMIT ?`,
    )
    .bind(slug, limit)
    .all<RecentItemTitle>();
  return results;
}

export async function publishItems(
  db: D1Database,
  slug: string,
  preparedItems: PreparedItem[],
  timeZone?: string,
): Promise<PublishItemsResult> {
  return withOptimisticRetry(async () => {
    const channel = await requireChannel(db, slug);
    assertChannelActive(channel, 'publish items');

    if (preparedItems.length === 0) {
      return {
        channel,
        version: channel.version,
        inserted: 0,
        updated: 0,
        unchanged: 0,
        pruned: 0,
        pruned_guids: [],
        batch_duplicates: [],
        items: [],
      };
    }

    // Deduplicate within batch by guid (last wins) while recording duplicate counts
    const dedupMap = new Map<string, PreparedItem>();
    const guidCounts = new Map<string, number>();
    for (const item of preparedItems) {
      guidCounts.set(item.guid, (guidCounts.get(item.guid) ?? 0) + 1);
      dedupMap.delete(item.guid);
      dedupMap.set(item.guid, item);
    }
    const batchItems = Array.from(dedupMap.values());
    const batchDuplicates: BatchDuplicateInfo[] = [];
    for (const [guid, count] of guidCounts) {
      if (count > 1) {
        batchDuplicates.push({ guid, count });
      }
    }

    // Existing rows only for batch GUIDs (insert/update/unchanged decisions & before snapshots)
    const existingRows = await fetchItemsByGuids(
      db,
      slug,
      batchItems.map((item) => item.guid),
    );
    const existingByGuid = new Map<string, ItemRow>();
    for (const row of existingRows) {
      existingByGuid.set(row.guid, row);
    }

    // Lightweight metadata for the whole channel (max_items <= 500) for exact rolling prune
    const { results: metaRows } = await db
      .prepare(
        'SELECT id, guid, published_at FROM items WHERE channel_slug = ? ORDER BY published_at DESC, id DESC',
      )
      .bind(slug)
      .all<{ id: number; guid: string; published_at: string }>();

    const postMeta = new Map<string, { sortId: number; published_at: string }>();
    let maxExistingId = 0;
    for (const row of metaRows) {
      if (row.id > maxExistingId) maxExistingId = row.id;
      postMeta.set(row.guid, { sortId: row.id, published_at: row.published_at });
    }
    const batchSnapshots = new Map<string, ItemSnapshot>();

    const nowDate = new Date();
    const now = nowDate.toISOString();
    const stmts: D1PreparedStatement[] = [];
    const itemDiffs: RevisionItemDiff[] = [];
    const resultItems: PublishedItemSummary[] = [];
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    let nextVirtualId = maxExistingId + 1;

    for (const item of batchItems) {
      const existing = existingByGuid.get(item.guid);
      const normalizedContentMd = item.content_format === 'html' ? null : (item.content_md ?? '');
      const dbContentMd = item.content_format === 'html' ? '' : (item.content_md ?? '');
      const categoriesJson = JSON.stringify(item.categories);
      const enclosureJson = item.enclosure ? JSON.stringify(item.enclosure) : null;
      const sourceJson = item.source ? JSON.stringify(item.source) : null;

      if (existing) {
        const beforeSnapshot = rowToItemSnapshot(existing);
        const effectivePublishedAt = item.pubDateExplicit
          ? item.published_at
          : existing.published_at;
        const publishedAtSource: PublishedAtSource = item.pubDateExplicit
          ? 'explicit'
          : 'preserved';

        const isUnchanged =
          item.title === beforeSnapshot.title &&
          item.link === beforeSnapshot.link &&
          item.author === beforeSnapshot.author &&
          item.summary === beforeSnapshot.summary &&
          item.content_format === beforeSnapshot.content_format &&
          normalizedContentMd === beforeSnapshot.content_md &&
          item.content_html === beforeSnapshot.content_html &&
          categoriesJson === JSON.stringify(beforeSnapshot.categories) &&
          item.comments === beforeSnapshot.comments &&
          enclosuresEqual(item.enclosure, beforeSnapshot.enclosure) &&
          sourcesEqual(item.source, beforeSnapshot.source) &&
          item.image === beforeSnapshot.image &&
          effectivePublishedAt === beforeSnapshot.published_at;

        if (isUnchanged) {
          unchanged++;
          resultItems.push({
            guid: item.guid,
            title: item.title,
            action: 'unchanged',
            published_at: effectivePublishedAt,
            published_at_source: publishedAtSource,
          });
          continue;
        }

        const afterSnapshot: ItemSnapshot = {
          guid: item.guid,
          guid_is_permalink: item.guid_is_permalink,
          title: item.title,
          link: item.link,
          author: item.author,
          summary: item.summary,
          content_format: item.content_format,
          content_md: normalizedContentMd,
          content_html: item.content_html,
          categories: [...item.categories],
          comments: item.comments,
          enclosure: item.enclosure ? { ...item.enclosure } : null,
          source: item.source ? { ...item.source } : null,
          image: item.image,
          published_at: effectivePublishedAt,
          created_at: existing.created_at,
          updated_at: now,
        };

        stmts.push(
          db
            .prepare(
              `UPDATE items
               SET guid_is_permalink = ?, title = ?, link = ?, author = ?, summary = ?,
                   content_format = ?, content_md = ?, content_html = ?,
                   categories_json = ?, comments = ?, enclosure_json = ?, source_json = ?, image = ?,
                   published_at = ?, updated_at = ?
               WHERE channel_slug = ? AND guid = ?
                 AND EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
            )
            .bind(
              afterSnapshot.guid_is_permalink ? 1 : 0,
              afterSnapshot.title,
              afterSnapshot.link,
              afterSnapshot.author,
              afterSnapshot.summary,
              afterSnapshot.content_format,
              dbContentMd,
              afterSnapshot.content_html,
              categoriesJson,
              afterSnapshot.comments,
              enclosureJson,
              sourceJson,
              afterSnapshot.image,
              afterSnapshot.published_at,
              afterSnapshot.updated_at,
              slug,
              item.guid,
              slug,
              channel.version,
            ),
        );

        itemDiffs.push({
          guid: item.guid,
          op: 'update',
          before: beforeSnapshot,
          after: afterSnapshot,
        });
        postMeta.set(item.guid, { sortId: existing.id, published_at: afterSnapshot.published_at });
        batchSnapshots.set(item.guid, afterSnapshot);
        updated++;
        resultItems.push({
          guid: item.guid,
          title: item.title,
          action: 'updated',
          published_at: afterSnapshot.published_at,
          published_at_source: publishedAtSource,
        });
      } else {
        const publishedAtSource: PublishedAtSource = item.pubDateExplicit
          ? 'explicit'
          : 'server_default';
        const afterSnapshot: ItemSnapshot = {
          guid: item.guid,
          guid_is_permalink: item.guid_is_permalink,
          title: item.title,
          link: item.link,
          author: item.author,
          summary: item.summary,
          content_format: item.content_format,
          content_md: normalizedContentMd,
          content_html: item.content_html,
          categories: [...item.categories],
          comments: item.comments,
          enclosure: item.enclosure ? { ...item.enclosure } : null,
          source: item.source ? { ...item.source } : null,
          image: item.image,
          published_at: item.published_at,
          created_at: now,
          updated_at: now,
        };

        stmts.push(
          db
            .prepare(
              `INSERT INTO items (
                channel_slug, guid, guid_is_permalink, title, link, author, summary,
                content_format, content_md, content_html,
                categories_json, comments, enclosure_json, source_json, image,
                published_at, created_at, updated_at
              ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
              WHERE EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
            )
            .bind(
              slug,
              afterSnapshot.guid,
              afterSnapshot.guid_is_permalink ? 1 : 0,
              afterSnapshot.title,
              afterSnapshot.link,
              afterSnapshot.author,
              afterSnapshot.summary,
              afterSnapshot.content_format,
              dbContentMd,
              afterSnapshot.content_html,
              categoriesJson,
              afterSnapshot.comments,
              enclosureJson,
              sourceJson,
              afterSnapshot.image,
              afterSnapshot.published_at,
              afterSnapshot.created_at,
              afterSnapshot.updated_at,
              slug,
              channel.version,
            ),
        );

        itemDiffs.push({
          guid: item.guid,
          op: 'insert',
          before: null,
          after: afterSnapshot,
        });
        postMeta.set(item.guid, { sortId: nextVirtualId++, published_at: afterSnapshot.published_at });
        batchSnapshots.set(item.guid, afterSnapshot);
        inserted++;
        resultItems.push({
          guid: item.guid,
          title: item.title,
          action: 'inserted',
          published_at: afterSnapshot.published_at,
          published_at_source: publishedAtSource,
        });
      }
    }

    // Determine items to prune beyond channel.max_items (ordered by published_at DESC, id DESC)
    const ordered = Array.from(postMeta.entries()).sort(([, a], [, b]) => {
      if (a.published_at !== b.published_at) {
        return a.published_at > b.published_at ? -1 : 1;
      }
      return b.sortId - a.sortId;
    });

    const prunedGuids = ordered.slice(channel.max_items).map(([guid]) => guid);
    const pruned = prunedGuids.length;

    if (inserted === 0 && updated === 0 && pruned === 0) {
      return {
        channel,
        version: channel.version,
        inserted: 0,
        updated: 0,
        unchanged,
        pruned: 0,
        pruned_guids: [],
        batch_duplicates: batchDuplicates,
        items: resultItems,
      };
    }

    const prunedSnapshots = new Map<string, ItemSnapshot>();
    const missingPruned: string[] = [];
    for (const guid of prunedGuids) {
      const row = existingByGuid.get(guid);
      const snap = batchSnapshots.get(guid) ?? (row ? rowToItemSnapshot(row) : undefined);
      if (snap) prunedSnapshots.set(guid, snap);
      else missingPruned.push(guid);
    }
    for (const row of await fetchItemsByGuids(db, slug, missingPruned)) {
      prunedSnapshots.set(row.guid, rowToItemSnapshot(row));
    }

    for (const guid of prunedGuids) {
      const snapshot = prunedSnapshots.get(guid);
      if (!snapshot) continue;
      stmts.push(
        db
          .prepare(
            `DELETE FROM items
             WHERE channel_slug = ? AND guid = ?
               AND EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
          )
          .bind(slug, guid, slug, channel.version),
      );
      itemDiffs.push({ guid, op: 'prune', before: snapshot, after: null });
    }

    const newVersion = await computeNextVersion(
      db,
      slug,
      nowDate,
      channel.version,
      timeZone,
    );
    const diff: RevisionDiff = { items: itemDiffs };
    const diffJson = JSON.stringify(diff);
    const diffBytes = utf8Encoder.encode(diffJson).byteLength;
    if (diffBytes > MAX_REVISION_DIFF_BYTES) {
      throw new DbError(
        'INVALID_INPUT',
        `Batch revision diff is too large (${Math.round(diffBytes / 1024)} KB, limit ${Math.round(MAX_REVISION_DIFF_BYTES / 1024)} KB). Split this batch into smaller calls (e.g. 5-15 items for long articles).`,
        { channel: slug, diff_bytes: diffBytes, max_diff_bytes: MAX_REVISION_DIFF_BYTES },
      );
    }
    const summaryParts = [`${inserted} inserted`, `${updated} updated`];
    if (unchanged > 0) summaryParts.push(`${unchanged} unchanged`);
    if (pruned > 0) summaryParts.push(`${pruned} pruned`);
    const summary = `Published items: ${summaryParts.join(', ')}`;

    const channelUpdateIndex = stmts.length;
    stmts.push(
      db
        .prepare(
          `UPDATE channels
           SET version = ?, last_published_at = ?, updated_at = ?
           WHERE slug = ? AND version = ?`,
        )
        .bind(newVersion, now, now, slug, channel.version),
      db
        .prepare(
          `INSERT INTO revisions (channel_slug, version, action, summary, diff_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(slug, newVersion, 'publish_items', summary, diffJson, now),
      buildPruneRevisionsStmt(db, slug),
    );

    await executeOptimisticBatch(db, stmts, slug, channel.version, channelUpdateIndex);

    const updatedChannel: Channel = {
      ...channel,
      version: newVersion,
      last_published_at: now,
      updated_at: now,
    };

    return {
      channel: updatedChannel,
      version: newVersion,
      inserted,
      updated,
      unchanged,
      pruned,
      pruned_guids: prunedGuids,
      batch_duplicates: batchDuplicates,
      items: resultItems,
    };
  });
}

export async function deleteItems(
  db: D1Database,
  slug: string,
  guids: string[],
  timeZone?: string,
): Promise<DeleteItemsResult> {
  const uniqueGuids: string[] = [];
  const seen = new Set<string>();
  for (const raw of guids) {
    if (typeof raw !== 'string' || raw.length === 0) {
      throw new DbError('INVALID_INPUT', 'Each guid must be a non-empty string.', {
        channel: slug,
      });
    }
    if (!seen.has(raw)) {
      seen.add(raw);
      uniqueGuids.push(raw);
    }
  }

  if (uniqueGuids.length < 1 || uniqueGuids.length > 20) {
    throw new DbError(
      'INVALID_INPUT',
      `deleteItems requires between 1 and 20 unique GUIDs (received ${uniqueGuids.length}).`,
      { channel: slug, count: uniqueGuids.length },
    );
  }

  return withOptimisticRetry(async () => {
    const channel = await requireChannel(db, slug);
    assertChannelActive(channel, 'delete items');

    const placeholders = uniqueGuids.map(() => '?').join(', ');
    const { results: existingRows } = await db
      .prepare(`SELECT * FROM items WHERE channel_slug = ? AND guid IN (${placeholders})`)
      .bind(slug, ...uniqueGuids)
      .all<ItemRow>();

    const byGuid = new Map<string, ItemRow>();
    for (const row of existingRows) {
      byGuid.set(row.guid, row);
    }

    const missingGuids = uniqueGuids.filter((g) => !byGuid.has(g));
    if (missingGuids.length > 0) {
      const message =
        missingGuids.length === 1
          ? `Item "${missingGuids[0]}" not found in channel "${slug}".`
          : `Items not found in channel "${slug}": ${missingGuids.join(', ')}.`;
      throw new DbError('ITEM_NOT_FOUND', message, {
        channel: slug,
        ...(missingGuids.length === 1 ? { guid: missingGuids[0] } : {}),
        missing_guids: missingGuids,
      });
    }

    const deletedSnapshots: ItemSnapshot[] = [];
    const itemDiffs: RevisionItemDiff[] = [];
    const stmts: D1PreparedStatement[] = [];

    for (const guid of uniqueGuids) {
      const beforeSnapshot = rowToItemSnapshot(byGuid.get(guid)!);
      deletedSnapshots.push(beforeSnapshot);
      itemDiffs.push({
        guid,
        op: 'delete',
        before: beforeSnapshot,
        after: null,
      });
      stmts.push(
        db
          .prepare(
            `DELETE FROM items
             WHERE channel_slug = ? AND guid = ?
               AND EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
          )
          .bind(slug, guid, slug, channel.version),
      );
    }

    const nowDate = new Date();
    const now = nowDate.toISOString();
    const newVersion = await computeNextVersion(
      db,
      slug,
      nowDate,
      channel.version,
      timeZone,
    );
    const diff: RevisionDiff = { items: itemDiffs };
    const summary =
      deletedSnapshots.length === 1
        ? `Deleted item "${deletedSnapshots[0]!.title}" (${deletedSnapshots[0]!.guid})`
        : `Deleted ${deletedSnapshots.length} items (${uniqueGuids.join(', ')})`;

    const channelUpdateIndex = stmts.length;
    stmts.push(
      db
        .prepare(
          `UPDATE channels
           SET version = ?, updated_at = ?
           WHERE slug = ? AND version = ?`,
        )
        .bind(newVersion, now, slug, channel.version),
      db
        .prepare(
          `INSERT INTO revisions (channel_slug, version, action, summary, diff_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(slug, newVersion, 'delete_item', summary, JSON.stringify(diff), now),
      buildPruneRevisionsStmt(db, slug),
    );

    await executeOptimisticBatch(db, stmts, slug, channel.version, channelUpdateIndex);

    const updatedChannel: Channel = {
      ...channel,
      version: newVersion,
      updated_at: now,
    };

    return {
      channel: updatedChannel,
      version: newVersion,
      deleted: deletedSnapshots,
    };
  });
}

export async function deleteItem(
  db: D1Database,
  slug: string,
  guid: string,
  timeZone?: string,
): Promise<DeleteItemResult> {
  const result = await deleteItems(db, slug, [guid], timeZone);
  return {
    channel: result.channel,
    version: result.version,
    deleted: result.deleted[0]!,
  };
}

export interface ChannelDomainStat {
  domain: string;
  count: number;
}

export interface SearchItemsOptions {
  query: string;
  limit?: number;
  offset?: number;
  status?: ChannelStatus | 'all';
  tag?: string;
  since?: string;
  includeContent?: boolean;
}

export interface SearchItemResult extends ItemSnapshot {
  channel_slug: string;
  channel_title: string;
}

export interface SearchItemsWithMetaResult {
  items: SearchItemResult[];
  total_count: number;
  has_more: boolean;
}

export async function searchItems(
  db: D1Database,
  opts: SearchItemsOptions,
): Promise<SearchItemsWithMetaResult> {
  const trimmedQuery = opts.query.trim();
  if (!trimmedQuery) {
    throw new DbError('INVALID_INPUT', 'query must be a non-empty string.');
  }

  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 20), 1), 100);
  const offset = Math.max(Math.trunc(opts.offset ?? 0), 0);
  const includeContent = opts.includeContent ?? false;

  const matchedChannels = await listChannelsLite(db, {
    status: opts.status,
    tag: opts.tag,
  });
  if (matchedChannels.length === 0) {
    return { items: [], total_count: 0, has_more: false };
  }

  // Filter channel slugs in SQL when tag filter is active (or bounded by <= 90 binds per chunk).
  // For the common no-tag case, join directly against channels status.
  const whereParts: string[] = [];
  const binds: unknown[] = [];

  if (opts.tag !== undefined && opts.tag !== '') {
    const channelSlugs = matchedChannels.map((c) => c.slug);
    if (channelSlugs.length <= 80) {
      whereParts.push(`i.channel_slug IN (${channelSlugs.map(() => '?').join(', ')})`);
      binds.push(...channelSlugs);
    } else {
      // Fallback for unusually large channel counts: query all matching status and filter in JS below.
      whereParts.push(
        opts.status === 'all'
          ? '1 = 1'
          : opts.status === 'active' || opts.status === 'paused' || opts.status === 'archived'
            ? 'c.status = ?'
            : "c.status != 'archived'",
      );
      if (opts.status === 'active' || opts.status === 'paused' || opts.status === 'archived') {
        binds.push(opts.status);
      }
    }
  } else if (opts.status === 'all') {
    whereParts.push('1 = 1');
  } else if (opts.status === 'active' || opts.status === 'paused' || opts.status === 'archived') {
    whereParts.push('c.status = ?');
    binds.push(opts.status);
  } else {
    whereParts.push("c.status != 'archived'");
  }

  const trimmedSince = opts.since?.trim();
  if (trimmedSince) {
    whereParts.push('i.published_at >= ?');
    binds.push(trimmedSince);
  }

  const escaped = trimmedQuery.replace(/[\\%_]/g, '\\$&');
  const pattern = `%${escaped}%`;
  whereParts.push(
    "(LOWER(i.title) LIKE LOWER(?) ESCAPE '\\' OR LOWER(i.summary) LIKE LOWER(?) ESCAPE '\\' OR LOWER(i.link) LIKE LOWER(?) ESCAPE '\\' OR LOWER(i.content_md) LIKE LOWER(?) ESCAPE '\\' OR LOWER(i.content_html) LIKE LOWER(?) ESCAPE '\\')",
  );
  binds.push(pattern, pattern, pattern, pattern, pattern);

  const whereSql = `WHERE ${whereParts.join(' AND ')}`;
  const useJsTagFilter = opts.tag !== undefined && opts.tag !== '' && matchedChannels.length > 80;
  const allowedSlugSet = useJsTagFilter ? new Set(matchedChannels.map((c) => c.slug)) : null;

  const columns = includeContent
    ? 'i.id, i.channel_slug, c.title AS channel_title, i.guid, i.guid_is_permalink, i.title, i.link, i.author, i.summary, i.content_format, i.content_md, i.content_html, i.categories_json, i.comments, i.enclosure_json, i.source_json, i.image, i.published_at, i.created_at, i.updated_at'
    : 'i.id, i.channel_slug, c.title AS channel_title, i.guid, i.guid_is_permalink, i.title, i.link, i.author, i.summary, i.content_format, i.categories_json, i.comments, i.enclosure_json, i.source_json, i.image, i.published_at, i.created_at, i.updated_at';

  const mapRow = (row: ItemRow & { channel_title: string }): SearchItemResult => {
    const contentFormat: ItemContentFormat = row.content_format === 'html' ? 'html' : 'md';
    return {
      channel_slug: row.channel_slug,
      channel_title: row.channel_title,
      guid: row.guid,
      guid_is_permalink: row.guid_is_permalink === 1,
      title: row.title,
      link: row.link,
      author: row.author,
      summary: row.summary,
      content_format: contentFormat,
      content_md: contentFormat === 'html' ? null : includeContent ? row.content_md : '',
      content_html: includeContent ? row.content_html : '',
      categories: parseCategoriesJson(row.categories_json),
      comments: row.comments ?? null,
      enclosure: parseEnclosureJson(row.enclosure_json),
      source: parseSourceJson(row.source_json),
      image: row.image ?? null,
      published_at: row.published_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  };

  if (useJsTagFilter) {
    const { results } = await db
      .prepare(
        `SELECT ${columns}
         FROM items i
         INNER JOIN channels c ON c.slug = i.channel_slug
         ${whereSql}
         ORDER BY i.published_at DESC, i.id DESC`,
      )
      .bind(...binds)
      .all<ItemRow & { channel_title: string }>();
    const filtered = results.filter((row) => allowedSlugSet!.has(row.channel_slug));
    const page = filtered.slice(offset, offset + limit).map(mapRow);
    return {
      items: page,
      total_count: filtered.length,
      has_more: offset + page.length < filtered.length,
    };
  }

  const [countRow, listResult] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM items i
         INNER JOIN channels c ON c.slug = i.channel_slug
         ${whereSql}`,
      )
      .bind(...binds)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT ${columns}
         FROM items i
         INNER JOIN channels c ON c.slug = i.channel_slug
         ${whereSql}
         ORDER BY i.published_at DESC, i.id DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...binds, limit, offset)
      .all<ItemRow & { channel_title: string }>(),
  ]);

  const totalCount = Number(countRow?.cnt ?? 0);
  const items = listResult.results.map(mapRow);
  return {
    items,
    total_count: totalCount,
    has_more: offset + items.length < totalCount,
  };
}

export interface ChannelStats {
  window_days: number;
  total_items: number;
  recent_items_count: number;
  source_domains: ChannelDomainStat[];
}

export async function getChannelStats(
  db: D1Database,
  slug: string,
  windowDays = 7,
): Promise<ChannelStats> {
  const cutoff = new Date(Date.now() - windowDays * 86_400_000).toISOString();
  const { results } = await db
    .prepare('SELECT link, published_at FROM items WHERE channel_slug = ?')
    .bind(slug)
    .all<{ link: string | null; published_at: string }>();

  let recentItemsCount = 0;
  const domainCounts = new Map<string, number>();

  for (const row of results) {
    if (row.published_at >= cutoff) {
      recentItemsCount++;
      if (row.link) {
        try {
          const domain = new URL(row.link).hostname.toLowerCase().replace(/^www\./, '');
          if (domain) {
            domainCounts.set(domain, (domainCounts.get(domain) ?? 0) + 1);
          }
        } catch {
          // Ignore malformed URLs
        }
      }
    }
  }

  const sourceDomains = Array.from(domainCounts.entries())
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.domain.localeCompare(b.domain)))
    .slice(0, 20);

  return {
    window_days: windowDays,
    total_items: results.length,
    recent_items_count: recentItemsCount,
    source_domains: sourceDomains,
  };
}
