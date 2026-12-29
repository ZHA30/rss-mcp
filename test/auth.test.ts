import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../src/env';
import {
  bearerAuthMiddleware,
  timingSafeEqualStrings,
  verifyBearerToken,
  verifyFeedAccess,
} from '../src/auth/bearer';

describe('timingSafeEqualStrings', () => {
  it('returns true for identical strings', async () => {
    expect(await timingSafeEqualStrings('secret-key-123', 'secret-key-123')).toBe(true);
    expect(await timingSafeEqualStrings('', '')).toBe(true);
    expect(await timingSafeEqualStrings('中文-token-🔑', '中文-token-🔑')).toBe(true);
  });

  it('returns false for different strings of same or different lengths', async () => {
    expect(await timingSafeEqualStrings('secret-key-123', 'secret-key-124')).toBe(false);
    expect(await timingSafeEqualStrings('short', 'a-much-longer-secret-string')).toBe(false);
    expect(await timingSafeEqualStrings('abc', '')).toBe(false);
  });
});

describe('verifyBearerToken', () => {
  const expectedToken = 'test-mcp-secret-token';

  it('accepts matching Bearer token (case-insensitive scheme)', async () => {
    expect(await verifyBearerToken(`Bearer ${expectedToken}`, expectedToken)).toBe(true);
    expect(await verifyBearerToken(`bearer ${expectedToken}`, expectedToken)).toBe(true);
  });

  it('rejects invalid tokens', async () => {
    expect(await verifyBearerToken('Bearer wrong-token', expectedToken)).toBe(false);
    expect(await verifyBearerToken(`Bearer ${expectedToken}-extra`, expectedToken)).toBe(false);
  });

  it('rejects missing or malformed Authorization headers', async () => {
    expect(await verifyBearerToken(undefined, expectedToken)).toBe(false);
    expect(await verifyBearerToken('', expectedToken)).toBe(false);
    expect(await verifyBearerToken(expectedToken, expectedToken)).toBe(false);
    expect(await verifyBearerToken(`Basic ${expectedToken}`, expectedToken)).toBe(false);
    expect(await verifyBearerToken('Bearer ', expectedToken)).toBe(false);
    expect(await verifyBearerToken(`Bearer ${expectedToken} extra`, expectedToken)).toBe(false);
  });

  it('fails closed when expectedToken is missing, empty, or whitespace', async () => {
    expect(await verifyBearerToken('Bearer anything', undefined)).toBe(false);
    expect(await verifyBearerToken('Bearer anything', '')).toBe(false);
    expect(await verifyBearerToken('Bearer anything', '   ')).toBe(false);
    expect(await verifyBearerToken('Bearer anything', '\n\r\t ')).toBe(false);
    expect(await verifyBearerToken('Bearer ', '')).toBe(false);
  });

  it('trims leading/trailing whitespace and newlines on expectedToken', async () => {
    expect(await verifyBearerToken(`Bearer ${expectedToken}`, `${expectedToken}\n`)).toBe(true);
    expect(await verifyBearerToken(`Bearer ${expectedToken}`, `  ${expectedToken}\r\n`)).toBe(true);
    expect(await verifyBearerToken('Bearer wrong-token', `${expectedToken}\n`)).toBe(false);
  });
});

