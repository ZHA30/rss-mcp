import {
  buildPruneRevisionsStmt,
  DbError,
  isOptimisticLockError,
  requireChannel,
  withOptimisticRetry,
} from './channels.js';
import {
  type Channel,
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
import { computeNextVersionTag } from './version-tag.js';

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
  version: number;
  version_tag: string;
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
  version: number;
  version_tag: string;
  deleted: ItemSnapshot;
}

export interface DeleteItemsResult {
  channel: Channel;
  version: number;
  version_tag: string;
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
    const placeholders = opts.guids.map(() => '?').join(', ');
    whereSql += ` AND guid IN (${placeholders})`;
    binds.push(...opts.guids);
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
  const columns = includeContent
    ? 'id, channel_slug, guid, guid_is_permalink, title, link, author, summary, content_format, content_md, content_html, categories_json, comments, enclosure_json, source_json, image, published_at, created_at, updated_at'
    : 'id, channel_slug, guid, guid_is_permalink, title, link, author, summary, content_format, categories_json, comments, enclosure_json, source_json, image, published_at, created_at, updated_at';

  const { whereSql, binds } = buildListItemsWhere(slug, opts);
  let sql = `SELECT ${columns} FROM items ${whereSql} ORDER BY published_at DESC, id DESC`;

  if (opts?.limit !== undefined && opts?.offset !== undefined) {
    sql += ' LIMIT ? OFFSET ?';
    binds.push(opts.limit, opts.offset);
  } else if (opts?.limit !== undefined) {
    sql += ' LIMIT ?';
    binds.push(opts.limit);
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
      content_md: includeContent ? (contentFormat === 'html' ? null : row.content_md) : '',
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
        version_tag: channel.version_tag,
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

    // Fetch all existing items in channel (max_items <= 500) to support exact rolling prune & before snapshots
    const { results: existingRows } = await db
      .prepare('SELECT * FROM items WHERE channel_slug = ? ORDER BY published_at DESC, id DESC')
      .bind(slug)
      .all<ItemRow>();

    const existingByGuid = new Map<string, ItemRow>();
    const postState = new Map<string, { sortId: number; snapshot: ItemSnapshot }>();
    let maxExistingId = 0;

    for (const row of existingRows) {
      if (row.id > maxExistingId) maxExistingId = row.id;
      existingByGuid.set(row.guid, row);
      postState.set(row.guid, { sortId: row.id, snapshot: rowToItemSnapshot(row) });
    }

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
               WHERE channel_slug = ? AND guid = ?`,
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
            ),
        );

        itemDiffs.push({
          guid: item.guid,
          op: 'update',
          before: beforeSnapshot,
          after: afterSnapshot,
        });
        postState.set(item.guid, { sortId: existing.id, snapshot: afterSnapshot });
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
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            ),
        );

        itemDiffs.push({
          guid: item.guid,
          op: 'insert',
          before: null,
          after: afterSnapshot,
        });
        postState.set(item.guid, { sortId: nextVirtualId++, snapshot: afterSnapshot });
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
    const ordered = Array.from(postState.values()).sort((a, b) => {
      if (a.snapshot.published_at !== b.snapshot.published_at) {
        return a.snapshot.published_at > b.snapshot.published_at ? -1 : 1;
      }
      return b.sortId - a.sortId;
    });

    const toPrune = ordered.slice(channel.max_items);
    const pruned = toPrune.length;
    const prunedGuids = toPrune.map((entry) => entry.snapshot.guid);

    if (inserted === 0 && updated === 0 && pruned === 0) {
      return {
        channel,
        version: channel.version,
        version_tag: channel.version_tag,
        inserted: 0,
        updated: 0,
        unchanged,
        pruned: 0,
        pruned_guids: [],
        batch_duplicates: batchDuplicates,
        items: resultItems,
      };
    }

    for (const entry of toPrune) {
      stmts.push(
        db
          .prepare('DELETE FROM items WHERE channel_slug = ? AND guid = ?')
          .bind(slug, entry.snapshot.guid),
      );
      itemDiffs.push({
        guid: entry.snapshot.guid,
        op: 'prune',
        before: entry.snapshot,
        after: null,
      });
    }

    const newVersion = channel.version + 1;
    const newVersionTag = await computeNextVersionTag(
      db,
      slug,
      nowDate,
      channel.version_tag,
      timeZone,
    );
    const diff: RevisionDiff = { items: itemDiffs };
    const summaryParts = [`${inserted} inserted`, `${updated} updated`];
    if (unchanged > 0) summaryParts.push(`${unchanged} unchanged`);
    if (pruned > 0) summaryParts.push(`${pruned} pruned`);
    const summary = `Published items: ${summaryParts.join(', ')}`;

    const channelUpdateIndex = stmts.length;
    stmts.push(
      db
        .prepare(
          `UPDATE channels
           SET version = version + 1, version_tag = ?, last_published_at = ?, updated_at = ?
           WHERE slug = ? AND version = ?`,
        )
        .bind(newVersionTag, now, now, slug, channel.version),
      db
        .prepare(
          `INSERT INTO revisions (channel_slug, version, version_tag, action, summary, diff_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(slug, newVersion, newVersionTag, 'publish_items', summary, JSON.stringify(diff), now),
      buildPruneRevisionsStmt(db, slug),
    );

    let results: D1Result[];
    try {
      results = await db.batch(stmts);
    } catch (err) {
      if (isOptimisticLockError(err)) {
        throw new DbError(
          'CONFLICT',
          `Channel "${slug}" was modified concurrently. Please retry.`,
          { channel: slug, expected_version: channel.version },
        );
      }
      throw err;
    }

    if ((results[channelUpdateIndex]?.meta.changes ?? 0) === 0) {
      throw new DbError(
        'CONFLICT',
        `Channel "${slug}" was modified concurrently. Please retry.`,
        { channel: slug, expected_version: channel.version },
      );
    }

    const updatedChannel: Channel = {
      ...channel,
      version: newVersion,
      version_tag: newVersionTag,
      last_published_at: now,
      updated_at: now,
    };

    return {
      channel: updatedChannel,
      version: newVersion,
      version_tag: newVersionTag,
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
        db.prepare('DELETE FROM items WHERE channel_slug = ? AND guid = ?').bind(slug, guid),
      );
    }

