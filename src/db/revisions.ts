import {
  buildPruneRevisionsStmt,
  channelToMetaSnapshot,
  DbError,
  MAX_REVISIONS,
  requireChannel,
} from './channels.js';
import { chunk, executeOptimisticBatch, withOptimisticRetry } from './optimistic.js';
import {
  type Channel,
  type ChannelMetaSnapshot,
  enclosuresEqual,
  type ItemRow,
  type ItemSnapshot,
  normalizeItemSnapshot,
  type RevisionDiff,
  type RevisionItemDiff,
  type RevisionRecord,
  type RevisionRow,
  rowToItemSnapshot,
  sourcesEqual,
} from './types.js';
import { computeNextVersionTag } from './version-tag.js';

export interface RollbackResult {
  channel: Channel;
  version: number;
  version_tag: string;
  rolled_back_to: number;
  rolled_back_to_tag?: string;
  dry_run: boolean;
  items_restored: number;
  items_reverted: number;
  items_deleted: number;
  channel_fields_reverted: string[];
}

function rowToRevisionRecord(row: RevisionRow): RevisionRecord {
  let diff: RevisionDiff = {};
  try {
    diff = JSON.parse(row.diff_json) as RevisionDiff;
  } catch {
    diff = {};
  }
  return {
    version: row.version,
    version_tag: row.version_tag,
    action: row.action,
    summary: row.summary,
    diff,
    created_at: row.created_at,
  };
}

function snapshotsEqual(a: ItemSnapshot, b: ItemSnapshot): boolean {
  return (
    a.guid === b.guid &&
    a.guid_is_permalink === b.guid_is_permalink &&
    a.title === b.title &&
    a.link === b.link &&
    a.author === b.author &&
    a.summary === b.summary &&
    a.content_format === b.content_format &&
    a.content_md === b.content_md &&
    a.content_html === b.content_html &&
    JSON.stringify(a.categories) === JSON.stringify(b.categories) &&
    a.comments === b.comments &&
    enclosuresEqual(a.enclosure, b.enclosure) &&
    sourcesEqual(a.source, b.source) &&
    a.image === b.image &&
    a.published_at === b.published_at &&
    a.created_at === b.created_at &&
    a.updated_at === b.updated_at
  );
}

