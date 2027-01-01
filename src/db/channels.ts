import {
  type Channel,
  type ChannelMetaSnapshot,
  type ChannelRow,
  type ChannelStatus,
  type ChannelSummary,
  DbError,
  type DbErrorCode,
  type ItemRow,
  type RevisionDiff,
  type RevisionItemDiff,
  rowToChannel,
  rowToItemSnapshot,
} from './types.js';
import { chunk, executeOptimisticBatch, serializeRevisionDiff, withOptimisticRetry } from './optimistic.js';
import { computeNextVersion } from './version-tag.js';
import {
  LANGUAGE_REGEX,
  MAX_CHANNEL_INSTRUCTIONS_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_MAX_ITEMS,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  MAX_TITLE_LENGTH,
  MAX_TTL,
  MIN_MAX_ITEMS,
  MIN_TTL,
  SLUG_REGEX,
  validateTagsList,
} from '../shared/channel-validation.js';

export { DbError, type DbErrorCode, MAX_CHANNEL_INSTRUCTIONS_LENGTH, SLUG_REGEX, withOptimisticRetry };

export const MAX_REVISIONS = 30;
export const ARCHIVE_RETENTION_DAYS = 7;

export function computePurgeAfter(
  archivedAt: string | null,
  retentionDays = ARCHIVE_RETENTION_DAYS,
): string | null {
  if (!archivedAt) return null;
  const parsed = Date.parse(archivedAt);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed + retentionDays * 86_400_000).toISOString();
}

export interface ListChannelsOptions {
  status?: ChannelStatus | 'all';
  tag?: string;
}

export interface UpsertChannelInput {
  slug: string;
  title?: string;
  description?: string;
  tags?: string[];
  site_url?: string | null;
  image_url?: string | null;
  ttl?: number | null;
  instructions?: string | null;
  language?: string;
  max_items?: number;
}

export interface UpsertChannelResult {
  channel: Channel;
  created: boolean;
  version: string;
  pruned?: number;
}

export interface SetChannelStatusResult {
  channel: Channel;
  version: string;
}

export interface RenameChannelResult {
  channel: Channel;
  old_slug: string;
  new_slug: string;
  renamed: boolean;
  version: string;
}

export function channelToMetaSnapshot(channel: Channel): ChannelMetaSnapshot {
  return {
    title: channel.title,
    description: channel.description,
    tags: [...channel.tags],
    site_url: channel.site_url,
    image_url: channel.image_url,
    ttl: channel.ttl,
    instructions: channel.instructions,
    language: channel.language,
    max_items: channel.max_items,
    status: channel.status,
  };
}

export function buildPruneRevisionsStmt(
  db: D1Database,
  slug: string,
  maxRevisions = MAX_REVISIONS,
): D1PreparedStatement {
  return db
    .prepare(
      `DELETE FROM revisions
       WHERE channel_slug = ?
         AND id NOT IN (
           SELECT id FROM revisions
           WHERE channel_slug = ?
           ORDER BY id DESC
           LIMIT ?
         )`,
    )
    .bind(slug, slug, maxRevisions);
}

