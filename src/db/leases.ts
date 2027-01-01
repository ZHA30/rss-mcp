import { DbError, requireChannel } from './channels.js';

export const DEFAULT_LEASE_TTL_SECONDS = 300;
export const MIN_LEASE_TTL_SECONDS = 30;
export const MAX_LEASE_TTL_SECONDS = 3600;

export interface ChannelLease {
  channel_slug: string;
  holder: string;
  lease_token: string;
  acquired_at: string;
  expires_at: string;
}

export interface LeaseConflict {
  holder: string;
  acquired_at: string;
  expires_at: string;
}

export type AcquireLeaseResult =
  | { acquired: true; lease: ChannelLease }
  | { acquired: false; conflict: LeaseConflict };

export interface ReleaseLeaseResult {
  released: boolean;
  channel: string;
  reason: 'released' | 'not_found' | 'holder_mismatch';
}

interface LeaseRow {
  channel_slug: string;
  holder: string;
  lease_token: string;
  acquired_at: string;
  expires_at: string;
}

export async function acquireLease(
  db: D1Database,
  slug: string,
  holder: string,
  ttlSeconds = DEFAULT_LEASE_TTL_SECONDS,
  retriesLeft = 1,
): Promise<AcquireLeaseResult> {
  const trimmedHolder = holder.trim();
  if (trimmedHolder.length < 1 || trimmedHolder.length > 128) {
    throw new DbError('INVALID_INPUT', 'holder must be between 1 and 128 characters.', {
      channel: slug,
    });
  }
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < MIN_LEASE_TTL_SECONDS ||
    ttlSeconds > MAX_LEASE_TTL_SECONDS
  ) {
    throw new DbError(
      'INVALID_INPUT',
      `ttl_seconds must be an integer between ${MIN_LEASE_TTL_SECONDS} and ${MAX_LEASE_TTL_SECONDS}.`,
      { channel: slug, ttl_seconds: ttlSeconds },
    );
  }

  const channel = await requireChannel(db, slug);
  if (channel.status === 'archived') {
    throw new DbError(
      'CHANNEL_ARCHIVED',
      `Channel "${channel.slug}" is archived and cannot be leased.`,
      { channel: channel.slug, status: channel.status },
    );
  }

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();
  const leaseToken = crypto.randomUUID();

  const result = await db
    .prepare(
      `INSERT INTO channel_leases (channel_slug, holder, lease_token, acquired_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(channel_slug) DO UPDATE SET
         holder = excluded.holder,
         lease_token = excluded.lease_token,
         acquired_at = excluded.acquired_at,
         expires_at = excluded.expires_at
       WHERE channel_leases.expires_at <= excluded.acquired_at
          OR channel_leases.holder = excluded.holder`,
    )
    .bind(channel.slug, trimmedHolder, leaseToken, now, expiresAt)
    .run();

  if ((result.meta.changes ?? 0) > 0) {
    return {
      acquired: true,
      lease: {
        channel_slug: channel.slug,
        holder: trimmedHolder,
        lease_token: leaseToken,
        acquired_at: now,
        expires_at: expiresAt,
      },
    };
  }

  const existing = await db
    .prepare(
      'SELECT holder, acquired_at, expires_at FROM channel_leases WHERE channel_slug = ?',
    )
    .bind(channel.slug)
    .first<Pick<LeaseRow, 'holder' | 'acquired_at' | 'expires_at'>>();

  if (!existing) {
    if (retriesLeft > 0) {
      return acquireLease(db, slug, trimmedHolder, ttlSeconds, retriesLeft - 1);
    }
    throw new DbError(
      'CONFLICT',
      `Lease state for channel "${channel.slug}" changed concurrently. Please retry.`,
      { channel: channel.slug },
    );
  }

  return {
    acquired: false,
    conflict: {
      holder: existing.holder,
      acquired_at: existing.acquired_at,
      expires_at: existing.expires_at,
    },
  };
}

export async function releaseLease(
  db: D1Database,
  slug: string,
  opts: { lease_token?: string; holder?: string },
): Promise<ReleaseLeaseResult> {
  const channel = await requireChannel(db, slug);
  const leaseToken = opts.lease_token?.trim() || undefined;
  const holder = opts.holder?.trim() || undefined;

  if (!leaseToken && !holder) {
    throw new DbError('INVALID_INPUT', 'Provide either lease_token or holder to release a lease.', {
      channel: channel.slug,
    });
  }

  const result = leaseToken
    ? await db
        .prepare('DELETE FROM channel_leases WHERE channel_slug = ? AND lease_token = ?')
        .bind(channel.slug, leaseToken)
        .run()
    : await db
        .prepare('DELETE FROM channel_leases WHERE channel_slug = ? AND holder = ?')
        .bind(channel.slug, holder!)
        .run();

  if ((result.meta.changes ?? 0) > 0) {
    return {
      released: true,
      channel: channel.slug,
      reason: 'released',
    };
  }

  const existing = await db
    .prepare('SELECT expires_at FROM channel_leases WHERE channel_slug = ?')
    .bind(channel.slug)
    .first<{ expires_at: string }>();

  const now = new Date().toISOString();
  if (!existing || existing.expires_at <= now) {
    return {
      released: false,
      channel: channel.slug,
      reason: 'not_found',
    };
  }

  return {
    released: false,
    channel: channel.slug,
    reason: 'holder_mismatch',
  };
}

export async function cleanupExpiredLeases(db: D1Database): Promise<number> {
  const now = new Date().toISOString();
  const result = await db
    .prepare('DELETE FROM channel_leases WHERE expires_at <= ?')
    .bind(now)
    .run();
  return Number(result.meta.changes ?? 0);
}