export async function listRevisions(
  db: D1Database,
  slug: string,
  limit = 5,
): Promise<RevisionRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM revisions
       WHERE channel_slug = ?
       ORDER BY version DESC
       LIMIT ?`,
    )
    .bind(slug, limit)
    .all<RevisionRow>();

  return results.map(rowToRevisionRecord);
}

export async function rollbackChannel(
  db: D1Database,
  slug: string,
  targetVersion?: number | string,
  timeZone?: string,
  dryRun = false,
): Promise<RollbackResult> {
  return withOptimisticRetry(async () => {
    const channel = await requireChannel(db, slug);

    if (channel.status === 'archived') {
      throw new DbError(
        'CHANNEL_ARCHIVED',
        `Channel "${slug}" is archived and cannot be rolled back. Restore status to "active" or "paused" first.`,
        { channel: slug, status: channel.status },
      );
    }

    let target: number;
    let rolledBackToTag: string | undefined;

    if (typeof targetVersion === 'string') {
      const tag = targetVersion.trim();
      const matched = await db
        .prepare(
          `SELECT version, version_tag FROM revisions
           WHERE channel_slug = ? AND version_tag = ?
           ORDER BY version DESC
           LIMIT 1`,
        )
        .bind(slug, tag)
        .first<{ version: number; version_tag: string }>();

      if (!matched) {
        const { results: recentRows } = await db
          .prepare(
            `SELECT version, version_tag FROM revisions
             WHERE channel_slug = ?
             ORDER BY version DESC
             LIMIT 10`,
          )
          .bind(slug)
          .all<{ version: number; version_tag: string }>();

        throw new DbError(
          'REVISION_NOT_FOUND',
          `Revision with version_tag "${tag}" not found for channel "${slug}".`,
          {
            channel: slug,
            target_version: tag,
            available_revisions: recentRows,
          },
        );
      }

      target = matched.version;
      rolledBackToTag = matched.version_tag;
    } else {
      target = targetVersion ?? channel.version - 1;
    }

    if (!Number.isInteger(target) || target < 1 || target >= channel.version) {
      throw new DbError(
        'INVALID_ROLLBACK',
        `Invalid target version ${target} for channel "${slug}" (current version: ${channel.version}). Must satisfy 1 <= targetVersion < ${channel.version}.`,
        { channel: slug, target_version: target, current_version: channel.version },
      );
    }

    if (rolledBackToTag === undefined) {
      const targetRow = await db
        .prepare(
          `SELECT version_tag FROM revisions
           WHERE channel_slug = ? AND version = ?
           LIMIT 1`,
        )
        .bind(slug, target)
        .first<{ version_tag: string }>();
      if (targetRow?.version_tag) {
        rolledBackToTag = targetRow.version_tag;
      }
    }

    const expectedCount = channel.version - target;
    const { results: revRows } = await db
      .prepare(
        `SELECT * FROM revisions
         WHERE channel_slug = ? AND version > ? AND version <= ?
         ORDER BY version DESC`,
      )
      .bind(slug, target, channel.version)
      .all<RevisionRow>();

    const revisions = revRows.map(rowToRevisionRecord);

    // Verify contiguous revision chain in (target, channel.version]
    let contiguous = revisions.length === expectedCount;
    if (contiguous) {
      for (let i = 0; i < expectedCount; i++) {
        if (revisions[i]?.version !== channel.version - i) {
          contiguous = false;
          break;
        }
      }
    }

    if (!contiguous) {
      throw new DbError(
        'INVALID_ROLLBACK',
        `Cannot rollback channel "${slug}" to version ${target}: required revisions (${target + 1}..${channel.version}) are not all available in history (max retained: ${MAX_REVISIONS}).`,
        { channel: slug, target_version: target, current_version: channel.version },
      );
    }

    // 1. Compute target channel metadata by replaying inverse channel diffs
    const currentMeta: ChannelMetaSnapshot = {
      ...channelToMetaSnapshot(channel),
      previous_status: channel.previous_status ?? null,
      archived_at: channel.archived_at,
    };
    const targetMeta: ChannelMetaSnapshot = {
      ...currentMeta,
      tags: [...currentMeta.tags],
    };

    for (const rev of revisions) {
      const chBefore = rev.diff.channel?.before;
      if (!chBefore) continue;
      if (chBefore.title !== undefined) targetMeta.title = chBefore.title;
      if (chBefore.description !== undefined) targetMeta.description = chBefore.description;
      if (chBefore.tags !== undefined) targetMeta.tags = [...chBefore.tags];
      if (chBefore.site_url !== undefined) targetMeta.site_url = chBefore.site_url;
      if (chBefore.image_url !== undefined) targetMeta.image_url = chBefore.image_url;
      if (chBefore.ttl !== undefined) targetMeta.ttl = chBefore.ttl;
      if (chBefore.instructions !== undefined) targetMeta.instructions = chBefore.instructions;
      if (chBefore.language !== undefined) targetMeta.language = chBefore.language;
      if (chBefore.max_items !== undefined) targetMeta.max_items = chBefore.max_items;
      if (chBefore.status !== undefined) targetMeta.status = chBefore.status;
      if (chBefore.previous_status !== undefined) targetMeta.previous_status = chBefore.previous_status;
      if (chBefore.archived_at !== undefined) targetMeta.archived_at = chBefore.archived_at;
    }

    const channelBefore: Partial<ChannelMetaSnapshot> = {};
    const channelAfter: Partial<ChannelMetaSnapshot> = {};
    const channelFieldsReverted: string[] = [];

    if (targetMeta.title !== currentMeta.title) {
      channelBefore.title = currentMeta.title;
      channelAfter.title = targetMeta.title;
      channelFieldsReverted.push('title');
    }
    if (targetMeta.description !== currentMeta.description) {
      channelBefore.description = currentMeta.description;
      channelAfter.description = targetMeta.description;
      channelFieldsReverted.push('description');
    }
    if (JSON.stringify(targetMeta.tags) !== JSON.stringify(currentMeta.tags)) {
      channelBefore.tags = [...currentMeta.tags];
      channelAfter.tags = [...targetMeta.tags];
      channelFieldsReverted.push('tags');
    }
    if (targetMeta.site_url !== currentMeta.site_url) {
      channelBefore.site_url = currentMeta.site_url;
      channelAfter.site_url = targetMeta.site_url;
      channelFieldsReverted.push('site_url');
    }
    if (targetMeta.image_url !== currentMeta.image_url) {
      channelBefore.image_url = currentMeta.image_url;
      channelAfter.image_url = targetMeta.image_url;
      channelFieldsReverted.push('image_url');
    }
    if (targetMeta.ttl !== currentMeta.ttl) {
      channelBefore.ttl = currentMeta.ttl;
      channelAfter.ttl = targetMeta.ttl;
      channelFieldsReverted.push('ttl');
    }
    if (targetMeta.instructions !== currentMeta.instructions) {
      channelBefore.instructions = currentMeta.instructions;
      channelAfter.instructions = targetMeta.instructions;
      channelFieldsReverted.push('instructions');
    }
    if (targetMeta.language !== currentMeta.language) {
      channelBefore.language = currentMeta.language;
      channelAfter.language = targetMeta.language;
      channelFieldsReverted.push('language');
    }
    if (targetMeta.max_items !== currentMeta.max_items) {
      channelBefore.max_items = currentMeta.max_items;
      channelAfter.max_items = targetMeta.max_items;
      channelFieldsReverted.push('max_items');
    }
    if (targetMeta.status !== currentMeta.status) {
      channelBefore.status = currentMeta.status;
      channelAfter.status = targetMeta.status;
      channelFieldsReverted.push('status');
    }

    // Normalize archive bookkeeping for the target state
    const nowDate = new Date();
    const now = nowDate.toISOString();
    if (targetMeta.status === 'archived') {
      // Legacy revisions may lack archive bookkeeping: fall back to sane values
      if (!targetMeta.archived_at) targetMeta.archived_at = now;
      if (!targetMeta.previous_status) {
        targetMeta.previous_status =
          currentMeta.status === 'active' || currentMeta.status === 'paused'
            ? currentMeta.status
            : 'paused';
      }
    } else {
      targetMeta.archived_at = null;
      targetMeta.previous_status = null;
    }
    if (targetMeta.previous_status !== currentMeta.previous_status) {
      channelBefore.previous_status = currentMeta.previous_status ?? null;
      channelAfter.previous_status = targetMeta.previous_status ?? null;
      channelFieldsReverted.push('previous_status');
    }
    if (targetMeta.archived_at !== currentMeta.archived_at) {
      channelBefore.archived_at = currentMeta.archived_at ?? null;
      channelAfter.archived_at = targetMeta.archived_at ?? null;
      channelFieldsReverted.push('archived_at');
    }

    // 2. Compute target item states by replaying inverse item diffs
    const touchedGuids = new Set<string>();
    for (const rev of revisions) {
      if (rev.diff.items) {
        for (const itemDiff of rev.diff.items) {
          touchedGuids.add(itemDiff.guid);
        }
      }
    }

    const currentByGuid = new Map<string, ItemSnapshot>();
    if (touchedGuids.size > 0) {
      for (const guidChunk of chunk([...touchedGuids], 90)) {
        const { results: currentRows } = await db
          .prepare(
            `SELECT * FROM items WHERE channel_slug = ? AND guid IN (${guidChunk.map(() => '?').join(', ')})`,
          )
          .bind(slug, ...guidChunk)
          .all<ItemRow>();
        for (const row of currentRows) {
          currentByGuid.set(row.guid, rowToItemSnapshot(row));
        }
      }
    }

    const targetByGuid = new Map<string, ItemSnapshot | null>();
    for (const guid of touchedGuids) {
      targetByGuid.set(guid, currentByGuid.get(guid) ?? null);
    }

    for (const rev of revisions) {
      const items = rev.diff.items;
      if (!items) continue;
      for (let i = items.length - 1; i >= 0; i--) {
        const itemDiff = items[i]!;
        targetByGuid.set(
          itemDiff.guid,
          itemDiff.before ? normalizeItemSnapshot(itemDiff.before) : null,
        );
      }
    }

    // 3. Build atomic statements & rollback's own diff (so rollback itself is reversible)
    const stmts: D1PreparedStatement[] = [];
    const rollbackItemDiffs: RevisionItemDiff[] = [];
    let itemsRestored = 0;
    let itemsReverted = 0;
    let itemsDeleted = 0;

    for (const guid of touchedGuids) {
      const current = currentByGuid.get(guid) ?? null;
      const targetSnap = targetByGuid.get(guid) ?? null;

      if (current === null && targetSnap === null) {
        continue;
      }

      if (current !== null && targetSnap === null) {
        stmts.push(
          db
            .prepare(
              `DELETE FROM items
               WHERE channel_slug = ? AND guid = ?
                 AND EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
            )
            .bind(slug, guid, slug, channel.version),
        );
        rollbackItemDiffs.push({
          guid,
          op: 'delete',
          before: current,
          after: null,
        });
        itemsDeleted++;
      } else if (current === null && targetSnap !== null) {
        const dbContentMd = targetSnap.content_format === 'html' ? '' : (targetSnap.content_md ?? '');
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
              targetSnap.guid,
              targetSnap.guid_is_permalink ? 1 : 0,
              targetSnap.title,
              targetSnap.link,
              targetSnap.author,
              targetSnap.summary,
              targetSnap.content_format,
              dbContentMd,
              targetSnap.content_html,
              JSON.stringify(targetSnap.categories),
              targetSnap.comments,
              targetSnap.enclosure ? JSON.stringify(targetSnap.enclosure) : null,
              targetSnap.source ? JSON.stringify(targetSnap.source) : null,
              targetSnap.image,
              targetSnap.published_at,
              targetSnap.created_at,
              targetSnap.updated_at,
              slug,
              channel.version,
            ),
        );
        rollbackItemDiffs.push({
          guid,
          op: 'insert',
          before: null,
          after: targetSnap,
        });
        itemsRestored++;
      } else if (current !== null && targetSnap !== null && !snapshotsEqual(current, targetSnap)) {
        const dbContentMd = targetSnap.content_format === 'html' ? '' : (targetSnap.content_md ?? '');
        stmts.push(
          db
            .prepare(
              `UPDATE items
               SET guid_is_permalink = ?, title = ?, link = ?, author = ?, summary = ?,
                   content_format = ?, content_md = ?, content_html = ?,
                   categories_json = ?, comments = ?, enclosure_json = ?, source_json = ?, image = ?,
                   published_at = ?, created_at = ?, updated_at = ?
               WHERE channel_slug = ? AND guid = ?
                 AND EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
            )
            .bind(
              targetSnap.guid_is_permalink ? 1 : 0,
              targetSnap.title,
              targetSnap.link,
              targetSnap.author,
              targetSnap.summary,
              targetSnap.content_format,
              dbContentMd,
              targetSnap.content_html,
              JSON.stringify(targetSnap.categories),
              targetSnap.comments,
              targetSnap.enclosure ? JSON.stringify(targetSnap.enclosure) : null,
              targetSnap.source ? JSON.stringify(targetSnap.source) : null,
              targetSnap.image,
              targetSnap.published_at,
              targetSnap.created_at,
              targetSnap.updated_at,
              slug,
              guid,
              slug,
              channel.version,
            ),
        );
        rollbackItemDiffs.push({
          guid,
          op: 'update',
          before: current,
          after: targetSnap,
        });
        itemsReverted++;
      }
    }

    if (dryRun) {
      return {
        channel,
        version: channel.version,
        version_tag: channel.version_tag,
        rolled_back_to: target,
        ...(rolledBackToTag ? { rolled_back_to_tag: rolledBackToTag } : {}),
        dry_run: true,
        items_restored: itemsRestored,
        items_reverted: itemsReverted,
        items_deleted: itemsDeleted,
        channel_fields_reverted: channelFieldsReverted,
      };
    }

    const newVersion = channel.version + 1;
    const newVersionTag = await computeNextVersionTag(
      db,
      slug,
      nowDate,
      channel.version_tag,
      timeZone,
    );

    const rollbackDiff: RevisionDiff = {
      rolled_back_to: target,
    };
    if (channelFieldsReverted.length > 0) {
      rollbackDiff.channel = {
        before: channelBefore,
        after: channelAfter,
      };
    }
    if (rollbackItemDiffs.length > 0) {
      rollbackDiff.items = rollbackItemDiffs;
    }

    const summary = `Rolled back channel from v${channel.version} to v${target}`;

    const channelUpdateIndex = stmts.length;
    stmts.push(
      db
        .prepare(
          `UPDATE channels
           SET title = ?, description = ?, tags_json = ?, site_url = ?, image_url = ?, ttl = ?, instructions = ?, language = ?,
               max_items = ?, status = ?, previous_status = ?, archived_at = ?,
               version = version + 1, version_tag = ?, updated_at = ?
           WHERE slug = ? AND version = ?`,
        )
        .bind(
          targetMeta.title,
          targetMeta.description,
          JSON.stringify(targetMeta.tags),
          targetMeta.site_url,
          targetMeta.image_url,
          targetMeta.ttl,
          targetMeta.instructions,
          targetMeta.language,
          targetMeta.max_items,
          targetMeta.status,
          targetMeta.previous_status ?? null,
          targetMeta.archived_at ?? null,
          newVersionTag,
          now,
          slug,
          channel.version,
        ),
      db
        .prepare(
          `INSERT INTO revisions (channel_slug, version, version_tag, action, summary, diff_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(slug, newVersion, newVersionTag, 'rollback', summary, JSON.stringify(rollbackDiff), now),
      buildPruneRevisionsStmt(db, slug, MAX_REVISIONS),
    );

    await executeOptimisticBatch(db, stmts, slug, channel.version, channelUpdateIndex);

    const updatedChannel: Channel = {
      ...channel,
      title: targetMeta.title,
      description: targetMeta.description,
      tags: targetMeta.tags,
      site_url: targetMeta.site_url,
      image_url: targetMeta.image_url,
      ttl: targetMeta.ttl,
      instructions: targetMeta.instructions,
      language: targetMeta.language,
      max_items: targetMeta.max_items,
      status: targetMeta.status,
      previous_status: targetMeta.previous_status ?? null,
      archived_at: targetMeta.archived_at ?? null,
      version: newVersion,
      version_tag: newVersionTag,
      updated_at: now,
    };

    return {
      channel: updatedChannel,
      version: newVersion,
      version_tag: newVersionTag,
      rolled_back_to: target,
      ...(rolledBackToTag ? { rolled_back_to_tag: rolledBackToTag } : {}),
      dry_run: false,
      items_restored: itemsRestored,
      items_reverted: itemsReverted,
      items_deleted: itemsDeleted,
      channel_fields_reverted: channelFieldsReverted,
    };
  });
}