export async function listChannels(
  db: D1Database,
  opts?: ListChannelsOptions,
): Promise<ChannelSummary[]> {
  const status = opts?.status;
  const excludeArchived = !(
    status === 'all' ||
    status === 'active' ||
    status === 'paused' ||
    status === 'archived'
  );
  const itemCountFilter = excludeArchived
    ? "WHERE channel_slug IN (SELECT slug FROM channels WHERE status != 'archived')"
    : status === 'active' || status === 'paused'
      ? `WHERE channel_slug IN (SELECT slug FROM channels WHERE status = '${status}')`
      : '';
  let sql = `
    SELECT c.*, COALESCE(ic.cnt, 0) AS item_count
    FROM channels c
    LEFT JOIN (
      SELECT channel_slug, COUNT(*) AS cnt
      FROM items
      ${itemCountFilter}
      GROUP BY channel_slug
    ) ic ON ic.channel_slug = c.slug
  `;
  const binds: unknown[] = [];

  if (status === 'all') {
    // no status filter
  } else if (status === 'active' || status === 'paused' || status === 'archived') {
    sql += ' WHERE c.status = ?';
    binds.push(status);
  } else {
    sql += " WHERE c.status != 'archived'";
  }

  sql += ' ORDER BY c.updated_at DESC, c.slug ASC';

  const stmt = binds.length > 0 ? db.prepare(sql).bind(...binds) : db.prepare(sql);
  const { results } = await stmt.all<ChannelRow & { item_count: number }>();

  const summaries: ChannelSummary[] = results.map((row) => ({
    ...rowToChannel(row),
    item_count: Number(row.item_count ?? 0),
    recent_titles: [],
  }));

  const filtered =
    opts?.tag !== undefined && opts.tag !== ''
      ? summaries.filter((ch) => ch.tags.includes(opts.tag!))
      : summaries;

  if (filtered.length === 0) {
    return filtered;
  }

  const slugs = filtered.map((ch) => ch.slug);
  const titlesBySlug = new Map<string, string[]>();
  for (const slugChunk of chunk(slugs, 50)) {
    const stmts = slugChunk.map((slug) =>
      db
        .prepare(
          `SELECT channel_slug, title
           FROM items
           WHERE channel_slug = ?
           ORDER BY published_at DESC, id DESC
           LIMIT 3`,
        )
        .bind(slug),
    );
    const batchResults = await db.batch<{ channel_slug: string; title: string }>(stmts);
    for (const res of batchResults) {
      for (const row of res.results) {
        let list = titlesBySlug.get(row.channel_slug);
        if (!list) {
          list = [];
          titlesBySlug.set(row.channel_slug, list);
        }
        list.push(row.title);
      }
    }
  }

  for (const ch of filtered) {
    ch.recent_titles = titlesBySlug.get(ch.slug) ?? [];
  }

  return filtered;
}

export async function listChannelsLite(
  db: D1Database,
  opts?: ListChannelsOptions,
): Promise<Channel[]> {
  const status = opts?.status;
  let sql = 'SELECT * FROM channels';
  const binds: unknown[] = [];

  if (status === 'all') {
    // no status filter
  } else if (status === 'active' || status === 'paused' || status === 'archived') {
    sql += ' WHERE status = ?';
    binds.push(status);
  } else {
    sql += " WHERE status != 'archived'";
  }

  sql += ' ORDER BY updated_at DESC, slug ASC';

  const stmt = binds.length > 0 ? db.prepare(sql).bind(...binds) : db.prepare(sql);
  const { results } = await stmt.all<ChannelRow>();
  const channels = results.map(rowToChannel);

  if (opts?.tag !== undefined && opts.tag !== '') {
    return channels.filter((ch) => ch.tags.includes(opts.tag!));
  }

  return channels;
}

export async function getChannel(db: D1Database, slug: string): Promise<Channel | null> {
  const row = await db
    .prepare('SELECT * FROM channels WHERE slug = ?')
    .bind(slug)
    .first<ChannelRow>();
  return row ? rowToChannel(row) : null;
}

export async function listActiveSlugs(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT slug FROM channels WHERE status != 'archived' ORDER BY slug ASC")
    .all<{ slug: string }>();
  return results.map((r) => r.slug);
}

export async function requireChannel(db: D1Database, slug: string): Promise<Channel> {
  const channel = await getChannel(db, slug);
  if (!channel) {
    const availableSlugs = await listActiveSlugs(db);
    const hint =
      availableSlugs.length > 0
        ? `Available channels: ${availableSlugs.join(', ')}`
        : 'No active channels exist yet.';
    throw new DbError('CHANNEL_NOT_FOUND', `Channel "${slug}" not found. ${hint}`, {
      channel: slug,
      available_channels: availableSlugs,
    });
  }
  return channel;
}

const REQUIRED_CREATE_FIELD_SPECS: Record<string, string> = {
  title: `title (non-empty string, 1-${MAX_TITLE_LENGTH} chars)`,
  description: `description (non-empty string, 1-${MAX_DESCRIPTION_LENGTH} chars)`,
  max_items: `max_items (integer, ${MIN_MAX_ITEMS}-${MAX_MAX_ITEMS})`,
  language: 'language (non-empty BCP-47 tag, e.g. "zh-CN", "en-US")',
  tags: 'tags (array of strings, e.g. ["ai", "daily"] or [])',
};

