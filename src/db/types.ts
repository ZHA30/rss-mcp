export type ChannelStatus = 'active' | 'paused' | 'archived';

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

export type ItemContentFormat = 'md' | 'html';

export interface ItemEnclosure {
  url: string;
  length?: number;
  type: string;
  duration?: number;
}

export interface ItemSource {
  title: string;
  url: string;
}

export function enclosuresEqual(a: ItemEnclosure | null, b: ItemEnclosure | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.url === b.url &&
    a.type === b.type &&
    a.length === b.length &&
    a.duration === b.duration
  );
}

export function sourcesEqual(a: ItemSource | null, b: ItemSource | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.title === b.title && a.url === b.url;
}

export type RevisionAction =
  | 'create_channel'
  | 'update_channel'
  | 'set_status'
  | 'publish_items'
  | 'delete_item'
  | 'rollback';

export interface ChannelRow {
  slug: string;
  title: string;
  description: string;
  tags_json: string;
  site_url: string | null;
  image_url: string | null;
  ttl: number | null;
  instructions: string | null;
  language: string;
  max_items: number;
  status: ChannelStatus;
  previous_status?: 'active' | 'paused' | null;
  archived_at: string | null;
  version: number;
  version_tag: string;
  last_published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Channel {
  slug: string;
  title: string;
  description: string;
  tags: string[];
  site_url: string | null;
  image_url: string | null;
  ttl: number | null;
  instructions: string | null;
  language: string;
  max_items: number;
  status: ChannelStatus;
  previous_status?: 'active' | 'paused' | null;
  archived_at: string | null;
  version: number;
  version_tag: string;
  last_published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChannelSummary extends Channel {
  item_count: number;
  recent_titles: string[];
}

export interface ItemRow {
  id: number;
  channel_slug: string;
  guid: string;
  guid_is_permalink: number; // 0 | 1
  title: string;
  link: string | null;
  author: string | null;
  summary: string | null;
  content_format: ItemContentFormat;
  content_md: string;
  content_html: string;
  categories_json: string;
  comments: string | null;
  enclosure_json: string | null;
  source_json: string | null;
  image: string | null;
  published_at: string;
  created_at: string;
  updated_at: string;
}

export interface ItemSnapshot {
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
  created_at: string;
  updated_at: string;
}

export interface ChannelMetaSnapshot {
  title: string;
  description: string;
  tags: string[];
  site_url: string | null;
  image_url: string | null;
  ttl: number | null;
  instructions: string | null;
  language: string;
  max_items: number;
  status: ChannelStatus;
  previous_status?: 'active' | 'paused' | null;
  archived_at?: string | null;
}

export interface RevisionItemDiff {
  guid: string;
  op: 'insert' | 'update' | 'delete' | 'prune';
  before: ItemSnapshot | null;
  after: ItemSnapshot | null;
}

export interface RevisionDiff {
  channel?: {
    before: Partial<ChannelMetaSnapshot>;
    after: Partial<ChannelMetaSnapshot>;
  };
  items?: RevisionItemDiff[];
  rolled_back_to?: number;
}

export interface RevisionRow {
  id: number;
  channel_slug: string;
  version: number;
  version_tag: string;
  action: RevisionAction;
  summary: string;
  diff_json: string;
  created_at: string;
}

export interface RevisionRecord {
  version: number;
  version_tag: string;
  action: RevisionAction;
  summary: string;
  diff: RevisionDiff;
  created_at: string;
}

export interface SettingRow {
  key: string;
  value: string | null;
  version: number;
  updated_at: string;
}

export interface GlobalInstructions {
  configured: boolean;
  instructions: string | null;
  version: number;
  updated_at: string | null;
}

export interface SetGlobalInstructionsResult extends GlobalInstructions {
  changed: boolean;
}

export function rowToChannel(row: ChannelRow): Channel {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags_json);
    if (Array.isArray(parsed)) {
      tags = parsed.filter((t): t is string => typeof t === 'string');
    }
  } catch {
    tags = [];
  }
  return {
    slug: row.slug,
    title: row.title,
    description: row.description,
    tags,
    site_url: row.site_url,
    image_url: row.image_url ?? null,
    ttl: row.ttl ?? null,
    instructions: row.instructions ?? null,
    language: row.language,
    max_items: row.max_items,
    status: row.status,
    previous_status:
      row.previous_status === 'active' || row.previous_status === 'paused'
        ? row.previous_status
        : null,
    archived_at: row.archived_at ?? null,
    version: row.version,
    version_tag: row.version_tag,
    last_published_at: row.last_published_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function parseCategoriesJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((c): c is string => typeof c === 'string');
    }
  } catch {
    // ignore invalid JSON
  }
  return [];
}

export function parseEnclosureJson(raw: string | null | undefined): ItemEnclosure | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.url === 'string' &&
      typeof parsed.type === 'string'
    ) {
      const enclosure: ItemEnclosure = {
        url: parsed.url,
        type: parsed.type,
      };
      if (typeof parsed.length === 'number' && Number.isInteger(parsed.length) && parsed.length >= 0) {
        enclosure.length = parsed.length;
      }
      if (
        typeof parsed.duration === 'number' &&
        Number.isInteger(parsed.duration) &&
        parsed.duration >= 1
      ) {
        enclosure.duration = parsed.duration;
      }
      return enclosure;
    }
  } catch {
    // ignore invalid JSON
  }
  return null;
}

export function parseSourceJson(raw: string | null | undefined): ItemSource | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.title === 'string' &&
      typeof parsed.url === 'string'
    ) {
      return {
        title: parsed.title,
        url: parsed.url,
      };
    }
  } catch {
    // ignore invalid JSON
  }
  return null;
}

export function normalizeItemSnapshot(
  raw: Omit<
    ItemSnapshot,
    'content_format' | 'content_md' | 'categories' | 'comments' | 'enclosure' | 'source' | 'image'
  > & {
    content_format?: ItemContentFormat;
    content_md?: string | null;
    categories?: string[];
    comments?: string | null;
    enclosure?: ItemEnclosure | null;
    source?: ItemSource | null;
    image?: string | null;
  },
): ItemSnapshot {
  const contentFormat: ItemContentFormat = raw.content_format === 'html' ? 'html' : 'md';
  return {
    guid: raw.guid,
    guid_is_permalink: raw.guid_is_permalink,
    title: raw.title,
    link: raw.link,
    author: raw.author,
    summary: raw.summary,
    content_format: contentFormat,
    content_md: contentFormat === 'html' ? null : (raw.content_md ?? ''),
    content_html: raw.content_html,
    categories: Array.isArray(raw.categories)
      ? raw.categories.filter((c): c is string => typeof c === 'string')
      : [],
    comments: raw.comments ?? null,
    enclosure: raw.enclosure ?? null,
    source: raw.source ?? null,
    image: raw.image ?? null,
    published_at: raw.published_at,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

export function rowToItemSnapshot(row: ItemRow): ItemSnapshot {
  const contentFormat: ItemContentFormat = row.content_format === 'html' ? 'html' : 'md';
  return {
    guid: row.guid,
    guid_is_permalink: row.guid_is_permalink === 1,
    title: row.title,
    link: row.link,
    author: row.author,
    summary: row.summary,
    content_format: contentFormat,
    content_md: contentFormat === 'html' ? null : row.content_md,
    content_html: row.content_html,
    categories: parseCategoriesJson(row.categories_json),
    comments: row.comments ?? null,
    enclosure: parseEnclosureJson(row.enclosure_json),
    source: parseSourceJson(row.source_json),
    image: row.image ?? null,
    published_at: row.published_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
