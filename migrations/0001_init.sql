-- 1. Channels table
CREATE TABLE IF NOT EXISTS channels (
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
  previous_status   TEXT
                    CHECK (previous_status IS NULL OR previous_status IN ('active', 'paused')),
  archived_at       TEXT,
  version           TEXT NOT NULL DEFAULT '',
  last_published_at TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_channels_status ON channels(status);

-- 2. Items table
CREATE TABLE IF NOT EXISTS items (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_slug      TEXT NOT NULL,
  guid              TEXT NOT NULL,
  guid_is_permalink INTEGER NOT NULL DEFAULT 0
                    CHECK (guid_is_permalink IN (0, 1)),
  title             TEXT NOT NULL,
  link              TEXT,
  author            TEXT,
  summary           TEXT,
  content_format    TEXT NOT NULL DEFAULT 'md'
                    CHECK (content_format IN ('md', 'html')),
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
);

CREATE INDEX IF NOT EXISTS idx_items_channel_pub
  ON items(channel_slug, published_at DESC, id DESC);

-- 3. Revisions table (Undo-Log for batch rollback & item recovery)
CREATE TABLE IF NOT EXISTS revisions (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_slug      TEXT NOT NULL,
  version           TEXT NOT NULL,
  action            TEXT NOT NULL
                    CHECK (action IN (
                      'create_channel', 'update_channel', 'set_status',
                      'publish_items', 'delete_item', 'rollback'
                    )),
  summary           TEXT NOT NULL,
  diff_json         TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  FOREIGN KEY (channel_slug) REFERENCES channels(slug) ON DELETE CASCADE,
  UNIQUE (channel_slug, version)
);

CREATE INDEX IF NOT EXISTS idx_revisions_channel_id
  ON revisions(channel_slug, id DESC);

-- 4. Settings table (key-value store for global config such as L1 instructions & auth keys)
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  version    TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- 5. OAuth 2.1 Dynamic Clients (RFC 7591)
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id          TEXT PRIMARY KEY,
  client_name        TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  created_at         TEXT NOT NULL
);

-- 6. OAuth 2.1 Authorization Codes (one-time, PKCE S256)
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash             TEXT PRIMARY KEY,
  client_id             TEXT NOT NULL,
  redirect_uri          TEXT NOT NULL,
  scope                 TEXT NOT NULL,
  code_challenge        TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL,
  expires_at            TEXT NOT NULL,
  created_at            TEXT NOT NULL,
  FOREIGN KEY (client_id) REFERENCES oauth_clients(client_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires ON oauth_codes(expires_at);

-- 7. OAuth 2.1 Active Grants / Tokens (SHA-256 hashed)
CREATE TABLE IF NOT EXISTS oauth_tokens (
  id                 TEXT PRIMARY KEY,
  client_id          TEXT NOT NULL,
  client_name        TEXT NOT NULL,
  redirect_host      TEXT NOT NULL,
  scope              TEXT NOT NULL,
  access_token_hash  TEXT NOT NULL UNIQUE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  access_expires_at  TEXT NOT NULL,
  refresh_expires_at TEXT NOT NULL,
  authorized_at      TEXT NOT NULL,
  last_used_at       TEXT NOT NULL,
  FOREIGN KEY (client_id) REFERENCES oauth_clients(client_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_oauth_tokens_refresh_exp ON oauth_tokens(refresh_expires_at);

-- 8. Channel Run Leases (cooperative multi-agent maintenance lock)
CREATE TABLE IF NOT EXISTS channel_leases (
  channel_slug TEXT PRIMARY KEY,
  holder       TEXT NOT NULL,
  lease_token  TEXT NOT NULL,
  acquired_at  TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  FOREIGN KEY (channel_slug) REFERENCES channels(slug) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_channel_leases_expires ON channel_leases(expires_at);

-- 9. OAuth 2.1 Rotated Refresh Token Hashes (for replay/reuse detection & grant revocation)
CREATE TABLE IF NOT EXISTS oauth_used_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id   TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (grant_id) REFERENCES oauth_tokens(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_oauth_used_rt_grant ON oauth_used_refresh_tokens(grant_id);
CREATE INDEX IF NOT EXISTS idx_oauth_used_rt_exp ON oauth_used_refresh_tokens(expires_at);