function validateMaxItems(maxItems: number): void {
  if (!Number.isInteger(maxItems) || maxItems < MIN_MAX_ITEMS || maxItems > MAX_MAX_ITEMS) {
    throw new DbError('INVALID_INPUT', `max_items must be an integer between ${MIN_MAX_ITEMS} and ${MAX_MAX_ITEMS}.`, {
      max_items: maxItems,
    });
  }
}

function validateHttpUrl(value: string, field: string, slug: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new DbError('INVALID_INPUT', `${field} must be a valid http(s) URL.`, {
      channel: slug,
      [field]: value,
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DbError('INVALID_INPUT', `${field} must use http or https protocol.`, {
      channel: slug,
      [field]: value,
    });
  }
}

function validateChannelFieldRanges(input: UpsertChannelInput): void {
  if (input.max_items !== undefined) {
    validateMaxItems(input.max_items);
  }
  if (input.ttl !== undefined && input.ttl !== null) {
    if (!Number.isInteger(input.ttl) || input.ttl < MIN_TTL || input.ttl > MAX_TTL) {
      throw new DbError('INVALID_INPUT', `ttl must be an integer between ${MIN_TTL} and ${MAX_TTL} minutes.`, {
        channel: input.slug,
        ttl: input.ttl,
      });
    }
  }
  if (input.site_url !== undefined && input.site_url !== null) {
    validateHttpUrl(input.site_url, 'site_url', input.slug);
  }
  if (input.image_url !== undefined && input.image_url !== null) {
    validateHttpUrl(input.image_url, 'image_url', input.slug);
  }
  if (typeof input.title === 'string' && input.title.trim().length > MAX_TITLE_LENGTH) {
    throw new DbError('INVALID_INPUT', `title must be between 1 and ${MAX_TITLE_LENGTH} characters.`, {
      channel: input.slug,
    });
  }
  if (typeof input.description === 'string' && input.description.trim().length > MAX_DESCRIPTION_LENGTH) {
    throw new DbError('INVALID_INPUT', `description must be between 1 and ${MAX_DESCRIPTION_LENGTH} characters.`, {
      channel: input.slug,
    });
  }
  if (input.instructions !== undefined && input.instructions !== null) {
    if (
      typeof input.instructions !== 'string' ||
      input.instructions.trim().length < 1 ||
      input.instructions.trim().length > MAX_CHANNEL_INSTRUCTIONS_LENGTH
    ) {
      throw new DbError(
        'INVALID_INPUT',
        `instructions must be between 1 and ${MAX_CHANNEL_INSTRUCTIONS_LENGTH} characters (or null to clear).`,
        { channel: input.slug },
      );
    }
  }
  if (
    input.tags !== undefined &&
    (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== 'string'))
  ) {
    throw new DbError('INVALID_INPUT', 'tags must be an array of strings.', {
      channel: input.slug,
    });
  }
  if (input.tags !== undefined) {
    const tagsStatus = validateTagsList(input.tags);
    if (tagsStatus === 'too_many') {
      throw new DbError('INVALID_INPUT', `tags may contain at most ${MAX_TAGS} items.`, {
        channel: input.slug,
        count: input.tags.length,
      });
    }
    if (tagsStatus === 'invalid_item') {
      throw new DbError(
        'INVALID_INPUT',
        `Each tag must be a non-empty string of at most ${MAX_TAG_LENGTH} characters.`,
        { channel: input.slug },
      );
    }
  }
  if (typeof input.language === 'string') {
    const language = input.language.trim();
    if (language.length > 0 && !LANGUAGE_REGEX.test(language)) {
      throw new DbError(
        'INVALID_INPUT',
        'language must be a non-empty BCP-47 style tag (e.g. "zh-CN", "en-US").',
        { channel: input.slug, language: input.language },
      );
    }
  }
}

