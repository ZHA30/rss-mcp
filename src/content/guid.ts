const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'spm',
  'ref',
  'source',
]);

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower);
}

function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return '';
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }

  // URL constructor already lowercases protocol and hostname for standard schemes.
  parsed.hash = '';

  // Strip tracking query params and sort remaining params deterministically.
  const kept: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!isTrackingParam(key)) {
      kept.push([key, value]);
    }
  }
  kept.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });

  parsed.search = '';
  for (const [key, value] of kept) {
    parsed.searchParams.append(key, value);
  }

  // Remove redundant trailing slash except for root '/'.
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  }

  return parsed.toString();
}

export interface ResolveGuidInput {
  guid?: string;
  link?: string;
  title: string;
  publishedAt: string;
}

export interface ResolvedGuid {
  guid: string;
  isPermalink: boolean;
}

const HTTP_URL_RE = /^https?:\/\//i;

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += view[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

export async function resolveGuid(input: ResolveGuidInput): Promise<ResolvedGuid> {
  const explicitGuid = input.guid?.trim();
  if (explicitGuid) {
    return {
      guid: explicitGuid,
      isPermalink: HTTP_URL_RE.test(explicitGuid),
    };
  }

  const rawLink = input.link?.trim();
  if (rawLink) {
    const normalizedLink = normalizeUrl(rawLink);
    return {
      guid: normalizedLink,
      isPermalink: HTTP_URL_RE.test(normalizedLink),
    };
  }

  const parsedDate = new Date(input.publishedAt);
  const datePart = Number.isNaN(parsedDate.getTime())
    ? input.publishedAt.slice(0, 10)
    : parsedDate.toISOString().slice(0, 10);
  const hashInput = `${normalizeTitle(input.title)}|${datePart}`;
  const hashHex = await sha256Hex(hashInput);
  return {
    guid: `urn:rss-mcp:${hashHex.slice(0, 16)}`,
    isPermalink: false,
  };
}
