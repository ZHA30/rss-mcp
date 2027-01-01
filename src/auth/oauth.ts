import { Hono } from 'hono';
import type { Env } from '../env';
import { ensureSchema } from '../db/schema';
import {
  generatePrefixedToken,
  generateRandomHex,
  getAuthenticatedSession,
  isSameOriginRequest,
} from './security';
import { sha256Hex, timingSafeEqualStrings, toBase64Url } from './crypto';

const encoder = new TextEncoder();

const ALLOWED_SCOPES = ['mcp'] as const;
const MAX_STATE_LENGTH = 512;
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
const ORPHAN_CLIENT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const MAX_REDIRECT_URI_LENGTH = 2048;
const MAX_OAUTH_CLIENTS = 500;
const CODE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const CODE_VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

/** Returns normalized scope string, or null if it contains unsupported tokens. */
function normalizeScope(raw: string): string | null {
  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 'mcp';
  for (const t of tokens) {
    if (!(ALLOWED_SCOPES as readonly string[]).includes(t)) return null;
  }
  return [...new Set(tokens)].join(' ');
}

const AUTH_CODE_TTL_SECONDS = 300; // 5 minutes
const ACCESS_TOKEN_TTL_SECONDS = 3600; // 1 hour
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600; // 30 days

interface OAuthClientRow {
  client_id: string;
  client_name: string;
  redirect_uris_json: string;
  created_at: string;
}

export interface OAuthGrantView {
  id: string;
  client_id: string;
  client_name: string;
  redirect_host: string;
  scopes: string[];
  authorized_at: string;
  last_used_at: string;
  expires_at: string;
}