export async function upsertChannel(
  db: D1Database,
  input: UpsertChannelInput,
  timeZone?: string,
): Promise<UpsertChannelResult> {
  if (!SLUG_REGEX.test(input.slug)) {
    throw new DbError(
      'INVALID_SLUG',
      `Invalid channel slug "${input.slug}". Must be 2-64 chars, lowercase alphanumeric and hyphens, no leading/trailing hyphen.`,
      { channel: input.slug },
    );
  }

  validateChannelFieldRanges(input);

  return withOptimisticRetry(async () => {
    const existing = await getChannel(db, input.slug);
    const nowDate = new Date();
    const now = nowDate.toISOString();

    if (!existing) {
      const missingFields: string[] = [];
      if (typeof input.title !== 'string' || input.title.trim().length === 0) {
        missingFields.push('title');
      }
      if (typeof input.description !== 'string' || input.description.trim().length === 0) {
        missingFields.push('description');
      }
      if (input.max_items === undefined) {
        missingFields.push('max_items');
      }
      if (typeof input.language !== 'string' || input.language.trim().length === 0) {
        missingFields.push('language');
      }
      if (!Array.isArray(input.tags)) {
        missingFields.push('tags');
      }
      if (missingFields.length > 0) {
        const specs = missingFields.map((field) => REQUIRED_CREATE_FIELD_SPECS[field]).join('; ');
        throw new DbError(
          'INVALID_INPUT',
          `Creating a new channel requires all 5 configuration fields with no server defaults. Missing: ${specs}.`,
          { channel: input.slug, missing_fields: missingFields },
        );
      }

      const title = input.title!.trim();
      const description = input.description!.trim();
      const tags = [...input.tags!];
      const site_url = input.site_url ?? null;
      const image_url = input.image_url ?? null;
      const ttl = input.ttl ?? null;
      const instructions =
        typeof input.instructions === 'string' ? input.instructions.trim() : null;
      const language = input.language!.trim();
      const max_items = input.max_items!;
      const version = await computeNextVersion(db, input.slug, nowDate, undefined, timeZone);

      const createdChannel: Channel = {
        slug: input.slug,
        title,
        description,
        tags,
        site_url,
        image_url,
        ttl,
        instructions,
        language,
        max_items,
        status: 'active',
        archived_at: null,
        version,
        last_published_at: null,
        created_at: now,
        updated_at: now,
      };

      const diff: RevisionDiff = {
        channel: {
          before: {},
          after: channelToMetaSnapshot(createdChannel),
        },
      };

      try {
        await db.batch([
          db
            .prepare(
              `INSERT INTO channels (
                slug, title, description, tags_json, site_url, image_url, ttl, instructions, language,
                max_items, status, archived_at, version,
                last_published_at, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              createdChannel.slug,
              createdChannel.title,
              createdChannel.description,
              JSON.stringify(createdChannel.tags),
              createdChannel.site_url,
              createdChannel.image_url,
              createdChannel.ttl,
              createdChannel.instructions,
              createdChannel.language,
              createdChannel.max_items,
              createdChannel.status,
              createdChannel.archived_at,
              createdChannel.version,
              createdChannel.last_published_at,
              createdChannel.created_at,
              createdChannel.updated_at,
            ),
          db
            .prepare(
              `INSERT INTO revisions (channel_slug, version, action, summary, diff_json, created_at)
               VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              createdChannel.slug,
              createdChannel.version,
              'create_channel',
              `Created channel "${createdChannel.title}"`,
              JSON.stringify(diff),
              now,
            ),
        ]);
      } catch (err) {
        if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
          throw new DbError('CONFLICT', `Channel "${input.slug}" was created concurrently.`, {
            channel: input.slug,
          });
        }
        throw err;
      }

      return { channel: createdChannel, created: true, version };
    }

    // Patch existing channel
    if (existing.status === 'archived') {
      throw new DbError(
        'CHANNEL_ARCHIVED',
        `Channel "${existing.slug}" is archived and cannot be updated. Restore status to "active" or "paused" first.`,
        { channel: existing.slug, status: existing.status },
      );
    }

    if (input.title !== undefined && input.title.trim().length === 0) {
      throw new DbError('INVALID_INPUT', 'title cannot be empty.', { channel: input.slug });
    }
    if (input.description !== undefined && input.description.trim().length === 0) {
      throw new DbError('INVALID_INPUT', 'description cannot be empty.', { channel: input.slug });
    }
    if (input.language !== undefined && input.language.trim().length === 0) {
      throw new DbError('INVALID_INPUT', 'language cannot be empty.', { channel: input.slug });
    }

    const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
    const nextDescription =
      input.description !== undefined ? input.description.trim() : existing.description;
    const nextTags = input.tags !== undefined ? [...input.tags] : [...existing.tags];
    const nextSiteUrl = input.site_url !== undefined ? input.site_url : existing.site_url;
    const nextImageUrl = input.image_url !== undefined ? input.image_url : existing.image_url;
    const nextTtl = input.ttl !== undefined ? input.ttl : existing.ttl;
    const nextInstructions =
      input.instructions === undefined
        ? existing.instructions
        : input.instructions === null
          ? null
          : input.instructions.trim();
    const nextLanguage = input.language !== undefined ? input.language.trim() : existing.language;
    const nextMaxItems = input.max_items !== undefined ? input.max_items : existing.max_items;

    const before: Partial<ChannelMetaSnapshot> = {};
    const after: Partial<ChannelMetaSnapshot> = {};
    const changedFields: string[] = [];

    if (nextTitle !== existing.title) {
      before.title = existing.title;
      after.title = nextTitle;
      changedFields.push('title');
    }
    if (nextDescription !== existing.description) {
      before.description = existing.description;
      after.description = nextDescription;
      changedFields.push('description');
    }
    if (JSON.stringify(nextTags) !== JSON.stringify(existing.tags)) {
      before.tags = [...existing.tags];
      after.tags = [...nextTags];
      changedFields.push('tags');
    }
    if (nextSiteUrl !== existing.site_url) {
      before.site_url = existing.site_url;
      after.site_url = nextSiteUrl;
      changedFields.push('site_url');
    }
    if (nextImageUrl !== existing.image_url) {
      before.image_url = existing.image_url;
      after.image_url = nextImageUrl;
      changedFields.push('image_url');
    }
    if (nextTtl !== existing.ttl) {
      before.ttl = existing.ttl;
      after.ttl = nextTtl;
      changedFields.push('ttl');
    }
    if (nextInstructions !== existing.instructions) {
      before.instructions = existing.instructions;
      after.instructions = nextInstructions;
      changedFields.push('instructions');
    }
    if (nextLanguage !== existing.language) {
      before.language = existing.language;
      after.language = nextLanguage;
      changedFields.push('language');
    }
    if (nextMaxItems !== existing.max_items) {
      before.max_items = existing.max_items;
      after.max_items = nextMaxItems;
      changedFields.push('max_items');
    }

    if (changedFields.length === 0) {
      return {
        channel: existing,
        created: false,
        version: existing.version,
      };
    }

    const prunedItemDiffs: RevisionItemDiff[] = [];
    const pruneStmts: D1PreparedStatement[] = [];
    if (nextMaxItems < existing.max_items) {
      const { results: excessRows } = await db
        .prepare(
          `SELECT * FROM items
           WHERE channel_slug = ?
           ORDER BY published_at DESC, id DESC
           LIMIT -1 OFFSET ?`,
        )
        .bind(existing.slug, nextMaxItems)
        .all<ItemRow>();

      for (const row of excessRows) {
        const snapshot = rowToItemSnapshot(row);
        prunedItemDiffs.push({
          guid: snapshot.guid,
          op: 'prune',
          before: snapshot,
          after: null,
        });
        pruneStmts.push(
          db
            .prepare(
              `DELETE FROM items
               WHERE channel_slug = ? AND guid = ?
                 AND EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
            )
            .bind(existing.slug, snapshot.guid, existing.slug, existing.version),
        );
      }
    }

    const newVersion = await computeNextVersion(
      db,
      existing.slug,
      nowDate,
      existing.version,
      timeZone,
    );
    const diff: RevisionDiff = {
      channel: { before, after },
      ...(prunedItemDiffs.length > 0 ? { items: prunedItemDiffs } : {}),
    };
    const diffJson = serializeRevisionDiff(diff, existing.slug, 'Channel update');
    const summary =
      prunedItemDiffs.length > 0
        ? `Updated channel fields: ${changedFields.join(', ')} (${prunedItemDiffs.length} items pruned)`
        : `Updated channel fields: ${changedFields.join(', ')}`;

    const channelUpdateIndex = pruneStmts.length + 1;
    await executeOptimisticBatch(
      db,
      [
        ...pruneStmts,
        db
          .prepare(
            `INSERT INTO revisions (channel_slug, version, action, summary, diff_json, created_at)
             SELECT ?, ?, 'update_channel', ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
          )
          .bind(
            existing.slug,
            newVersion,
            summary,
            diffJson,
            now,
            existing.slug,
            existing.version,
          ),
        db
          .prepare(
            `UPDATE channels
             SET title = ?, description = ?, tags_json = ?, site_url = ?, image_url = ?, ttl = ?, instructions = ?, language = ?,
                 max_items = ?, version = ?, updated_at = ?
             WHERE slug = ? AND version = ?`,
          )
          .bind(
            nextTitle,
            nextDescription,
            JSON.stringify(nextTags),
            nextSiteUrl,
            nextImageUrl,
            nextTtl,
            nextInstructions,
            nextLanguage,
            nextMaxItems,
            newVersion,
            now,
            existing.slug,
            existing.version,
          ),
        buildPruneRevisionsStmt(db, existing.slug),
      ],
      existing.slug,
      existing.version,
      channelUpdateIndex,
    );

    const updatedChannel: Channel = {
      ...existing,
      title: nextTitle,
      description: nextDescription,
      tags: nextTags,
      site_url: nextSiteUrl,
      image_url: nextImageUrl,
      ttl: nextTtl,
      instructions: nextInstructions,
      language: nextLanguage,
      max_items: nextMaxItems,
      version: newVersion,
      updated_at: now,
    };

    return {
      channel: updatedChannel,
      created: false,
      version: newVersion,
      ...(prunedItemDiffs.length > 0 ? { pruned: prunedItemDiffs.length } : {}),
    };
  });
}

