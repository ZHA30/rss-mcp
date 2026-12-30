import { SELF, env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ensureSchema, resetSchemaCache } from '../src/db/schema';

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

    // Old refresh token rejected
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

    // 9. List & revoke grant in Admin API
    const secRes = await SELF.fetch(`${BASE}/api/admin/security`, {
      headers: { Cookie: cookie },
    });
    const { grants } = (await secRes.json()) as { grants: Array<{ id: string; client_name: string }> };
    expect(grants).toHaveLength(1);
    expect(grants[0]!.client_name).toBe('Google Gemini');

    const delRes = await SELF.fetch(`${BASE}/api/admin/oauth/grants/${grants[0]!.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(delRes.status).toBe(200);

    // Revoked access token rejected on /mcp
    const revokedMcp = await SELF.fetch(`${BASE}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rotated.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    expect(revokedMcp.status).toBe(401);
  });
});
