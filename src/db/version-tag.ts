const DEFAULT_TIMEZONE = 'UTC';

/**
 * Format a Date as `YYYY.MM.DD` in the given IANA timezone.
 * Falls back to `UTC` if timeZone is missing, empty, or invalid.
 */
export function formatDatePrefix(date: Date, timeZone?: string): string {
  const candidate = timeZone?.trim();
  const resolvedTz = candidate && candidate.length > 0 ? candidate : DEFAULT_TIMEZONE;

  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: resolvedTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
    return formatted.replace(/-/g, '.');
  } catch {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: DEFAULT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
    return formatted.replace(/-/g, '.');
  }
}

function parseSeqForPrefix(tag: string | undefined | null, prefix: string): number {
  if (!tag) return 0;
  const expectedPrefix = `${prefix}.`;
  if (!tag.startsWith(expectedPrefix)) return 0;
  const suffix = tag.slice(expectedPrefix.length);
  if (!/^\d+$/.test(suffix)) return 0;
  const seq = Number.parseInt(suffix, 10);
  return Number.isSafeInteger(seq) && seq > 0 ? seq : 0;
}

/**
 * Compute the next `YYYY.MM.DD.<seq>` version string for a channel.
 * Inspects both `currentChannelVersion` and retained `revisions` rows matching today's
 * prefix so >30 updates in one day never collide even after revision pruning.
 */
export async function computeNextVersion(
  db: D1Database,
  slug: string,
  now: Date,
  currentChannelVersion?: string,
  timeZone?: string,
): Promise<string> {
  const prefix = formatDatePrefix(now, timeZone);
  let maxSeq = parseSeqForPrefix(currentChannelVersion, prefix);

  const { results } = await db
    .prepare(
      `SELECT version FROM revisions
       WHERE channel_slug = ? AND version LIKE ?`,
    )
    .bind(slug, `${prefix}.%`)
    .all<{ version: string }>();

  for (const row of results) {
    const seq = parseSeqForPrefix(row.version, prefix);
    if (seq > maxSeq) {
      maxSeq = seq;
    }
  }

  return `${prefix}.${maxSeq + 1}`;
}

/**
 * Compute the next `YYYY.MM.DD.<seq>` version string for a settings row.
 * Increments the sequence when `currentVersion` matches today's prefix; otherwise resets to `.1`.
 */
export function computeNextSettingVersion(
  currentVersion: string | null | undefined,
  now: Date,
  timeZone?: string,
): string {
  const prefix = formatDatePrefix(now, timeZone);
  const seq = parseSeqForPrefix(currentVersion, prefix);
  return `${prefix}.${seq + 1}`;
}
