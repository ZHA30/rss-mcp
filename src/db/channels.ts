import {
  type Channel,
  type ChannelMetaSnapshot,
  type ChannelRow,
  type ChannelStatus,
  type ChannelSummary,
  type ItemRow,
  type RevisionDiff,
  type RevisionItemDiff,
  rowToChannel,
  rowToItemSnapshot,
} from './types.js';
import { computeNextVersionTag } from './version-tag.js';

export const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$|^[a-z0-9]{2}$/;
export const MAX_REVISIONS = 30;
export const ARCHIVE_RETENTION_DAYS = 7;
export const MAX_CHANNEL_INSTRUCTIONS_LENGTH = 4000;

export function computePurgeAfter(
  archivedAt: string | null,
  retentionDays = ARCHIVE_RETENTION_DAYS,
): string | null {
  if (!archivedAt) return null;
  const parsed = Date.parse(archivedAt);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed + retentionDays * 86_400_000).toISOString();
}

export type DbErrorCode =
  | 'INVALID_SLUG'
  | 'INVALID_INPUT'
  | 'CHANNEL_NOT_FOUND'
  | 'CHANNEL_NOT_ACTIVE'
  | 'CHANNEL_ARCHIVED'
  | 'ITEM_NOT_FOUND'
  | 'REVISION_NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_ROLLBACK';

export class DbError extends Error {
  readonly code: DbErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: DbErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DbError';
    this.code = code;
    this.details = details;
  }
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
  version: number;
  version_tag: string;
  pruned?: number;
}

