import initialSchema from '../../migrations/0001_init.sql';

// The initial migration is fixed DDL, with no semicolons inside literals.
const statements = initialSchema
  .replace(/^\s*--[^\n]*/gm, '')
  .split(';')
  .map((statement) => statement.trim())
  .filter(Boolean);

// Atomic single-batch rebuild for legacy databases that still have `channels.is_private`.
// Backs up items & revisions before dropping `channels` so ON DELETE CASCADE cannot lose rows
// even when D1 enforces PRAGMA foreign_keys = ON.
const REBUILD_CHANNELS_SQL = [
  'PRAGMA defer_foreign_keys = ON',
  'DROP TABLE IF EXISTS channels_migrated',
  'DROP TABLE IF EXISTS items_backup',
  'DROP TABLE IF EXISTS revisions_backup',
  `CREATE TABLE channels_migrated (
    slug              TEXT PRIMARY KEY,
    title             TEXT NOT NULL,
    description       TEXT NOT NULL,
    tags_json         TEXT NOT NULL DEFAULT '[]',
    site_url          TEXT,
    image_url         TEXT,
    ttl               INTEGER
                      CHECK (ttl IS NULL OR (ttl >= 1 AND ttl <= 10080)),
    instructions      TEXT,
    language          TEXT NOT NULL DEFAULT 'zh-CN',
    max_items         INTEGER NOT NULL DEFAULT 50
                      CHECK (max_items >= 1 AND max_items <= 500),
    status            TEXT NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'paused', 'archived')),
    archived_at       TEXT,
    version           INTEGER NOT NULL DEFAULT 1,
    version_tag       TEXT NOT NULL DEFAULT '',
    last_published_at TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
  )`,
  `INSERT INTO channels_migrated (
    slug, title, description, tags_json, site_url, image_url, ttl, instructions,
    language, max_items, status, archived_at, version, version_tag,
    last_published_at, created_at, updated_at
  )
  SELECT
    slug, title, description, tags_json, site_url, image_url, ttl, instructions,
    language, max_items, status,
    CASE WHEN status = 'archived' THEN updated_at ELSE NULL END,
    version, version_tag, last_published_at, created_at, updated_at
  FROM channels`,
  'CREATE TABLE items_backup AS SELECT * FROM items',
  'CREATE TABLE revisions_backup AS SELECT * FROM revisions',
  'DROP TABLE channels',
  'ALTER TABLE channels_migrated RENAME TO channels',
  'CREATE INDEX IF NOT EXISTS idx_channels_status ON channels(status)',
  `INSERT OR IGNORE INTO items (
    id, channel_slug, guid, guid_is_permalink, title, link, author, summary,
    content_format, content_md, content_html, categories_json, comments,
    enclosure_json, source_json, image, published_at, created_at, updated_at
  )
  SELECT
    id, channel_slug, guid, guid_is_permalink, title, link, author, summary,
    content_format, content_md, content_html, categories_json, comments,
    enclosure_json, source_json, image, published_at, created_at, updated_at
  FROM items_backup`,
  `INSERT OR IGNORE INTO revisions (
    id, channel_slug, version, version_tag, action, summary, diff_json, created_at
  )
  SELECT
    id, channel_slug, version, version_tag, action, summary, diff_json, created_at
  FROM revisions_backup`,
  'DROP TABLE items_backup',
  'DROP TABLE revisions_backup',
];

// Cache both in-flight and successful initialization for this D1 binding.
const schemaReady = new WeakMap<D1Database, Promise<void>>();

async function initAndMigrate(db: D1Database): Promise<void> {
  await db.batch(statements.map((sql) => db.prepare(sql)));

  const { results: columns } = await db
    .prepare('PRAGMA table_info(channels)')
    .all<{ name: string }>();

  const columnNames = new Set(columns.map((col) => col.name));
  const hasIsPrivate = columnNames.has('is_private');
  const hasArchivedAt = columnNames.has('archived_at');

  if (hasIsPrivate) {
    await db.batch(REBUILD_CHANNELS_SQL.map((sql) => db.prepare(sql)));
  } else if (!hasArchivedAt) {
    await db.batch([
      db.prepare('ALTER TABLE channels ADD COLUMN archived_at TEXT'),
      db.prepare(
        "UPDATE channels SET archived_at = updated_at WHERE status = 'archived' AND archived_at IS NULL",
      ),
    ]);
  }
}

export function resetSchemaCache(db: D1Database): void {
  schemaReady.delete(db);
}

export function ensureSchema(db: D1Database): Promise<void> {
  const ready = schemaReady.get(db);
  if (ready) return ready;

  const pending = initAndMigrate(db).catch((error: unknown) => {
    schemaReady.delete(db);
    throw error;
  });
  schemaReady.set(db, pending);
  return pending;
}
