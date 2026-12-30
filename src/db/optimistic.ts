import { DbError } from './types.js';

const RETRY_BASE_DELAY_MS = 10;
const RETRY_MAX_DELAY_MS = 40;

export function isOptimisticLockError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.message.includes('UNIQUE constraint failed') && err.message.includes('revisions');
}

function conflictError(slug: string, expectedVersion: number): DbError {
  return new DbError('CONFLICT', `Channel "${slug}" was modified concurrently. Please retry.`, {
    channel: slug,
    expected_version: expectedVersion,
  });
}

/**
 * Runs a D1 batch guarded by optimistic locking.
 * - Preceding item write statements should include an
 *   `EXISTS (SELECT 1 FROM channels WHERE slug = ? AND version = ?)` guard so
 *   they are no-ops if a concurrent writer has already advanced `channels.version`.
 * - The statement at `channelUpdateIndex` must be an
 *   `UPDATE channels ... WHERE slug = ? AND version = ?`; zero changes (or a
 *   `revisions (channel_slug, version)` UNIQUE violation) means a concurrent
 *   writer won and throws `DbError('CONFLICT')`.
 */
export async function executeOptimisticBatch(
  db: D1Database,
  stmts: D1PreparedStatement[],
  slug: string,
  expectedVersion: number,
  channelUpdateIndex = 0,
): Promise<D1Result[]> {
  let results: D1Result[];
  try {
    results = await db.batch(stmts);
  } catch (err) {
    if (isOptimisticLockError(err)) {
      throw conflictError(slug, expectedVersion);
    }
    throw err;
  }
  if ((results[channelUpdateIndex]?.meta.changes ?? 0) === 0) {
    throw conflictError(slug, expectedVersion);
  }
  return results;
}

function backoffDelayMs(attempt: number): number {
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (attempt + 1));
  return RETRY_BASE_DELAY_MS + Math.floor(Math.random() * (ceiling - RETRY_BASE_DELAY_MS));
}

export async function withOptimisticRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof DbError && err.code === 'CONFLICT' && attempt < maxRetries) {
        const delay = backoffDelayMs(attempt);
        attempt++;
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      throw err;
    }
  }
}

/** Splits `values` into chunks of at most `size` (D1 binds limit is 100). */
export function chunk<T>(values: T[], size = 90): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    out.push(values.slice(i, i + size));
  }
  return out;
}
