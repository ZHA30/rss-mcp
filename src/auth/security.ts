import {
  bytesToHex,
  fromBase64Url,
  hexToBytes,
  timingSafeEqualStrings,
  toBase64Url,
} from './crypto';
import { computeNextSettingVersion } from '../db/version-tag';

const encoder = new TextEncoder();

const AUTH_ADMIN_KEY = 'auth_admin';
const AUTH_SESSION_SECRET_KEY = 'auth_session_secret';
export const AUTH_FEED_TOKEN_KEY = 'auth_feed_token';
export const AUTH_MCP_TOKEN_KEY = 'auth_mcp_token';
export const AUTH_MCP_TOKEN_ENABLED_KEY = 'auth_mcp_token_enabled';

const SESSION_COOKIE_NAME = 'rss_mcp_session';
const SESSION_TTL_SECONDS = 7 * 24 * 3600; // 7 days
const PBKDF2_ITERATIONS = 100_000;
const MIN_PBKDF2_ITERATIONS = 100_000;

export interface AdminRecord {
  username: string;
  password_hash: string;
  password_salt: string;
  iterations: number;
}

export interface SecurityState {
  username: string;
  feed_token: string;
  feed_token_updated_at: string | null;
  mcp_token: string;
  mcp_token_enabled: boolean;
  mcp_token_updated_at: string | null;
}

export function generateRandomHex(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function generatePrefixedToken(prefix: string, byteLength = 18): string {
  return `${prefix}_${generateRandomHex(byteLength)}`;
}

async function hashPassword(password: string, saltHex?: string): Promise<{ hash: string; salt: string; iterations: number }> {
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
    },
    baseKey,
    256,
  );
  return {
    hash: bytesToHex(new Uint8Array(bits)),
    salt: bytesToHex(salt),
    iterations: PBKDF2_ITERATIONS,
  };
}

export async function verifyPassword(password: string, record: AdminRecord): Promise<boolean> {
  const iterations = record.iterations || PBKDF2_ITERATIONS;
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS) return false;
  let salt: Uint8Array;
  try {
    salt = hexToBytes(record.password_salt);
  } catch {
    return false;
  }
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt as BufferSource,
      iterations,
    },
    baseKey,
    256,
  );
  const derivedHex = bytesToHex(new Uint8Array(bits));
  return timingSafeEqualStrings(derivedHex, record.password_hash);
}

async function getSetting(db: D1Database, key: string): Promise<{ value: string | null; updated_at: string } | null> {
  const row = await db
    .prepare('SELECT value, updated_at FROM settings WHERE key = ?')
    .bind(key)
    .first<{ value: string | null; updated_at: string }>();
  return row ?? null;
}

async function getSettings(
  db: D1Database,
  keys: readonly string[],
): Promise<Map<string, { value: string | null; updated_at: string }>> {
  const placeholders = keys.map(() => '?').join(', ');
  const { results } = await db
    .prepare(`SELECT key, value, updated_at FROM settings WHERE key IN (${placeholders})`)
    .bind(...keys)
    .all<{ key: string; value: string | null; updated_at: string }>();
  const map = new Map<string, { value: string | null; updated_at: string }>();
  for (const r of results ?? []) map.set(r.key, { value: r.value, updated_at: r.updated_at });
  return map;
}

async function upsertSetting(db: D1Database, key: string, value: string): Promise<string> {
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const existing = await db
    .prepare('SELECT version FROM settings WHERE key = ?')
    .bind(key)
    .first<{ version: string }>();
  const nextVersion = computeNextSettingVersion(existing?.version, nowDate);
  await db
    .prepare(
      `INSERT INTO settings (key, value, version, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         version = excluded.version,
         updated_at = excluded.updated_at`,
    )
    .bind(key, value, nextVersion, now)
    .run();
  return now;
}

export async function getAdminRecord(db: D1Database): Promise<AdminRecord | null> {
  const row = await getSetting(db, AUTH_ADMIN_KEY);
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value) as AdminRecord;
    if (parsed && typeof parsed.username === 'string' && typeof parsed.password_hash === 'string') {
      return parsed;
    }
  } catch {
    // ignore corrupt JSON
  }
  return null;
}

export async function getOrCreateSessionSecret(db: D1Database): Promise<string> {
  const existing = await getSetting(db, AUTH_SESSION_SECRET_KEY);
  if (existing?.value) return existing.value;
  const secret = generateRandomHex(32);
  await upsertSetting(db, AUTH_SESSION_SECRET_KEY, secret);
  return secret;
}

