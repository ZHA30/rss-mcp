import { SELF, env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/index';
import { ensureSchema, resetSchemaCache } from '../src/db/schema';
import { purgeExpiredOAuthRecords } from '../src/auth/oauth';

const BASE = 'https://rss-mcp.test';

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const bytes = new Uint8Array(digest);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function extractSessionCookie(res: Response): string {
  const raw = res.headers.get('Set-Cookie') ?? '';
  const match = /rss_mcp_session=[^;]+/.exec(raw);
  return match?.[0] ?? '';
}

beforeEach(async () => {
  resetSchemaCache(env.DB);
  await ensureSchema(env.DB);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM oauth_used_refresh_tokens'),
    env.DB.prepare('DELETE FROM oauth_codes'),
    env.DB.prepare('DELETE FROM oauth_tokens'),
    env.DB.prepare('DELETE FROM oauth_clients'),
    env.DB.prepare('DELETE FROM revisions'),
    env.DB.prepare('DELETE FROM items'),
    env.DB.prepare('DELETE FROM channels'),
    env.DB.prepare('DELETE FROM settings'),
  ]);
});

describe('Admin Auth, Security Keys & Channel Control Plane', () => {
  it('supports first-time setup, locks registration, login/logout, and account update', async () => {
    const status0 = await SELF.fetch(`${BASE}/api/admin/auth/status`);
    expect(status0.status).toBe(200);
    expect(await status0.json()).toEqual({ initialized: false, authenticated: false });

    // Setup admin
    const setupRes = await SELF.fetch(`${BASE}/api/admin/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'strong-password-123' }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractSessionCookie(setupRes);
    expect(cookie).toContain('rss_mcp_session=');

    // Second setup attempt must be permanently locked (403)
    const setup2 = await SELF.fetch(`${BASE}/api/admin/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'attacker', password: 'another-password-123' }),
    });
    expect(setup2.status).toBe(403);

    // Status with cookie
    const status1 = await SELF.fetch(`${BASE}/api/admin/auth/status`, {
      headers: { Cookie: cookie },
    });
    expect(await status1.json()).toEqual({
      initialized: true,
      authenticated: true,
      username: 'owner',
    });

    // Update username & password
    const updRes = await SELF.fetch(`${BASE}/api/admin/security/account`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        username: 'admin2',
        currentPassword: 'strong-password-123',
        newPassword: 'new-password-456',
      }),
    });
    expect(updRes.status).toBe(200);
    const rotatedCookie = extractSessionCookie(updRes);
    expect(rotatedCookie).toContain('rss_mcp_session=');
    expect(rotatedCookie).not.toBe(cookie);

    // Old session cookie is invalidated after password/username change; new cookie works
    const oldCookieRes = await SELF.fetch(`${BASE}/api/admin/security`, {
      headers: { Cookie: cookie },
    });
    expect(oldCookieRes.status).toBe(401);
    const newCookieRes = await SELF.fetch(`${BASE}/api/admin/security`, {
      headers: { Cookie: rotatedCookie },
    });
    expect(newCookieRes.status).toBe(200);

    // Old password rejected, new password accepted
    const badLogin = await SELF.fetch(`${BASE}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin2', password: 'strong-password-123' }),
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await SELF.fetch(`${BASE}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin2', password: 'new-password-456' }),
    });
    expect(goodLogin.status).toBe(200);
    expect(extractSessionCookie(goodLogin)).toContain('rss_mcp_session=');
  });

  it('manages feed token edits/rotation, MCP token toggle, and channel unarchive restoring previous_status', async () => {
    const setupRes = await SELF.fetch(`${BASE}/api/admin/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'password-12345' }),
    });
    const cookie = extractSessionCookie(setupRes);

    // Default after setup: mcp_token_enabled is false
    const secRes = await SELF.fetch(`${BASE}/api/admin/security`, {
      headers: { Cookie: cookie },
    });
    const secData = (await secRes.json()) as {
      security: { feed_token: string; mcp_token: string; mcp_token_enabled: boolean };
    };
    expect(secData.security.mcp_token_enabled).toBe(false);

    // Static MCP token rejected while disabled
    const mcpDenied = await SELF.fetch(`${BASE}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secData.security.mcp_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(mcpDenied.status).toBe(401);
    expect(mcpDenied.headers.get('WWW-Authenticate')).toContain(
      '/.well-known/oauth-protected-resource',
    );

    // Edit FEED_TOKEN to custom value
    const customFeedToken = 'my-custom-access-token-2026';
    const editFeed = await SELF.fetch(`${BASE}/api/admin/security/feed-token`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ token: customFeedToken }),
    });
    expect(editFeed.status).toBe(200);

    // OPML works with new custom token and rejects old token
    const opmlOk = await SELF.fetch(`${BASE}/opml.xml?token=${customFeedToken}`);
    expect(opmlOk.status).toBe(200);
    const opmlOld = await SELF.fetch(`${BASE}/opml.xml?token=test-feed-token`);
    expect(opmlOld.status).toBe(404);

    // Create channel -> pause -> archive -> unarchive restores 'paused'
    const createRes = await SELF.fetch(`${BASE}/api/admin/channels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        slug: 'tech-news',
        title: 'Tech News',
        description: 'Daily tech digest',
        max_items: 30,
        language: 'en-US',
        tags: ['tech'],
      }),
    });
    expect(createRes.status).toBe(201);

    await SELF.fetch(`${BASE}/api/admin/channels/tech-news/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ status: 'paused' }),
    });
    await SELF.fetch(`${BASE}/api/admin/channels/tech-news/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ status: 'archived' }),
    });

    const unarchiveRes = await SELF.fetch(`${BASE}/api/admin/channels/tech-news/unarchive`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(unarchiveRes.status).toBe(200);
    const unarchived = (await unarchiveRes.json()) as { channel: { status: string } };
    expect(unarchived.channel.status).toBe('paused');
  });
});

describe('OAuth 2.1 Full Flow (RFC 9728 / 8414 / 7591 / PKCE S256)', () => {
  it('completes discovery, DCR, consent, token exchange, refresh rotation, MCP auth, and revocation', async () => {
    // 1. Discovery
    const prm = await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource`);
    expect(prm.status).toBe(200);
    expect(await prm.json()).toMatchObject({
      resource: `${BASE}/mcp`,
      authorization_servers: [BASE],
    });

    const asm = await SELF.fetch(`${BASE}/.well-known/oauth-authorization-server`);
    expect(asm.status).toBe(200);
    expect(await asm.json()).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
    });

    // 2. Setup admin session
    const setupRes = await SELF.fetch(`${BASE}/api/admin/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'oauth-password-123' }),
    });
    const cookie = extractSessionCookie(setupRes);

    // 3. Dynamic Client Registration
    const redirectUri = 'https://gemini.google.com/oauth/callback';
    const regRes = await SELF.fetch(`${BASE}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Google Gemini',
        redirect_uris: [redirectUri],
      }),
    });
    expect(regRes.status).toBe(201);
    const client = (await regRes.json()) as { client_id: string };
    expect(client.client_id).toMatch(/^dcr_/);

    // 4. Authorize endpoint redirects to Web UI consent page
    const verifier = 'verifier-secret-string-for-pkce-s256-validation-1234567890';
    const challenge = await pkceChallenge(verifier);
    const authUrl = new URL(`${BASE}/oauth/authorize`);
    authUrl.searchParams.set('client_id', client.client_id);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'mcp');
    authUrl.searchParams.set('state', 'st_xyz');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');

    const authRedirect = await SELF.fetch(authUrl.toString(), { redirect: 'manual' });
    expect(authRedirect.status).toBe(302);
    expect(authRedirect.headers.get('Location')).toContain('/#/oauth/authorize?');

    // 5. Approve consent via authenticated Web UI API
    const decisionRes = await SELF.fetch(`${BASE}/api/oauth/authorize/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        decision: 'approve',
        client_id: client.client_id,
        redirect_uri: redirectUri,
        scope: 'mcp',
        state: 'st_xyz',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
    });
    expect(decisionRes.status).toBe(200);
    const { redirect_to } = (await decisionRes.json()) as { redirect_to: string };
    const callbackUrl = new URL(redirect_to);
    const code = callbackUrl.searchParams.get('code')!;
    expect(code).toMatch(/^oa_code_/);
    expect(callbackUrl.searchParams.get('state')).toBe('st_xyz');

    // 6. Exchange code + PKCE verifier for tokens
    const tokenRes = await SELF.fetch(`${BASE}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: verifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
    };
    expect(tokens.token_type).toBe('Bearer');
    expect(tokens.access_token).toMatch(/^oa_at_/);
    expect(tokens.refresh_token).toMatch(/^oa_rt_/);

    // Replaying one-time code fails
    const replayRes = await SELF.fetch(`${BASE}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: verifier,
      }),
    });
    expect(replayRes.status).toBe(400);

    // 7. Call /mcp with OAuth access_token (while static MCP_TOKEN is disabled!)
    const mcpRes = await SELF.fetch(`${BASE}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'gemini-test', version: '1.0' },
        },
      }),
    });
    expect(mcpRes.status).toBe(200);

    // 8. Refresh token rotation
    const refreshRes = await SELF.fetch(`${BASE}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }),
    });
    expect(refreshRes.status).toBe(200);
    const rotated = (await refreshRes.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(rotated.access_token).not.toBe(tokens.access_token);
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);

    // 8b. Replaying a rotated refresh token returns 400 AND revokes the entire grant family
    const oldRefresh = await SELF.fetch(`${BASE}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }),
    });
    expect(oldRefresh.status).toBe(400);

    // Grant was revoked by reuse detection, so rotated access token is immediately rejected
    const revokedByReplay = await SELF.fetch(`${BASE}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rotated.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    expect(revokedByReplay.status).toBe(401);

    // 9. Admin API reflects the grant list is now empty
    const secRes = await SELF.fetch(`${BASE}/api/admin/security`, {
      headers: { Cookie: cookie },
    });
    const { grants } = (await secRes.json()) as { grants: Array<{ id: string; client_name: string }> };
    expect(grants).toHaveLength(0);
  });

  it('enforces single-use auth codes and CAS refresh token rotation under concurrency', async () => {
    const setupRes = await SELF.fetch(`${BASE}/api/admin/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'oauth-password-123' }),
    });
    const cookie = extractSessionCookie(setupRes);

    const redirectUri = 'https://client.example.test/cb';
    const regRes = await SELF.fetch(`${BASE}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Race Client', redirect_uris: [redirectUri] }),
    });
    const { client_id } = (await regRes.json()) as { client_id: string };

    const verifier = 'concurrent-pkce-verifier-string-with-sufficient-length-43chars';
    const challenge = await pkceChallenge(verifier);
    const decisionRes = await SELF.fetch(`${BASE}/api/oauth/authorize/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        decision: 'approve',
        client_id,
        redirect_uri: redirectUri,
        scope: 'mcp',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
    });
    const { redirect_to } = (await decisionRes.json()) as { redirect_to: string };
    const code = new URL(redirect_to).searchParams.get('code')!;

    // Concurrent authorization_code exchange: exactly one succeeds
    const exchange = () =>
      SELF.fetch(`${BASE}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id,
          code_verifier: verifier,
        }),
      });
    const [ex1, ex2] = await Promise.all([exchange(), exchange()]);
    expect([ex1.status, ex2.status].sort()).toEqual([200, 400]);

    const okEx = ex1.status === 200 ? ex1 : ex2;
    const { refresh_token } = (await okEx.json()) as { refresh_token: string };

    // Concurrent refresh_token rotation: CAS ensures exactly one succeeds
    const rotate = () =>
      SELF.fetch(`${BASE}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token,
          client_id,
        }),
      });
    const [r1, r2] = await Promise.all([rotate(), rotate()]);
    expect([r1.status, r2.status].sort()).toEqual([200, 400]);
  });

  it('rejects cross-origin state-changing requests via CSRF check and purges orphan OAuth clients', async () => {
    const setupRes = await SELF.fetch(`${BASE}/api/admin/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'csrf-password-123' }),
    });
    const cookie = extractSessionCookie(setupRes);

    // Cross-origin Origin header rejected on admin POST
    const csrfOriginRes = await SELF.fetch(`${BASE}/api/admin/channels`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ slug: 'evil-ch', title: 'Evil' }),
    });
    expect(csrfOriginRes.status).toBe(403);

    // Sec-Fetch-Site: cross-site rejected on admin POST
    const csrfFetchSiteRes = await SELF.fetch(`${BASE}/api/admin/channels`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ slug: 'evil-ch-2', title: 'Evil 2' }),
    });
    expect(csrfFetchSiteRes.status).toBe(403);

    // Cross-origin rejected on /api/oauth/authorize/decision
    const csrfDecisionRes = await SELF.fetch(`${BASE}/api/oauth/authorize/decision`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ decision: 'approve', client_id: 'x', redirect_uri: 'https://x.test/cb' }),
    });
    expect(csrfDecisionRes.status).toBe(403);

    // Same-origin Origin header succeeds
    const sameOriginRes = await SELF.fetch(`${BASE}/api/admin/channels`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        Origin: BASE,
      },
      body: JSON.stringify({
        slug: 'good-ch',
        title: 'Good',
        description: 'Good channel',
        max_items: 20,
        language: 'en-US',
      }),
    });
    expect(sameOriginRes.status).toBe(201);

    // HEAD /feed/:file short-circuits with headers & empty body, and isolates ETags by format
    const secRes = await SELF.fetch(`${BASE}/api/admin/security`, {
      headers: { Cookie: cookie },
    });
    const { security } = (await secRes.json()) as { security: { feed_token: string } };

    const headXml = await SELF.fetch(`${BASE}/feed/good-ch.xml?token=${security.feed_token}`, {
      method: 'HEAD',
    });
    expect(headXml.status).toBe(200);
    expect(await headXml.text()).toBe('');
    const xmlEtag = headXml.headers.get('ETag')!;
    expect(xmlEtag).toMatch(/^"rss-good-ch-xml-\d{4}\.\d{2}\.\d{2}\.1"$/);

    const headXml304 = await SELF.fetch(`${BASE}/feed/good-ch.xml?token=${security.feed_token}`, {
      method: 'HEAD',
      headers: { 'If-None-Match': xmlEtag },
    });
    expect(headXml304.status).toBe(304);

    // Cross-format ETag isolation: XML ETag must NOT 304 the JSON feed
    const jsonWithXmlEtag = await SELF.fetch(
      `${BASE}/feed/good-ch.json?token=${security.feed_token}`,
      { headers: { 'If-None-Match': xmlEtag } },
    );
    expect(jsonWithXmlEtag.status).toBe(200);
    expect(jsonWithXmlEtag.headers.get('ETag')).toMatch(/^"rss-good-ch-json-\d{4}\.\d{2}\.\d{2}\.1"$/);

    // Orphan OAuth client cleanup: >30d without tokens/codes deleted; recent or active kept
    const oldIso = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
    const recentIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, created_at) VALUES (?, ?, ?, ?)',
      ).bind('dcr_orphan_old', 'Old Orphan', '["https://a.test/cb"]', oldIso),
      env.DB.prepare(
        'INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, created_at) VALUES (?, ?, ?, ?)',
      ).bind('dcr_recent', 'Recent Orphan', '["https://b.test/cb"]', recentIso),
      env.DB.prepare(
        'INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, created_at) VALUES (?, ?, ?, ?)',
      ).bind('dcr_active_old', 'Old Active', '["https://c.test/cb"]', oldIso),
      env.DB.prepare(
        `INSERT INTO oauth_tokens (
          id, client_id, client_name, redirect_host, scope,
          access_token_hash, refresh_token_hash,
          access_expires_at, refresh_expires_at, authorized_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        'grant_keep',
        'dcr_active_old',
        'Old Active',
        'c.test',
        'mcp',
        'hash_at',
        'hash_rt',
        futureIso,
        futureIso,
        oldIso,
        oldIso,
      ),
    ]);

    await purgeExpiredOAuthRecords(env.DB);
    const { results } = await env.DB.prepare(
      'SELECT client_id FROM oauth_clients ORDER BY client_id',
    ).all<{ client_id: string }>();
    expect(results.map((r) => r.client_id)).toEqual(['dcr_active_old', 'dcr_recent']);
  });

  it('requires explicit code_challenge_method="S256" in /api/oauth/authorize/decision', async () => {
    const setupRes = await SELF.fetch(`${BASE}/api/admin/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'password123' }),
    });
    const cookie = extractSessionCookie(setupRes);

    const regRes = await SELF.fetch(`${BASE}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'PKCE Test Client',
        redirect_uris: ['https://client.example/callback'],
      }),
    });
    expect(regRes.status).toBe(201);
    const { client_id } = (await regRes.json()) as { client_id: string };
    const challenge = await pkceChallenge('a'.repeat(43));

    // Omitting code_challenge_method must be rejected (no silent default to S256)
    const missingMethodRes = await SELF.fetch(`${BASE}/api/oauth/authorize/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
      body: JSON.stringify({
        decision: 'approve',
        client_id,
        redirect_uri: 'https://client.example/callback',
        scope: 'mcp',
        code_challenge: challenge,
      }),
    });
    expect(missingMethodRes.status).toBe(400);

    // Explicit S256 succeeds
    const explicitS256Res = await SELF.fetch(`${BASE}/api/oauth/authorize/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
      body: JSON.stringify({
        decision: 'approve',
        client_id,
        redirect_uri: 'https://client.example/callback',
        scope: 'mcp',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
    });
    expect(explicitS256Res.status).toBe(200);
  });

  it('sanitizes unexpected runtime errors to 500 INTERNAL_ERROR in admin auth/security routes', async () => {
    const setupRes = await SELF.fetch(`${BASE}/api/admin/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'password123' }),
    });
    const cookie = extractSessionCookie(setupRes);

    // Known business errors still return 400/401/403
    const badTokenRes = await SELF.fetch(`${BASE}/api/admin/security/feed-token`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
      body: JSON.stringify({ token: 'short' }),
    });
    expect(badTokenRes.status).toBe(400);
    expect(await badTokenRes.json()).toEqual({ error: 'INVALID_TOKEN', code: 'INVALID_TOKEN' });

    // Unexpected DB error during write is logged and sanitized to 500 INTERNAL_ERROR
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failingDb = {
        prepare(sql: string) {
          if (sql.includes('INSERT INTO settings') || sql.includes('UPDATE settings')) {
            return {
              bind() {
                return {
                  run: () => Promise.reject(new Error('D1_ERROR: sensitive internal detail')),
                };
              },
            };
          }
          return env.DB.prepare(sql);
        },
        batch: env.DB.batch.bind(env.DB),
        exec: env.DB.exec.bind(env.DB),
        dump: env.DB.dump.bind(env.DB),
      } as unknown as D1Database;

      const feedTokenErrRes = await app.fetch(
        new Request(`${BASE}/api/admin/security/feed-token`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
          body: JSON.stringify({ token: 'valid-feed-token-123456' }),
        }),
        { ...env, DB: failingDb },
      );
      expect(feedTokenErrRes.status).toBe(500);
      expect(await feedTokenErrRes.json()).toEqual({
        error: 'Internal server error',
        code: 'INTERNAL_ERROR',
      });

      const accountErrRes = await app.fetch(
        new Request(`${BASE}/api/admin/security/account`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
          body: JSON.stringify({
            username: 'admin2',
            currentPassword: 'password123',
          }),
        }),
        { ...env, DB: failingDb },
      );
      expect(accountErrRes.status).toBe(500);
      expect(await accountErrRes.json()).toEqual({
        error: 'Internal server error',
        code: 'INTERNAL_ERROR',
      });

      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('renames a channel slug via admin API and exposes renamed_from/renamed_to in revision summary', async () => {
    const setupRes = await SELF.fetch(`${BASE}/api/admin/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'strong-password-123' }),
    });
    const cookie = extractSessionCookie(setupRes);

    const createRes = await SELF.fetch(`${BASE}/api/admin/channels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
      body: JSON.stringify({
        slug: 'orig-feed',
        title: 'Original Feed',
        description: 'Before rename',
        max_items: 20,
        language: 'zh-CN',
        tags: ['test'],
      }),
    });
    expect(createRes.status).toBe(201);

    const renameRes = await SELF.fetch(`${BASE}/api/admin/channels/orig-feed/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
      body: JSON.stringify({ new_slug: 'renamed-feed' }),
    });
    expect(renameRes.status).toBe(200);
    const renameBody = (await renameRes.json()) as {
      old_slug: string;
      new_slug: string;
      renamed: boolean;
      channel: { slug: string };
    };
    expect(renameBody.renamed).toBe(true);
    expect(renameBody.old_slug).toBe('orig-feed');
    expect(renameBody.new_slug).toBe('renamed-feed');
    expect(renameBody.channel.slug).toBe('renamed-feed');

    const oldDetail = await SELF.fetch(`${BASE}/api/admin/channels/orig-feed`, {
      headers: { Cookie: cookie },
    });
    expect(oldDetail.status).toBe(404);

    const newDetail = await SELF.fetch(`${BASE}/api/admin/channels/renamed-feed`, {
      headers: { Cookie: cookie },
    });
    expect(newDetail.status).toBe(200);
    const detailBody = (await newDetail.json()) as {
      revisions: Array<{ renamed_from?: string; renamed_to?: string }>;
    };
    expect(detailBody.revisions[0]?.renamed_from).toBe('orig-feed');
    expect(detailBody.revisions[0]?.renamed_to).toBe('renamed-feed');

    // Manual hard delete rejects active channels
    const delActive = await SELF.fetch(`${BASE}/api/admin/channels/renamed-feed`, {
      method: 'DELETE',
      headers: { Cookie: cookie, Origin: BASE },
    });
    expect(delActive.status).toBe(400);

    // Archive first, then manual hard delete succeeds and cascades
    const archRes = await SELF.fetch(`${BASE}/api/admin/channels/renamed-feed/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: BASE },
      body: JSON.stringify({ status: 'archived' }),
    });
    expect(archRes.status).toBe(200);

    const delArchived = await SELF.fetch(`${BASE}/api/admin/channels/renamed-feed`, {
      method: 'DELETE',
      headers: { Cookie: cookie, Origin: BASE },
    });
    expect(delArchived.status).toBe(200);

    const afterDel = await SELF.fetch(`${BASE}/api/admin/channels/renamed-feed`, {
      headers: { Cookie: cookie },
    });
    expect(afterDel.status).toBe(404);

    // Deleting a non-existent channel returns 404
    const delMissing = await SELF.fetch(`${BASE}/api/admin/channels/renamed-feed`, {
      method: 'DELETE',
      headers: { Cookie: cookie, Origin: BASE },
    });
    expect(delMissing.status).toBe(404);
  });
});