describe('verifyFeedAccess', () => {
  const feedToken = 'shared-private-feed-token';

  it('accepts matching ?token= query parameter', async () => {
    const req = new Request(`https://example.com/feeds/priv.xml?token=${feedToken}`);
    expect(await verifyFeedAccess(req, feedToken, feedToken)).toBe(true);
  });

  it('accepts matching Authorization: Bearer header', async () => {
    const req = new Request('https://example.com/feeds/priv.xml', {
      headers: { Authorization: `Bearer ${feedToken}` },
    });
    expect(await verifyFeedAccess(req, undefined, feedToken)).toBe(true);
  });

  it('accepts valid Bearer header even if queryToken is wrong or empty', async () => {
    const req = new Request('https://example.com/feeds/priv.xml?token=wrong', {
      headers: { Authorization: `Bearer ${feedToken}` },
    });
    expect(await verifyFeedAccess(req, 'wrong', feedToken)).toBe(true);
    expect(await verifyFeedAccess(req, '', feedToken)).toBe(true);
  });

  it('rejects mismatched or missing credentials', async () => {
    const reqNoAuth = new Request('https://example.com/feeds/priv.xml');
    expect(await verifyFeedAccess(reqNoAuth, undefined, feedToken)).toBe(false);
    expect(await verifyFeedAccess(reqNoAuth, '', feedToken)).toBe(false);
    expect(await verifyFeedAccess(reqNoAuth, 'wrong-token', feedToken)).toBe(false);

    const reqBadHeader = new Request('https://example.com/feeds/priv.xml', {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(await verifyFeedAccess(reqBadHeader, undefined, feedToken)).toBe(false);
  });

  it('fails closed when expectedFeedToken is missing, empty, or whitespace', async () => {
    const reqWithAuth = new Request('https://example.com/feeds/priv.xml', {
      headers: { Authorization: 'Bearer anything' },
    });
    expect(await verifyFeedAccess(reqWithAuth, 'anything', undefined)).toBe(false);
    expect(await verifyFeedAccess(reqWithAuth, 'anything', '')).toBe(false);
    expect(await verifyFeedAccess(reqWithAuth, 'anything', '   ')).toBe(false);
    expect(await verifyFeedAccess(reqWithAuth, 'anything', '\n\t ')).toBe(false);
    expect(await verifyFeedAccess(new Request('https://example.com/feeds/priv.xml'), '', '')).toBe(
      false,
    );
  });

  it('trims leading/trailing whitespace and newlines on expectedFeedToken for both query and Bearer auth', async () => {
    const paddedSecret = `  ${feedToken}\n`;
    const reqQuery = new Request(`https://example.com/feeds/priv.xml?token=${feedToken}`);
    expect(await verifyFeedAccess(reqQuery, feedToken, paddedSecret)).toBe(true);

    const reqBearer = new Request('https://example.com/feeds/priv.xml', {
      headers: { Authorization: `Bearer ${feedToken}` },
    });
    expect(await verifyFeedAccess(reqBearer, undefined, paddedSecret)).toBe(true);

    expect(await verifyFeedAccess(reqQuery, 'wrong-token', paddedSecret)).toBe(false);
  });
});

describe('bearerAuthMiddleware', () => {
  const app = new Hono<{ Bindings: Env }>();
  app.use('/mcp/*', bearerAuthMiddleware);
  app.all('/mcp', bearerAuthMiddleware, (c) => c.json({ ok: true }));

  const mockEnv = {
    DB: {} as D1Database,
    MCP_TOKEN: 'mcp-secret-token',
    FEED_TOKEN: 'feed-secret-token',
  } satisfies Env;

  it('allows requests with valid MCP_TOKEN Bearer token (including trailing newline in secret)', async () => {
    const res = await app.request(
      '/mcp',
      { headers: { Authorization: 'Bearer mcp-secret-token' } },
      mockEnv,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const resTrimmed = await app.request(
      '/mcp',
      { headers: { Authorization: 'Bearer mcp-secret-token' } },
      { ...mockEnv, MCP_TOKEN: 'mcp-secret-token\n' },
    );
    expect(resTrimmed.status).toBe(200);
    expect(await resTrimmed.json()).toEqual({ ok: true });
  });

  it('rejects FEED_TOKEN on MCP endpoints', async () => {
    const res = await app.request(
      '/mcp',
      { headers: { Authorization: 'Bearer feed-secret-token' } },
      mockEnv,
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });

  it('returns 401 JSON { error: "Unauthorized" } on missing, invalid, or empty secret', async () => {
    const resMissing = await app.request('/mcp', {}, mockEnv);
    expect(resMissing.status).toBe(401);
    expect(await resMissing.json()).toEqual({ error: 'Unauthorized' });

    const resInvalid = await app.request(
      '/mcp',
      { headers: { Authorization: 'Bearer invalid-key' } },
      mockEnv,
    );
    expect(resInvalid.status).toBe(401);
    expect(await resInvalid.json()).toEqual({ error: 'Unauthorized' });

    const resEmptySecret = await app.request(
      '/mcp',
      { headers: { Authorization: 'Bearer mcp-secret-token' } },
      { DB: {} as D1Database, MCP_TOKEN: '' },
    );
    expect(resEmptySecret.status).toBe(401);
    expect(await resEmptySecret.json()).toEqual({ error: 'Unauthorized' });
  });
});
