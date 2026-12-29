import type { Channel } from '../db/types';
import { buildFeedUrl } from './rss';

export function buildEtag(slug: string, version: number): string {
  return `"rss-${slug}-v${version}"`;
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
      ? 'application/rss+xml; charset=utf-8'
      : 'application/feed+json; charset=utf-8',
  );
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('ETag', buildEtag(channel.slug, channel.version));

  const lastModDate = new Date(channel.updated_at);
  headers.set(
    'Last-Modified',
    Number.isNaN(lastModDate.getTime())
      ? new Date(0).toUTCString()
      : lastModDate.toUTCString(),
  );

  if (channel.is_private) {
    headers.set('Cache-Control', 'private, no-cache');
    headers.set('X-Robots-Tag', 'noindex, nofollow');
    headers.set('Referrer-Policy', 'no-referrer');
  } else {
    headers.set(
      'Cache-Control',
      'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
    );
  }

  return headers;
}

export function getEdgeCacheKey(
  origin: string,
  slug: string,
  format: 'xml' | 'json',
): Request {
  return new Request(buildFeedUrl(origin, slug, format), {
    method: 'GET',
  });
}

export async function purgeChannelFeedCache(
  origin: string,
  slug: string,
): Promise<void> {
  if (typeof caches === 'undefined') {
    return;
  }
  const defaultCache = (caches as unknown as { default?: Cache }).default;
  if (!defaultCache) {
    return;
  }

  await Promise.all([
    defaultCache.delete(getEdgeCacheKey(origin, slug, 'xml')),
    defaultCache.delete(getEdgeCacheKey(origin, slug, 'json')),
  ]);
}