export async function setChannelStatus(
  db: D1Database,
  slug: string,
  status: ChannelStatus,
  timeZone?: string,
): Promise<SetChannelStatusResult> {
  if (status !== 'active' && status !== 'paused' && status !== 'archived') {
    throw new DbError('INVALID_INPUT', `Invalid channel status "${String(status)}".`, {
      channel: slug,
      status,
    });
  }

  return withOptimisticRetry(async () => {
    const existing = await requireChannel(db, slug);
    if (existing.status === status) {
      return { channel: existing, version: existing.version };
    }

    const nowDate = new Date();
    const now = nowDate.toISOString();
    const newVersion = await computeNextVersion(
      db,
      existing.slug,
      nowDate,
      existing.version,
      timeZone,
    );
    const nextArchivedAt = status === 'archived' ? now : null;
    const nextPreviousStatus: 'active' | 'paused' | null =
      status === 'archived'
        ? existing.status === 'active' || existing.status === 'paused'
          ? existing.status
          : existing.previous_status ?? 'paused'
        : null;

    const diff: RevisionDiff = {
      channel: {
        before: {
          status: existing.status,
          previous_status: existing.previous_status ?? null,
          archived_at: existing.archived_at,
        },
        after: { status, previous_status: nextPreviousStatus, archived_at: nextArchivedAt },
      },
    };

    await executeOptimisticBatch(
      db,
      [
        db
          .prepare(
            `INSERT INTO revisions (channel_slug, version, action, summary, diff_json, created_at)
             SELECT ?, ?, 'set_status', ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
          )
          .bind(
            existing.slug,
            newVersion,
            `Changed status from ${existing.status} to ${status}`,
            JSON.stringify(diff),
            now,
            existing.slug,
            existing.version,
          ),
        db
          .prepare(
            `UPDATE channels
             SET status = ?, previous_status = ?, archived_at = ?, version = ?, updated_at = ?
             WHERE slug = ? AND version = ?`,
          )
          .bind(
            status,
            nextPreviousStatus,
            nextArchivedAt,
            newVersion,
            now,
            existing.slug,
            existing.version,
          ),
        buildPruneRevisionsStmt(db, existing.slug),
      ],
      existing.slug,
      existing.version,
      1,
    );

    const updatedChannel: Channel = {
      ...existing,
      status,
      previous_status: nextPreviousStatus,
      archived_at: nextArchivedAt,
      version: newVersion,
      updated_at: now,
    };

    return { channel: updatedChannel, version: newVersion };
  });
}

export async function unarchiveChannel(
  db: D1Database,
  slug: string,
  timeZone?: string,
): Promise<SetChannelStatusResult> {
  const existing = await requireChannel(db, slug);
  if (existing.status !== 'archived') {
    return { channel: existing, version: existing.version };
  }
  const target: ChannelStatus =
    existing.previous_status === 'active' || existing.previous_status === 'paused'
      ? existing.previous_status
      : 'paused';
  return setChannelStatus(db, slug, target, timeZone);
}

export async function renameChannel(
  db: D1Database,
  oldSlug: string,
  newSlug: string,
  timeZone?: string,
): Promise<RenameChannelResult> {
  const trimmedOld = oldSlug.trim();
  const trimmedNew = newSlug.trim();
  if (!SLUG_REGEX.test(trimmedNew)) {
    throw new DbError(
      'INVALID_SLUG',
      `Invalid target channel slug "${trimmedNew}". Must be 2-64 chars, lowercase alphanumeric and hyphens, no leading/trailing hyphen.`,
      { channel: trimmedOld, new_slug: trimmedNew },
    );
  }

  if (trimmedOld !== trimmedNew) {
    const existingTarget = await getChannel(db, trimmedNew);
    if (existingTarget) {
      throw new DbError(
        'CONFLICT',
        `Channel "${trimmedNew}" already exists.`,
        { channel: trimmedOld, new_slug: trimmedNew },
      );
    }
  }

  return withOptimisticRetry(async () => {
    const existing = await requireChannel(db, trimmedOld);
    if (existing.status === 'archived') {
      throw new DbError(
        'CHANNEL_ARCHIVED',
        `Channel "${existing.slug}" is archived and cannot be renamed. Restore status to "active" or "paused" first.`,
        { channel: existing.slug, status: existing.status },
      );
    }

    if (existing.slug === trimmedNew) {
      return {
        channel: existing,
        old_slug: existing.slug,
        new_slug: trimmedNew,
        renamed: false,
        version: existing.version,
      };
    }

    const nowDate = new Date();
    const now = nowDate.toISOString();
    const newVersion = await computeNextVersion(
      db,
      existing.slug,
      nowDate,
      existing.version,
      timeZone,
    );
    const diff: RevisionDiff = {
      renamed_from: existing.slug,
      renamed_to: trimmedNew,
    };
    const summary = `Renamed channel slug from "${existing.slug}" to "${trimmedNew}"`;

    const stmts = [
      db
        .prepare(
          `INSERT INTO channels (
            slug, title, description, tags_json, site_url, image_url, ttl, instructions, language,
            max_items, status, previous_status, archived_at, version,
            last_published_at, created_at, updated_at
          )
          SELECT ?, title, description, tags_json, site_url, image_url, ttl, instructions, language,
                 max_items, status, previous_status, archived_at, ?,
                 last_published_at, created_at, ?
          FROM channels
          WHERE slug = ? AND version = ?`,
        )
        .bind(trimmedNew, newVersion, now, existing.slug, existing.version),
      db
        .prepare(
          `UPDATE items SET channel_slug = ?
           WHERE channel_slug = ?
             AND EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
        )
        .bind(trimmedNew, existing.slug, existing.slug, existing.version),
      db
        .prepare(
          `UPDATE revisions SET channel_slug = ?
           WHERE channel_slug = ?
             AND EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
        )
        .bind(trimmedNew, existing.slug, existing.slug, existing.version),
      db
        .prepare(
          `UPDATE channel_leases SET channel_slug = ?
           WHERE channel_slug = ?
             AND EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
        )
        .bind(trimmedNew, existing.slug, existing.slug, existing.version),
      db
        .prepare(
          `INSERT INTO revisions (channel_slug, version, action, summary, diff_json, created_at)
           SELECT ?, ?, 'update_channel', ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)`,
        )
        .bind(
          trimmedNew,
          newVersion,
          summary,
          JSON.stringify(diff),
          now,
          existing.slug,
          existing.version,
        ),
      db
        .prepare('DELETE FROM channels WHERE slug = ? AND version = ?')
        .bind(existing.slug, existing.version),
      buildPruneRevisionsStmt(db, trimmedNew),
    ];

    try {
      await executeOptimisticBatch(db, stmts, existing.slug, existing.version, 5);
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed') && err.message.includes('channels.slug')) {
        throw new DbError(
          'CONFLICT',
          `Channel "${trimmedNew}" already exists.`,
          { channel: existing.slug, new_slug: trimmedNew },
        );
      }
      throw err;
    }

    const renamedChannel: Channel = {
      ...existing,
      slug: trimmedNew,
      version: newVersion,
      updated_at: now,
    };

    return {
      channel: renamedChannel,
      old_slug: existing.slug,
      new_slug: trimmedNew,
      renamed: true,
      version: newVersion,
    };
  });
}