    const newVersion = channel.version + 1;
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const newVersionTag = await computeNextVersionTag(
      db,
      slug,
      nowDate,
      channel.version_tag,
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
           SET version = version + 1, version_tag = ?, updated_at = ?
           WHERE slug = ? AND version = ?`,
        )
        .bind(newVersionTag, now, slug, channel.version),
      db
        .prepare(
          `INSERT INTO revisions (channel_slug, version, version_tag, action, summary, diff_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(slug, newVersion, newVersionTag, 'delete_item', summary, JSON.stringify(diff), now),
      buildPruneRevisionsStmt(db, slug),
    );

    let results: D1Result[];
    try {
      results = await db.batch(stmts);
    } catch (err) {
      if (isOptimisticLockError(err)) {
        throw new DbError(
          'CONFLICT',
          `Channel "${slug}" was modified concurrently. Please retry.`,
          { channel: slug, expected_version: channel.version },
        );
      }
      throw err;
    }

    if ((results[channelUpdateIndex]?.meta.changes ?? 0) === 0) {
      throw new DbError(
        'CONFLICT',
        `Channel "${slug}" was modified concurrently. Please retry.`,
        { channel: slug, expected_version: channel.version },
      );
    }

    const updatedChannel: Channel = {
      ...channel,
      version: newVersion,
      version_tag: newVersionTag,
      updated_at: now,
    };

    return {
      channel: updatedChannel,
      version: newVersion,
      version_tag: newVersionTag,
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
    version_tag: result.version_tag,
    deleted: result.deleted[0]!,
  };
}
