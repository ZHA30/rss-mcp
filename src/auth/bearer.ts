import { createMiddleware } from 'hono/factory';
import type { Env } from '../env';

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
 * Verify `Authorization: Bearer <token>` against an expected token.
 * Fails closed if expectedToken is missing/empty/whitespace or header is malformed.
 */
export async function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string | undefined,
): Promise<boolean> {
  const trimmedExpected = expectedToken?.trim();
  if (!authHeader || !trimmedExpected) {
    return false;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) {
    return false;
  }

  const token = match[1];
  if (!token) {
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
 */
export const bearerAuthMiddleware = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  const authHeader = c.req.header('Authorization');
  const authorized = await verifyBearerToken(authHeader, c.env.MCP_TOKEN);
  if (!authorized) {
    return c.json({ error: 'Unauthorized' }, 401, {
      'WWW-Authenticate': 'Bearer',
    });
  }
  await next();
});