export interface SetChannelStatusResult {
  channel: Channel;
  version: number;
  version_tag: string;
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
         AND version NOT IN (
           SELECT version FROM revisions
           WHERE channel_slug = ?
           ORDER BY version DESC
           LIMIT ?
         )`,
    )
    .bind(slug, slug, maxRevisions);
}

export function isOptimisticLockError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.message.includes('UNIQUE constraint failed') && err.message.includes('revisions');
}

export async function withOptimisticRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 2,
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof DbError && err.code === 'CONFLICT' && attempt < maxRetries) {
        attempt++;
        continue;
      }
      throw err;
    }
  }
}

export async function listChannels(
  db: D1Database,
  opts?: ListChannelsOptions,
): Promise<ChannelSummary[]> {
  const status = opts?.status;
  let sql = `
    SELECT c.*, COALESCE(ic.cnt, 0) AS item_count
    FROM channels c
    LEFT JOIN (
      SELECT channel_slug, COUNT(*) AS cnt
      FROM items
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
  const useInClause = slugs.length <= 90;
  const recentSql = useInClause
    ? `SELECT channel_slug, title
       FROM (
         SELECT
           channel_slug,
           title,
           ROW_NUMBER() OVER (
             PARTITION BY channel_slug
             ORDER BY published_at DESC, id DESC
           ) AS rn
         FROM items
         WHERE channel_slug IN (${slugs.map(() => '?').join(', ')})
       )
       WHERE rn <= 3
       ORDER BY channel_slug ASC, rn ASC`
    : `SELECT channel_slug, title
       FROM (
         SELECT
           channel_slug,
           title,
           ROW_NUMBER() OVER (
             PARTITION BY channel_slug
             ORDER BY published_at DESC, id DESC
           ) AS rn
         FROM items
       )
       WHERE rn <= 3
       ORDER BY channel_slug ASC, rn ASC`;

  const recentStmt = useInClause ? db.prepare(recentSql).bind(...slugs) : db.prepare(recentSql);
  const { results: recentRows } = await recentStmt.all<{ channel_slug: string; title: string }>();

  const titlesBySlug = new Map<string, string[]>();
  for (const row of recentRows) {
    let list = titlesBySlug.get(row.channel_slug);
    if (!list) {
      list = [];
      titlesBySlug.set(row.channel_slug, list);
    }
    list.push(row.title);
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
  title: 'title (non-empty string, 1-200 chars)',
  description: 'description (non-empty string, 1-1000 chars)',
  max_items: 'max_items (integer, 1-500)',
  language: 'language (non-empty BCP-47 tag, e.g. "zh-CN", "en-US")',
  tags: 'tags (array of strings, e.g. ["ai", "daily"] or [])',
};

function validateMaxItems(maxItems: number): void {
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 500) {
    throw new DbError('INVALID_INPUT', 'max_items must be an integer between 1 and 500.', {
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
    if (!Number.isInteger(input.ttl) || input.ttl < 1 || input.ttl > 10080) {
      throw new DbError('INVALID_INPUT', 'ttl must be an integer between 1 and 10080 minutes.', {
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
  if (typeof input.title === 'string' && input.title.trim().length > 200) {
    throw new DbError('INVALID_INPUT', 'title must be between 1 and 200 characters.', {
      channel: input.slug,
    });
  }
  if (typeof input.description === 'string' && input.description.trim().length > 1000) {
    throw new DbError('INVALID_INPUT', 'description must be between 1 and 1000 characters.', {
      channel: input.slug,
    });
  }
  if (input.instructions !== undefined && input.instructions !== null) {
    if (
      typeof input.instructions !== 'string' ||
      input.instructions.trim().length < 1 ||
      input.instructions.trim().length > 4000
    ) {
      throw new DbError(
        'INVALID_INPUT',
        'instructions must be between 1 and 4000 characters (or null to clear).',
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
      const versionTag = await computeNextVersionTag(db, input.slug, nowDate, undefined, timeZone);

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
        version: 1,
        version_tag: versionTag,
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
                max_items, status, archived_at, version, version_tag,
                last_published_at, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
              createdChannel.version_tag,
              createdChannel.last_published_at,
              createdChannel.created_at,
              createdChannel.updated_at,
            ),
          db
            .prepare(
              `INSERT INTO revisions (channel_slug, version, version_tag, action, summary, diff_json, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              createdChannel.slug,
              1,
              createdChannel.version_tag,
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

      return { channel: createdChannel, created: true, version: 1, version_tag: versionTag };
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
        version_tag: existing.version_tag,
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
            .prepare('DELETE FROM items WHERE channel_slug = ? AND guid = ?')
            .bind(existing.slug, snapshot.guid),
        );
      }
    }

    const newVersion = existing.version + 1;
    const newVersionTag = await computeNextVersionTag(
      db,
      existing.slug,
      nowDate,
      existing.version_tag,
      timeZone,
    );
    const diff: RevisionDiff = {
      channel: { before, after },
      ...(prunedItemDiffs.length > 0 ? { items: prunedItemDiffs } : {}),
    };
    const summary =
      prunedItemDiffs.length > 0
        ? `Updated channel fields: ${changedFields.join(', ')} (${prunedItemDiffs.length} items pruned)`
        : `Updated channel fields: ${changedFields.join(', ')}`;

    let results: D1Result[];
    try {
      results = await db.batch([
        db
          .prepare(
            `UPDATE channels
             SET title = ?, description = ?, tags_json = ?, site_url = ?, image_url = ?, ttl = ?, instructions = ?, language = ?,
                 max_items = ?, version = version + 1, version_tag = ?, updated_at = ?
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
            newVersionTag,
            now,
            existing.slug,
            existing.version,
          ),
        ...pruneStmts,
        db
          .prepare(
            `INSERT INTO revisions (channel_slug, version, version_tag, action, summary, diff_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            existing.slug,
            newVersion,
            newVersionTag,
            'update_channel',
            summary,
            JSON.stringify(diff),
            now,
          ),
        buildPruneRevisionsStmt(db, existing.slug),
      ]);
    } catch (err) {
      if (isOptimisticLockError(err)) {
        throw new DbError(
          'CONFLICT',
          `Channel "${existing.slug}" was modified concurrently. Please retry.`,
          { channel: existing.slug, expected_version: existing.version },
        );
      }
      throw err;
    }

    if ((results[0]?.meta.changes ?? 0) === 0) {
      throw new DbError(
        'CONFLICT',
        `Channel "${existing.slug}" was modified concurrently. Please retry.`,
        { channel: existing.slug, expected_version: existing.version },
      );
    }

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
      version_tag: newVersionTag,
      updated_at: now,
    };

    return {
      channel: updatedChannel,
      created: false,
      version: newVersion,
      version_tag: newVersionTag,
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
      return { channel: existing, version: existing.version, version_tag: existing.version_tag };
    }

    const newVersion = existing.version + 1;
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const newVersionTag = await computeNextVersionTag(
      db,
      existing.slug,
      nowDate,
      existing.version_tag,
      timeZone,
    );
    const diff: RevisionDiff = {
      channel: {
        before: { status: existing.status },
        after: { status },
      },
    };

    const nextArchivedAt = status === 'archived' ? now : null;
    const nextPreviousStatus: 'active' | 'paused' | null =
      status === 'archived'
        ? existing.status === 'active' || existing.status === 'paused'
          ? existing.status
          : existing.previous_status ?? 'paused'
        : null;

    let results: D1Result[];
    try {
      results = await db.batch([
        db
          .prepare(
            `UPDATE channels
             SET status = ?, previous_status = ?, archived_at = ?, version = version + 1, version_tag = ?, updated_at = ?
             WHERE slug = ? AND version = ?`,
          )
          .bind(
            status,
            nextPreviousStatus,
            nextArchivedAt,
            newVersionTag,
            now,
            existing.slug,
            existing.version,
          ),
        db
          .prepare(
            `INSERT INTO revisions (channel_slug, version, version_tag, action, summary, diff_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            existing.slug,
            newVersion,
            newVersionTag,
            'set_status',
            `Changed status from ${existing.status} to ${status}`,
            JSON.stringify(diff),
            now,
          ),
        buildPruneRevisionsStmt(db, existing.slug),
      ]);
    } catch (err) {
      if (isOptimisticLockError(err)) {
        throw new DbError(
          'CONFLICT',
          `Channel "${existing.slug}" was modified concurrently. Please retry.`,
          { channel: existing.slug, expected_version: existing.version },
        );
      }
      throw err;
    }

    if ((results[0]?.meta.changes ?? 0) === 0) {
      throw new DbError(
        'CONFLICT',
        `Channel "${existing.slug}" was modified concurrently. Please retry.`,
        { channel: existing.slug, expected_version: existing.version },
      );
    }

    const updatedChannel: Channel = {
      ...existing,
      status,
      previous_status: nextPreviousStatus,
      archived_at: nextArchivedAt,
      version: newVersion,
      version_tag: newVersionTag,
      updated_at: now,
    };

    return { channel: updatedChannel, version: newVersion, version_tag: newVersionTag };
  });
}

export async function unarchiveChannel(
  db: D1Database,
  slug: string,
  timeZone?: string,
): Promise<SetChannelStatusResult> {
  const existing = await requireChannel(db, slug);
  if (existing.status !== 'archived') {
    return { channel: existing, version: existing.version, version_tag: existing.version_tag };
  }
  const target: ChannelStatus =
    existing.previous_status === 'active' || existing.previous_status === 'paused'
      ? existing.previous_status
      : 'paused';
  return setChannelStatus(db, slug, target, timeZone);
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
    const chunk = slugs.slice(offset, offset + PURGE_BATCH_SIZE);
    const stmts: D1PreparedStatement[] = [];
    for (const slug of chunk) {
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
    for (let i = 0; i < chunk.length; i++) {
      const channelDeleteResult = batchResults[i * 3 + 2];
      if ((channelDeleteResult?.meta.changes ?? 0) > 0) {
        purged.push(chunk[i]!);
      }
    }
  }

  return purged;
}
