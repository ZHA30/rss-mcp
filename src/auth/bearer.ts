import { createMiddleware } from 'hono/factory';
import type { Env } from '../env';
import { ensureSchema } from '../db/schema';
import { resolveEffectiveMcpToken } from './security';
import { verifyOAuthAccessToken } from './oauth';

const encoder = new TextEncoder();

/**
 * Constant-time string comparison using SHA-256 digests + crypto.subtle.timingSafeEqual.
 * Hashing both inputs to fixed 32-byte digests avoids leaking input lengths.
 */
export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(hashA, hashB);
}

/**
 * Extract raw Bearer token from an Authorization header.
 */
export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

/**
 * Verify `Authorization: Bearer <token>` against an expected token.
 * Fails closed if expectedToken is missing/empty/whitespace or header is malformed.
 */
export async function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string | undefined,
): Promise<boolean> {
  const trimmedExpected = expectedToken?.trim();
  const token = extractBearerToken(authHeader);
  if (!token || !trimmedExpected) {
    return false;
  }

  return timingSafeEqualStrings(token, trimmedExpected);
}

/**
 * Verify feed and OPML access via either `?token=<FEED_TOKEN>` query parameter
 * or `Authorization: Bearer <FEED_TOKEN>` header using constant-time comparison.
 * Fails closed if expectedFeedToken is missing/empty/whitespace.
 */
export async function verifyFeedAccess(
  request: Request,
  queryToken: string | undefined,
  expectedFeedToken: string | undefined,
): Promise<boolean> {
  const trimmedExpected = expectedFeedToken?.trim();
  if (!trimmedExpected) {
    return false;
  }

  if (queryToken && queryToken.trim().length > 0) {
    if (await timingSafeEqualStrings(queryToken, trimmedExpected)) {
      return true;
    }
  }

  const authHeader = request.headers.get('Authorization') ?? undefined;
  if (authHeader) {
    return verifyBearerToken(authHeader, trimmedExpected);
  }

  return false;
}

/**
 * Hono middleware enforcing Bearer authentication on MCP endpoints.
 * Supports both OAuth 2.1 access tokens and (when enabled) static MCP_TOKEN.
 * Returns RFC 9728 WWW-Authenticate header on 401 so OAuth clients auto-discover metadata.
 */
export const bearerAuthMiddleware = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  const authHeader = c.req.header('Authorization');
  const rawToken = extractBearerToken(authHeader);
  const origin = new URL(c.req.url).origin;
  const wwwAuth = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;

  if (!rawToken) {
    return c.json({ error: 'Unauthorized' }, 401, {
      'WWW-Authenticate': wwwAuth,
    });
  }

  await ensureSchema(c.env.DB);

  // 1. OAuth 2.1 access token
  if (rawToken.startsWith('oa_at_')) {
    const ok = await verifyOAuthAccessToken(c.env.DB, rawToken);
    if (ok) {
      await next();
      return;
    }
  }

  // 2. D1-managed MCP Bearer token (when enabled)
  const { token: staticToken, enabled } = await resolveEffectiveMcpToken(c.env.DB);
  if (enabled && staticToken && (await timingSafeEqualStrings(rawToken, staticToken))) {
    await next();
    return;
  }

  return c.json({ error: 'Unauthorized' }, 401, {
    'WWW-Authenticate': wwwAuth,
  });
});