export async function deleteArchivedChannel(db: D1Database, slug: string): Promise<void> {
  const existing = await requireChannel(db, slug);
  if (existing.status !== 'archived') {
    throw new DbError(
      'CHANNEL_NOT_ACTIVE',
      `Only archived channels can be permanently deleted (channel "${existing.slug}" is ${existing.status}). Archive it first.`,
      { channel: existing.slug, status: existing.status },
    );
  }

  const results = await db.batch([
    db
      .prepare(
        `DELETE FROM channel_leases
         WHERE channel_slug IN (SELECT slug FROM channels WHERE slug = ? AND status = 'archived')`,
      )
      .bind(existing.slug),
    db
      .prepare(
        `DELETE FROM revisions
         WHERE channel_slug IN (SELECT slug FROM channels WHERE slug = ? AND status = 'archived')`,
      )
      .bind(existing.slug),
    db
      .prepare(
        `DELETE FROM items
         WHERE channel_slug IN (SELECT slug FROM channels WHERE slug = ? AND status = 'archived')`,
      )
      .bind(existing.slug),
    db
      .prepare("DELETE FROM channels WHERE slug = ? AND status = 'archived'")
      .bind(existing.slug),
  ]);

  if ((results[3]?.meta.changes ?? 0) === 0) {
    throw new DbError(
      'CONFLICT',
      `Channel "${existing.slug}" status changed concurrently and was not deleted.`,
      { channel: existing.slug },
    );
  }
}