export async function initAdminAccount(
  db: D1Database,
  username: string,
  password: string,
): Promise<{ admin: AdminRecord; sessionSecret: string }> {
  const existing = await getAdminRecord(db);
  if (existing) {
    throw new Error('ALREADY_INITIALIZED');
  }

  const trimmedUser = username.trim();
  if (!trimmedUser || trimmedUser.length > 64) {
    throw new Error('INVALID_USERNAME');
  }
  if (!password || password.length < 8 || password.length > 256) {
    throw new Error('INVALID_PASSWORD');
  }

  const { hash, salt, iterations } = await hashPassword(password);
  const admin: AdminRecord = {
    username: trimmedUser,
    password_hash: hash,
    password_salt: salt,
    iterations,
  };

  const newSessionSecret = generateRandomHex(32);
  const feedToken = generatePrefixedToken('feed');
  const mcpToken = generatePrefixedToken('mcp');
  const now = new Date().toISOString();

  try {
    await db.batch([
    db
      .prepare('INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, 1, ?)')
      .bind(AUTH_ADMIN_KEY, JSON.stringify(admin), now),
    db
      .prepare(
        `INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .bind(AUTH_SESSION_SECRET_KEY, newSessionSecret, now),
    db
      .prepare(
        `INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .bind(AUTH_FEED_TOKEN_KEY, feedToken, now),
    db
      .prepare(
        `INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .bind(AUTH_MCP_TOKEN_KEY, mcpToken, now),
    db
      .prepare(
        `INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .bind(AUTH_MCP_TOKEN_ENABLED_KEY, 'false', now),
    ]);
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
      throw new Error('ALREADY_INITIALIZED');
    }
    throw err;
  }

  const sessionSecret = await getOrCreateSessionSecret(db);
  return { admin, sessionSecret };
}

export async function resolveEffectiveFeedToken(db: D1Database): Promise<string | undefined> {
  const row = await getSetting(db, AUTH_FEED_TOKEN_KEY);
  const dbToken = row?.value?.trim();
  return dbToken || undefined;
}

export async function resolveEffectiveMcpToken(
  db: D1Database,
): Promise<{ token: string | undefined; enabled: boolean }> {
  const rows = await getSettings(db, [AUTH_MCP_TOKEN_KEY, AUTH_MCP_TOKEN_ENABLED_KEY]);
  const tokenRow = rows.get(AUTH_MCP_TOKEN_KEY);
  const enabledRow = rows.get(AUTH_MCP_TOKEN_ENABLED_KEY);
  const token = tokenRow?.value?.trim() || undefined;

  if (enabledRow?.value !== 'true') {
    return { token, enabled: false };
  }
  return { token, enabled: Boolean(token) };
}

export async function getSecurityState(db: D1Database): Promise<SecurityState> {
  const [admin, rows] = await Promise.all([
    getAdminRecord(db),
    getSettings(db, [AUTH_FEED_TOKEN_KEY, AUTH_MCP_TOKEN_KEY, AUTH_MCP_TOKEN_ENABLED_KEY]),
  ]);
  const feedRow = rows.get(AUTH_FEED_TOKEN_KEY);
  const mcpRow = rows.get(AUTH_MCP_TOKEN_KEY);
  const enabledRow = rows.get(AUTH_MCP_TOKEN_ENABLED_KEY);

  let feedToken = feedRow?.value?.trim() || '';
  let feedUpdatedAt = feedRow?.updated_at ?? null;
  if (!feedToken) {
    feedToken = generatePrefixedToken('feed');
    feedUpdatedAt = await upsertSetting(db, AUTH_FEED_TOKEN_KEY, feedToken);
  }

  let mcpToken = mcpRow?.value?.trim() || '';
  let mcpUpdatedAt = mcpRow?.updated_at ?? null;
  if (!mcpToken) {
    mcpToken = generatePrefixedToken('mcp');
    mcpUpdatedAt = await upsertSetting(db, AUTH_MCP_TOKEN_KEY, mcpToken);
  }

  const mcpEnabled = enabledRow?.value === 'true';

  return {
    username: admin?.username ?? 'admin',
    feed_token: feedToken,
    feed_token_updated_at: feedUpdatedAt,
    mcp_token: mcpToken,
    mcp_token_enabled: mcpEnabled,
    mcp_token_updated_at: mcpUpdatedAt,
  };
}

export async function rotateManagedToken(
  db: D1Database,
  target: 'feed' | 'mcp',
): Promise<{ token: string; updated_at: string }> {
  const token = generatePrefixedToken(target === 'feed' ? 'feed' : 'mcp');
  const key = target === 'feed' ? AUTH_FEED_TOKEN_KEY : AUTH_MCP_TOKEN_KEY;
  const updated_at = await upsertSetting(db, key, token);
  return { token, updated_at };
}

export async function updateManagedFeedToken(
  db: D1Database,
  token: string,
): Promise<{ token: string; updated_at: string }> {
  const trimmed = token.trim();
  if (trimmed.length < 8 || trimmed.length > 256 || /\s/.test(trimmed)) {
    throw new Error('INVALID_TOKEN');
  }
  const updated_at = await upsertSetting(db, AUTH_FEED_TOKEN_KEY, trimmed);
  return { token: trimmed, updated_at };
}

export async function setManagedMcpTokenEnabled(
  db: D1Database,
  enabled: boolean,
): Promise<{ enabled: boolean; token: string }> {
  await upsertSetting(db, AUTH_MCP_TOKEN_ENABLED_KEY, enabled ? 'true' : 'false');
  const existing = await getSetting(db, AUTH_MCP_TOKEN_KEY);
  let token = existing?.value?.trim() || '';
  if (!token) {
    token = generatePrefixedToken('mcp');
    await upsertSetting(db, AUTH_MCP_TOKEN_KEY, token);
  }
  return { enabled, token };
}

export async function updateAdminCredentials(
  db: D1Database,
  currentPassword: string,
  newUsername: string,
  newPassword?: string,
): Promise<{ admin: AdminRecord; sessionSecret: string }> {
  const admin = await getAdminRecord(db);
  if (!admin) throw new Error('NOT_INITIALIZED');

  const ok = await verifyPassword(currentPassword, admin);
  if (!ok) throw new Error('INVALID_CURRENT_PASSWORD');

  const trimmedUser = newUsername.trim();
  if (!trimmedUser || trimmedUser.length > 64) {
    throw new Error('INVALID_USERNAME');
  }

  let nextAdmin: AdminRecord = { ...admin, username: trimmedUser };
  const passwordChanged = newPassword !== undefined && newPassword.length > 0;
  if (passwordChanged) {
    if (newPassword.length < 8 || newPassword.length > 256) {
      throw new Error('INVALID_PASSWORD');
    }
    const { hash, salt, iterations } = await hashPassword(newPassword);
    nextAdmin = {
      username: trimmedUser,
      password_hash: hash,
      password_salt: salt,
      iterations,
    };
  }

  const usernameChanged = trimmedUser !== admin.username;
  if (!passwordChanged && !usernameChanged) {
    return { admin: nextAdmin, sessionSecret: await getOrCreateSessionSecret(db) };
  }

  // Rotate the session secret atomically so every previously issued cookie is invalidated.
  const sessionSecret = generateRandomHex(32);
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const { results: existingVersions } = await db
    .prepare('SELECT key, version FROM settings WHERE key IN (?, ?)')
    .bind(AUTH_ADMIN_KEY, AUTH_SESSION_SECRET_KEY)
    .all<{ key: string; version: string }>();
  const versionMap = new Map(existingVersions.map((r) => [r.key, r.version]));
  const adminVersion = computeNextSettingVersion(versionMap.get(AUTH_ADMIN_KEY), nowDate);
  const secretVersion = computeNextSettingVersion(versionMap.get(AUTH_SESSION_SECRET_KEY), nowDate);
  const upsertSql = `INSERT INTO settings (key, value, version, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         version = excluded.version,
         updated_at = excluded.updated_at`;
  await db.batch([
    db.prepare(upsertSql).bind(AUTH_ADMIN_KEY, JSON.stringify(nextAdmin), adminVersion, now),
    db.prepare(upsertSql).bind(AUTH_SESSION_SECRET_KEY, sessionSecret, secretVersion, now),
  ]);
  return { admin: nextAdmin, sessionSecret };
}

// --- HMAC-SHA256 Signed Session Cookies ---

async function hmacSign(data: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return toBase64Url(new Uint8Array(sig));
}

export async function createSessionToken(
  username: string,
  secret: string,
  ttlSeconds = SESSION_TTL_SECONDS,
): Promise<string> {
  const payload = {
    sub: username,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encodedPayload = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = await hmacSign(encodedPayload, secret);
  return `${encodedPayload}.${sig}`;
}

async function verifySessionToken(
  token: string,
  secret: string,
): Promise<{ username: string } | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, sig] = parts;
  if (!encodedPayload || !sig) return null;

  const expectedSig = await hmacSign(encodedPayload, secret);
  const valid = await timingSafeEqualStrings(sig, expectedSig);
  if (!valid) return null;

  const rawBytes = fromBase64Url(encodedPayload);
  if (!rawBytes) return null;

  try {
    const parsed = JSON.parse(new TextDecoder().decode(rawBytes)) as {
      sub?: string;
      exp?: number;
    };
    if (!parsed.sub || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { username: parsed.sub };
  } catch {
    return null;
  }
}

export function extractCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function buildCookie(value: string, maxAge: number, requestUrl: string): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (requestUrl.startsWith('https://')) parts.push('Secure');
  return parts.join('; ');
}

export function buildSessionCookieHeader(token: string, requestUrl: string): string {
  return buildCookie(encodeURIComponent(token), SESSION_TTL_SECONDS, requestUrl);
}

export function buildClearSessionCookieHeader(requestUrl: string): string {
  return buildCookie('', 0, requestUrl);
}

export async function getAuthenticatedSession(
  db: D1Database,
  cookieHeader: string | undefined,
): Promise<{ username: string } | null> {
  const token = extractCookie(cookieHeader, SESSION_COOKIE_NAME);
  if (!token) return null;
  const secretRow = await getSetting(db, AUTH_SESSION_SECRET_KEY);
  if (!secretRow?.value) return null;
  return verifySessionToken(token, secretRow.value);
}

/**
 * Same-origin CSRF check for state-changing browser requests.
 * Allows requests without Origin/Sec-Fetch-Site (non-browser clients, curl, tests).
 */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('Origin');
  if (origin) {
    return origin === new URL(request.url).origin;
  }
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site === 'cross-site') return false;
  return true;
}