function isAllowedRedirectUri(raw: string): boolean {
  if (raw.length > MAX_REDIRECT_URI_LENGTH) return false;
  try {
    const u = new URL(raw);
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    if (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function computePkceS256(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(codeVerifier));
  return toBase64Url(new Uint8Array(digest));
}

function parseRedirectUris(json: string): string[] {
  try {
    const parsed = JSON.parse(json);
    if (Array.isArray(parsed)) {
      return parsed.filter((u): u is string => typeof u === 'string');
    }
  } catch {
    // ignore
  }
  return [];
}

export async function verifyOAuthAccessToken(
  db: D1Database,
  rawToken: string,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<boolean> {
  if (!rawToken || !rawToken.startsWith('oa_at_')) return false;
  const hash = await sha256Hex(rawToken);
  const now = new Date().toISOString();
  const row = await db
    .prepare(
      `SELECT id, access_expires_at, last_used_at FROM oauth_tokens
       WHERE access_token_hash = ? AND access_expires_at > ?
       LIMIT 1`,
    )
    .bind(hash, now)
    .first<{ id: string; access_expires_at: string; last_used_at: string | null }>();

  if (!row) return false;

  // Best-effort, throttled last_used_at update: never fail a valid request on write errors.
  const lastUsed = row.last_used_at ? Date.parse(row.last_used_at) : NaN;
  if (Number.isNaN(lastUsed) || Date.now() - lastUsed > LAST_USED_THROTTLE_MS) {
    const updatePromise = db
      .prepare('UPDATE oauth_tokens SET last_used_at = ? WHERE id = ?')
      .bind(now, row.id)
      .run()
      .catch((err) => {
        console.error('oauth last_used_at update failed', err);
      });
    if (waitUntil) {
      waitUntil(updatePromise);
    } else {
      await updatePromise;
    }
  }
  return true;
}

export async function listOAuthGrants(db: D1Database): Promise<OAuthGrantView[]> {
  const now = new Date().toISOString();
  const { results } = await db
    .prepare(
      `SELECT id, client_id, client_name, redirect_host, scope, authorized_at, last_used_at, refresh_expires_at
       FROM oauth_tokens
       WHERE refresh_expires_at > ?
       ORDER BY last_used_at DESC`,
    )
    .bind(now)
    .all<{
      id: string;
      client_id: string;
      client_name: string;
      redirect_host: string;
      scope: string;
      authorized_at: string;
      last_used_at: string;
      refresh_expires_at: string;
    }>();

  return results.map((r) => ({
    id: r.id,
    client_id: r.client_id,
    client_name: r.client_name,
    redirect_host: r.redirect_host,
    scopes: r.scope.split(/\s+/).filter(Boolean),
    authorized_at: r.authorized_at,
    last_used_at: r.last_used_at,
    expires_at: r.refresh_expires_at,
  }));
}

export async function revokeOAuthGrant(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM oauth_tokens WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

export async function revokeAllOAuthGrants(db: D1Database): Promise<number> {
  const res = await db.prepare('DELETE FROM oauth_tokens').run();
  return res.meta.changes ?? 0;
}

export async function purgeExpiredOAuthRecords(db: D1Database): Promise<void> {
  const now = new Date().toISOString();
  const orphanCutoff = new Date(Date.now() - ORPHAN_CLIENT_MAX_AGE_MS).toISOString();
  await db.batch([
    db.prepare('DELETE FROM oauth_codes WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM oauth_used_refresh_tokens WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM oauth_tokens WHERE refresh_expires_at <= ?').bind(now),
    db
      .prepare(
        `DELETE FROM oauth_clients
         WHERE created_at < ?
           AND client_id NOT IN (SELECT client_id FROM oauth_tokens)
           AND client_id NOT IN (SELECT client_id FROM oauth_codes)`,
      )
      .bind(orphanCutoff),
  ]);
}

export function registerOAuthRoutes(app: Hono<{ Bindings: Env }>): void {
  // RFC 9728 Protected Resource Metadata
  app.get('/.well-known/oauth-protected-resource', (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: ['mcp'],
      bearer_methods_supported: ['header'],
    });
  });

  // RFC 8414 Authorization Server Metadata
  app.get('/.well-known/oauth-authorization-server', (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['mcp'],
    });
  });

  // RFC 7591 Dynamic Client Registration
  app.post('/oauth/register', async (c) => {
    await ensureSchema(c.env.DB);
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'invalid_client_metadata', error_description: 'Invalid JSON body' }, 400);
    }

    const rawUris = body.redirect_uris;
    if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > 10) {
      return c.json(
        { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be a non-empty array' },
        400,
      );
    }
    const redirectUris = rawUris.filter((u): u is string => typeof u === 'string' && isAllowedRedirectUri(u));
    if (redirectUris.length !== rawUris.length) {
      return c.json(
        { error: 'invalid_redirect_uri', error_description: 'All redirect_uris must be valid HTTPS or localhost HTTP URLs without fragments' },
        400,
      );
    }

    const countRow = await c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM oauth_clients').first<{
      cnt: number;
    }>();
    if (Number(countRow?.cnt ?? 0) >= MAX_OAUTH_CLIENTS) {
      return c.json(
        {
          error: 'temporarily_unavailable',
          error_description: 'Maximum number of registered OAuth clients reached',
        },
        429,
      );
    }

    const rawName = typeof body.client_name === 'string' ? body.client_name.trim() : '';
    const clientName = rawName.slice(0, 120) || new URL(redirectUris[0]!).host;
    const clientId = `dcr_${generateRandomHex(8)}`;
    const now = new Date().toISOString();

    await c.env.DB.prepare(
      `INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, created_at)
       VALUES (?, ?, ?, ?)`,
    )
      .bind(clientId, clientName, JSON.stringify(redirectUris), now)
      .run();

    return c.json(
      {
        client_id: clientId,
        client_name: clientName,
        redirect_uris: redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        client_id_issued_at: Math.floor(Date.now() / 1000),
      },
      201,
    );
  });

  // Authorization Endpoint — validates client & PKCE, then redirects to Web UI consent page
  app.get('/oauth/authorize', async (c) => {
    await ensureSchema(c.env.DB);
    const clientId = c.req.query('client_id')?.trim() ?? '';
    const redirectUri = c.req.query('redirect_uri')?.trim() ?? '';
    const responseType = c.req.query('response_type')?.trim() ?? '';
    const rawScope = c.req.query('scope')?.trim() ?? '';
    const state = c.req.query('state') ?? '';
    const codeChallenge = c.req.query('code_challenge')?.trim() ?? '';
    const codeChallengeMethod = c.req.query('code_challenge_method')?.trim() ?? '';

    if (!clientId || !redirectUri) {
      return c.json({ error: 'invalid_request', error_description: 'Missing client_id or redirect_uri' }, 400);
    }

    const client = await c.env.DB.prepare(
      'SELECT client_id, client_name, redirect_uris_json, created_at FROM oauth_clients WHERE client_id = ?',
    )
      .bind(clientId)
      .first<OAuthClientRow>();

    if (!client) {
      return c.json({ error: 'invalid_client', error_description: 'Unknown client_id' }, 400);
    }

    const allowedUris = parseRedirectUris(client.redirect_uris_json);
    if (!allowedUris.includes(redirectUri)) {
      return c.json({ error: 'invalid_redirect_uri', error_description: 'redirect_uri not registered for client' }, 400);
    }

    if (state.length > MAX_STATE_LENGTH) {
      return c.json({ error: 'invalid_request', error_description: 'state too long' }, 400);
    }

    const scope = normalizeScope(rawScope);
    if (scope === null) {
      const target = new URL(redirectUri);
      target.searchParams.set('error', 'invalid_scope');
      if (state) target.searchParams.set('state', state);
      return c.redirect(target.toString(), 302);
    }

    if (responseType !== 'code') {
      const target = new URL(redirectUri);
      target.searchParams.set('error', 'unsupported_response_type');
      if (state) target.searchParams.set('state', state);
      return c.redirect(target.toString(), 302);
    }

    if (!CODE_CHALLENGE_RE.test(codeChallenge) || codeChallengeMethod !== 'S256') {
      const target = new URL(redirectUri);
      target.searchParams.set('error', 'invalid_request');
      target.searchParams.set('error_description', 'PKCE S256 code_challenge is required');
      if (state) target.searchParams.set('state', state);
      return c.redirect(target.toString(), 302);
    }

    const origin = new URL(c.req.url).origin;
    const uiParams = new URLSearchParams({
      client_id: client.client_id,
      client_name: client.client_name,
      redirect_uri: redirectUri,
      scope,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallengeMethod,
    });
    if (state) uiParams.set('state', state);

    return c.redirect(`${origin}/#/oauth/authorize?${uiParams.toString()}`, 302);
  });

  // Consent decision API called by the authenticated Web UI
  app.post('/api/oauth/authorize/decision', async (c) => {
    await ensureSchema(c.env.DB);
    if (!isSameOriginRequest(c.req.raw)) {
      return c.json({ error: 'Cross-origin request rejected', code: 'CSRF_REJECTED' }, 403);
    }
    const session = await getAuthenticatedSession(c.env.DB, c.req.header('Cookie'));
    if (!session) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const decision = body.decision;
    const clientId = typeof body.client_id === 'string' ? body.client_id.trim() : '';
    const redirectUri = typeof body.redirect_uri === 'string' ? body.redirect_uri.trim() : '';
    const rawScope = typeof body.scope === 'string' ? body.scope.trim() : '';
    const state = typeof body.state === 'string' ? body.state : '';
    const codeChallenge = typeof body.code_challenge === 'string' ? body.code_challenge.trim() : '';
    const codeChallengeMethod =
      typeof body.code_challenge_method === 'string' ? body.code_challenge_method.trim() : '';

    if (state.length > MAX_STATE_LENGTH) {
      return c.json({ error: 'state too long' }, 400);
    }
    const scope = normalizeScope(rawScope);
    if (scope === null) {
      return c.json({ error: 'Unsupported scope' }, 400);
    }

    const client = await c.env.DB.prepare(
      'SELECT client_id, client_name, redirect_uris_json, created_at FROM oauth_clients WHERE client_id = ?',
    )
      .bind(clientId)
      .first<OAuthClientRow>();

    if (!client) {
      return c.json({ error: 'Unknown OAuth client' }, 400);
    }

    const allowedUris = parseRedirectUris(client.redirect_uris_json);
    if (!allowedUris.includes(redirectUri)) {
      return c.json({ error: 'Invalid redirect_uri' }, 400);
    }

    const target = new URL(redirectUri);

    if (decision !== 'approve') {
      target.searchParams.set('error', 'access_denied');
      if (state) target.searchParams.set('state', state);
      return c.json({ redirect_to: target.toString() });
    }

    if (!CODE_CHALLENGE_RE.test(codeChallenge) || codeChallengeMethod !== 'S256') {
      return c.json({ error: 'PKCE S256 code_challenge is required' }, 400);
    }

    const code = generatePrefixedToken('oa_code', 24);
    const codeHash = await sha256Hex(code);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + AUTH_CODE_TTL_SECONDS * 1000).toISOString();

    await c.env.DB.prepare(
      `INSERT INTO oauth_codes (
        code_hash, client_id, redirect_uri, scope,
        code_challenge, code_challenge_method, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        codeHash,
        client.client_id,
        redirectUri,
        scope,
        codeChallenge,
        codeChallengeMethod,
        expiresAt,
        now.toISOString(),
      )
      .run();

    target.searchParams.set('code', code);
    if (state) target.searchParams.set('state', state);

    return c.json({ redirect_to: target.toString() });
  });

  // Token Endpoint (authorization_code + refresh_token rotation)
  app.post('/oauth/token', async (c) => {
    await ensureSchema(c.env.DB);
    const contentType = c.req.header('Content-Type') ?? '';
    let params: Record<string, string> = {};

    if (contentType.includes('application/json')) {
      try {
        const raw = (await c.req.json()) as Record<string, unknown>;
        for (const [k, v] of Object.entries(raw)) {
          if (typeof v === 'string') params[k] = v;
        }
      } catch {
        return c.json({ error: 'invalid_request' }, 400);
      }
    } else {
      const form = await c.req.parseBody();
      for (const [k, v] of Object.entries(form)) {
        if (typeof v === 'string') params[k] = v;
      }
    }

    const grantType = params.grant_type;
    const now = new Date();
    const nowIso = now.toISOString();

    if (grantType === 'authorization_code') {
      const code = params.code?.trim() ?? '';
      const redirectUri = params.redirect_uri?.trim() ?? '';
      const clientId = params.client_id?.trim() ?? '';
      const codeVerifier = params.code_verifier?.trim() ?? '';

      if (!code || !redirectUri || !clientId || !codeVerifier) {
        return c.json({ error: 'invalid_request', error_description: 'Missing required parameters' }, 400);
      }

      if (!CODE_VERIFIER_RE.test(codeVerifier)) {
        return c.json({ error: 'invalid_request', error_description: 'Invalid code_verifier' }, 400);
      }

      const codeHash = await sha256Hex(code);
      // Atomic one-time consumption: only one concurrent request can receive the row.
      const codeRow = await c.env.DB.prepare(
        `DELETE FROM oauth_codes WHERE code_hash = ?
         RETURNING code_hash, client_id, redirect_uri, scope, code_challenge, code_challenge_method, expires_at`,
      )
        .bind(codeHash)
        .first<{
          code_hash: string;
          client_id: string;
          redirect_uri: string;
          scope: string;
          code_challenge: string;
          code_challenge_method: string;
          expires_at: string;
        }>();

      if (!codeRow) {
        return c.json({ error: 'invalid_grant', error_description: 'Invalid authorization code' }, 400);
      }

      if (
        codeRow.expires_at <= nowIso ||
        codeRow.client_id !== clientId ||
        codeRow.redirect_uri !== redirectUri
      ) {
        return c.json({ error: 'invalid_grant', error_description: 'Authorization code expired or mismatched' }, 400);
      }

      const computedChallenge = await computePkceS256(codeVerifier);
      if (!(await timingSafeEqualStrings(computedChallenge, codeRow.code_challenge))) {
        return c.json({ error: 'invalid_grant', error_description: 'PKCE code_verifier mismatch' }, 400);
      }

      const client = await c.env.DB.prepare(
        'SELECT client_name FROM oauth_clients WHERE client_id = ? LIMIT 1',
      )
        .bind(clientId)
        .first<{ client_name: string }>();

      const accessToken = generatePrefixedToken('oa_at', 24);
      const refreshToken = generatePrefixedToken('oa_rt', 24);
      const [accessHash, refreshHash] = await Promise.all([
        sha256Hex(accessToken),
        sha256Hex(refreshToken),
      ]);

      const id = `grant_${generateRandomHex(8)}`;
      const redirectHost = new URL(redirectUri).host;
      const accessExpiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();
      const refreshExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();

      await c.env.DB.prepare(
        `INSERT INTO oauth_tokens (
          id, client_id, client_name, redirect_host, scope,
          access_token_hash, refresh_token_hash,
          access_expires_at, refresh_expires_at, authorized_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          clientId,
          client?.client_name ?? redirectHost,
          redirectHost,
          codeRow.scope,
          accessHash,
          refreshHash,
          accessExpiresAt,
          refreshExpiresAt,
          nowIso,
          nowIso,
        )
        .run();

      return c.json(
        {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: ACCESS_TOKEN_TTL_SECONDS,
          refresh_token: refreshToken,
          scope: codeRow.scope,
        },
        200,
        { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
      );
    }

    if (grantType === 'refresh_token') {
      const refreshToken = params.refresh_token?.trim() ?? '';
      const clientId = params.client_id?.trim();

      if (!refreshToken) {
        return c.json({ error: 'invalid_request', error_description: 'Missing refresh_token' }, 400);
      }

      const refreshHash = await sha256Hex(refreshToken);
      const tokenRow = await c.env.DB.prepare(
        `SELECT id, client_id, scope, refresh_expires_at FROM oauth_tokens
         WHERE refresh_token_hash = ? LIMIT 1`,
      )
        .bind(refreshHash)
        .first<{ id: string; client_id: string; scope: string; refresh_expires_at: string }>();

      if (!tokenRow) {
        // Detect replay of an already-rotated refresh token and revoke the entire grant family.
        const reusedRow = await c.env.DB.prepare(
          'SELECT grant_id FROM oauth_used_refresh_tokens WHERE token_hash = ? LIMIT 1',
        )
          .bind(refreshHash)
          .first<{ grant_id: string }>();
        if (reusedRow) {
          await c.env.DB.prepare('DELETE FROM oauth_tokens WHERE id = ?')
            .bind(reusedRow.grant_id)
            .run();
        }
        return c.json({ error: 'invalid_grant', error_description: 'Invalid or expired refresh_token' }, 400);
      }

      if (
        tokenRow.refresh_expires_at <= nowIso ||
        (clientId && tokenRow.client_id !== clientId)
      ) {
        return c.json({ error: 'invalid_grant', error_description: 'Invalid or expired refresh_token' }, 400);
      }

      const nextAccess = generatePrefixedToken('oa_at', 24);
      const nextRefresh = generatePrefixedToken('oa_rt', 24);
      const [nextAccessHash, nextRefreshHash] = await Promise.all([
        sha256Hex(nextAccess),
        sha256Hex(nextRefresh),
      ]);
      const accessExpiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();
      const refreshExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();

      // Compare-and-swap on the old refresh hash and record it for reuse detection.
      const batchResults = await c.env.DB.batch([
        c.env.DB.prepare(
          `UPDATE oauth_tokens
           SET access_token_hash = ?, refresh_token_hash = ?,
               access_expires_at = ?, refresh_expires_at = ?, last_used_at = ?
           WHERE id = ? AND refresh_token_hash = ?`,
        ).bind(
          nextAccessHash,
          nextRefreshHash,
          accessExpiresAt,
          refreshExpiresAt,
          nowIso,
          tokenRow.id,
          refreshHash,
        ),
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO oauth_used_refresh_tokens (token_hash, grant_id, expires_at)
           SELECT ?, id, refresh_expires_at
           FROM oauth_tokens
           WHERE id = ? AND refresh_token_hash = ?`,
        ).bind(refreshHash, tokenRow.id, nextRefreshHash),
      ]);
      if ((batchResults[0]?.meta.changes ?? 0) !== 1) {
        return c.json({ error: 'invalid_grant', error_description: 'Invalid or expired refresh_token' }, 400);
      }

      return c.json(
        {
          access_token: nextAccess,
          token_type: 'Bearer',
          expires_in: ACCESS_TOKEN_TTL_SECONDS,
          refresh_token: nextRefresh,
          scope: tokenRow.scope,
        },
        200,
        { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
      );
    }

    return c.json({ error: 'unsupported_grant_type' }, 400);
  });
}