export async function purgeExpiredArchivedChannels(
  db: D1Database,
  now = new Date(),
  retentionDays = ARCHIVE_RETENTION_DAYS,
): Promise<string[]> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT slug FROM channels
       WHERE status = 'archived' AND archived_at IS NOT NULL AND archived_at <= ?
       ORDER BY archived_at ASC, slug ASC`,
    )
    .bind(cutoff)
    .all<{ slug: string }>();

  const slugs = results.map((row) => row.slug);
  if (slugs.length === 0) {
    return [];
  }

  const PURGE_BATCH_SIZE = 20;
  const purged: string[] = [];

  for (let offset = 0; offset < slugs.length; offset += PURGE_BATCH_SIZE) {
    const slugBatch = slugs.slice(offset, offset + PURGE_BATCH_SIZE);
    const stmts: D1PreparedStatement[] = [];
    for (const slug of slugBatch) {
      stmts.push(
        db
          .prepare(
            `DELETE FROM revisions
             WHERE channel_slug IN (
               SELECT slug FROM channels
               WHERE slug = ? AND status = 'archived' AND archived_at IS NOT NULL AND archived_at <= ?
             )`,
          )
          .bind(slug, cutoff),
        db
          .prepare(
            `DELETE FROM items
             WHERE channel_slug IN (
               SELECT slug FROM channels
               WHERE slug = ? AND status = 'archived' AND archived_at IS NOT NULL AND archived_at <= ?
             )`,
          )
          .bind(slug, cutoff),
        db
          .prepare(
            `DELETE FROM channels
             WHERE slug = ? AND status = 'archived' AND archived_at IS NOT NULL AND archived_at <= ?`,
          )
          .bind(slug, cutoff),
      );
    }

    const batchResults = await db.batch(stmts);
    for (let i = 0; i < slugBatch.length; i++) {
      const channelDeleteResult = batchResults[i * 3 + 2];
      if ((channelDeleteResult?.meta.changes ?? 0) > 0) {
        purged.push(slugBatch[i]!);
      }
    }
  }

  return purged;
}
