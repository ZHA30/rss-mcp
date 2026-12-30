import type { Channel } from '../db/types';

export function buildEtag(slug: string, format: 'xml' | 'json', version: number): string {
  return `"rss-${slug}-${format}-v${version}"`;
}

function stripWeakPrefix(etag: string): string {
  return etag.trim().replace(/^W\//, '');
}

export function isNotModified(
  request: Request,
  etag: string,
  lastModifiedIso: string,
): boolean {
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch !== null) {
    const normalizedTarget = stripWeakPrefix(etag);
    const candidates = ifNoneMatch.split(',').map((part) => part.trim());
    for (const candidate of candidates) {
      if (candidate === '*') {
        return true;
      }
      if (stripWeakPrefix(candidate) === normalizedTarget) {
        return true;
      }
    }
    // RFC 9110 §13.1.2/13.1.3: If-None-Match takes precedence over If-Modified-Since.
    return false;
  }

  const ifModifiedSince = request.headers.get('if-modified-since');
  if (ifModifiedSince !== null) {
    const imsMs = Date.parse(ifModifiedSince);
    const lastModMs = Date.parse(lastModifiedIso);
    if (!Number.isNaN(imsMs) && !Number.isNaN(lastModMs)) {
      return Math.floor(lastModMs / 1000) <= Math.floor(imsMs / 1000);
    }
  }

  return false;
}

export function buildFeedHeaders(
  channel: Channel,
  format: 'xml' | 'json',
): Headers {
  const headers = new Headers();

  headers.set(
    'Content-Type',
    format === 'xml'
      ? 'application/xml; charset=utf-8'
      : 'application/feed+json; charset=utf-8',
  );
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('ETag', buildEtag(channel.slug, format, channel.version));

  const lastModDate = new Date(channel.updated_at);
  headers.set(
    'Last-Modified',
    Number.isNaN(lastModDate.getTime())
      ? new Date(0).toUTCString()
      : lastModDate.toUTCString(),
  );

  headers.set('Cache-Control', 'private, no-cache');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Referrer-Policy', 'no-referrer');

  return headers;
}
