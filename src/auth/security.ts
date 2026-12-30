import { timingSafeEqualStrings } from './bearer';

const encoder = new TextEncoder();

export const AUTH_ADMIN_KEY = 'auth_admin';
export const AUTH_SESSION_SECRET_KEY = 'auth_session_secret';
export const AUTH_FEED_TOKEN_KEY = 'auth_feed_token';
export const AUTH_MCP_TOKEN_KEY = 'auth_mcp_token';
export const AUTH_MCP_TOKEN_ENABLED_KEY = 'auth_mcp_token_enabled';

export const SESSION_COOKIE_NAME = 'rss_mcp_session';
const SESSION_TTL_SECONDS = 7 * 24 * 3600; // 7 days
const PBKDF2_ITERATIONS = 100_000;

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

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function generateRandomHex(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function generatePrefixedToken(prefix: string, byteLength = 18): string {
  return `${prefix}_${generateRandomHex(byteLength)}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export async function hashPassword(password: string, saltHex?: string): Promise<AdminRecord['password_hash'] extends string ? { hash: string; salt: string; iterations: number } : never> {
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
  const salt = hexToBytes(record.password_salt);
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
      iterations: record.iterations || PBKDF2_ITERATIONS,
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

async function upsertSetting(db: D1Database, key: string, value: string): Promise<string> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO settings (key, value, version, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         version = settings.version + 1,
         updated_at = excluded.updated_at`,
    )
    .bind(key, value, now)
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

  const sessionSecret = await getOrCreateSessionSecret(db);
  const feedToken = generatePrefixedToken('feed');
  const mcpToken = generatePrefixedToken('mcp');
  const now = new Date().toISOString();

  await db.batch([
    db
      .prepare('INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, 1, ?)')
      .bind(AUTH_ADMIN_KEY, JSON.stringify(admin), now),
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
  const [tokenRow, enabledRow] = await Promise.all([
    getSetting(db, AUTH_MCP_TOKEN_KEY),
    getSetting(db, AUTH_MCP_TOKEN_ENABLED_KEY),
  ]);

  if (enabledRow?.value !== 'true') {
    return { token: tokenRow?.value?.trim() || undefined, enabled: false };
  }
  const token = tokenRow?.value?.trim() || undefined;
  return { token, enabled: Boolean(token) };
}

export async function getSecurityState(db: D1Database): Promise<SecurityState> {
  const [admin, feedRow, mcpRow, enabledRow] = await Promise.all([
    getAdminRecord(db),
    getSetting(db, AUTH_FEED_TOKEN_KEY),
    getSetting(db, AUTH_MCP_TOKEN_KEY),
    getSetting(db, AUTH_MCP_TOKEN_ENABLED_KEY),
  ]);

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
): Promise<AdminRecord> {
  const admin = await getAdminRecord(db);
  if (!admin) throw new Error('NOT_INITIALIZED');

  const ok = await verifyPassword(currentPassword, admin);
  if (!ok) throw new Error('INVALID_CURRENT_PASSWORD');

  const trimmedUser = newUsername.trim();
  if (!trimmedUser || trimmedUser.length > 64) {
    throw new Error('INVALID_USERNAME');
  }

  let nextAdmin: AdminRecord = { ...admin, username: trimmedUser };
  if (newPassword !== undefined && newPassword.length > 0) {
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

  await upsertSetting(db, AUTH_ADMIN_KEY, JSON.stringify(nextAdmin));
  return nextAdmin;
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

export async function verifySessionToken(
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
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookieHeader(token: string, requestUrl: string): string {
  const isHttps = requestUrl.startsWith('https://');
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(requestUrl: string): string {
  const isHttps = requestUrl.startsWith('https://');
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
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
