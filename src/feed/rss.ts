import type { Channel, ItemSnapshot } from '../db/types';
import { extractFirstImageUrl, extractSummary } from '../content/markdown';

// Strip characters that are illegal in XML 1.0 documents.
const ILLEGAL_XML_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const STRICT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function escapeXml(value: string): string {
  return value
    .replace(ILLEGAL_XML_CHARS_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function escapeCdata(value: string): string {
  return value
    .replace(ILLEGAL_XML_CHARS_RE, '')
    .replace(/]]>/g, ']]]]><![CDATA[>');
}

function formatRfc2822(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return new Date(0).toUTCString();
  }
  return date.toUTCString();
}

export function buildFeedUrl(
  origin: string,
  slug: string,
  format: 'xml' | 'json',
  feedToken?: string,
): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const base = `${cleanOrigin}/feed/${encodeURIComponent(slug)}.${format}`;
  if (feedToken) {
    return `${base}?token=${encodeURIComponent(feedToken)}`;
  }
  return base;
}

export function renderRssXml(
  channel: Channel,
  items: ItemSnapshot[],
  origin: string,
): string {
  // Never leak feed token into XML self-link.
  const selfUrl = buildFeedUrl(origin, channel.slug, 'xml');
  const channelLink = channel.site_url || selfUrl;
  const lastBuildDate = formatRfc2822(channel.updated_at);

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">',
    '  <channel>',
    `    <title>${escapeXml(channel.title)}</title>`,
    `    <link>${escapeXml(channelLink)}</link>`,
    `    <description>${escapeXml(channel.description)}</description>`,
    `    <language>${escapeXml(channel.language)}</language>`,
    '    <generator>rss-mcp</generator>',
    '    <docs>https://www.rssboard.org/rss-specification</docs>',
    `    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml" />`,
  ];

  for (const tag of channel.tags) {
    lines.push(`    <category>${escapeXml(tag)}</category>`);
  }

  if (channel.image_url) {
    lines.push('    <image>');
    lines.push(`      <url>${escapeXml(channel.image_url)}</url>`);
    lines.push(`      <title>${escapeXml(channel.title)}</title>`);
    lines.push(`      <link>${escapeXml(channelLink)}</link>`);
    lines.push('    </image>');
    lines.push(`    <itunes:image href="${escapeXml(channel.image_url)}" />`);
  }

  if (channel.ttl !== null && channel.ttl !== undefined) {
    lines.push(`    <ttl>${channel.ttl}</ttl>`);
  }

  for (const item of items) {
    const summary =
      item.summary !== null && item.summary.trim().length > 0
        ? item.summary
        : extractSummary(item.content_html);

    lines.push('    <item>');
    lines.push(`      <title>${escapeXml(item.title)}</title>`);
    if (item.link) {
      lines.push(`      <link>${escapeXml(item.link)}</link>`);
    }
    lines.push(
      `      <guid isPermaLink="${item.guid_is_permalink ? 'true' : 'false'}">${escapeXml(item.guid)}</guid>`,
    );
    lines.push(`      <pubDate>${escapeXml(formatRfc2822(item.published_at))}</pubDate>`);
    if (item.author) {
      if (STRICT_EMAIL_RE.test(item.author.trim())) {
        lines.push(`      <author>${escapeXml(item.author)}</author>`);
      } else {
        lines.push(`      <dc:creator>${escapeXml(item.author)}</dc:creator>`);
      }
    }
    for (const category of item.categories) {
      lines.push(`      <category>${escapeXml(category)}</category>`);
    }
    if (item.comments) {
      lines.push(`      <comments>${escapeXml(item.comments)}</comments>`);
    }
    const effectiveImage = item.image || extractFirstImageUrl(item.content_html);
    if (item.enclosure) {
      const length = item.enclosure.length ?? 0;
      lines.push(
        `      <enclosure url="${escapeXml(item.enclosure.url)}" length="${length}" type="${escapeXml(item.enclosure.type)}" />`,
      );
      const lowerType = item.enclosure.type.toLowerCase();
      const medium = lowerType.startsWith('audio/')
        ? 'audio'
        : lowerType.startsWith('video/')
          ? 'video'
          : null;
      if (medium) {
        const durationAttr =
          item.enclosure.duration !== undefined
            ? ` duration="${item.enclosure.duration}"`
            : '';
        lines.push(
          `      <media:content url="${escapeXml(item.enclosure.url)}" type="${escapeXml(item.enclosure.type)}" medium="${medium}"${durationAttr} />`,
        );
      }
      if (item.enclosure.duration !== undefined) {
        lines.push(
          `      <itunes:duration>${item.enclosure.duration}</itunes:duration>`,
        );
      }
      if (medium && effectiveImage) {
        lines.push(`      <itunes:image href="${escapeXml(effectiveImage)}" />`);
      }
    }
    if (item.source) {
      lines.push(
        `      <source url="${escapeXml(item.source.url)}">${escapeXml(item.source.title)}</source>`,
      );
    }
    if (effectiveImage) {
      lines.push(
        `      <media:content url="${escapeXml(effectiveImage)}" medium="image" />`,
      );
      lines.push(`      <media:thumbnail url="${escapeXml(effectiveImage)}" />`);
    }
    lines.push(`      <description>${escapeXml(summary)}</description>`);
    lines.push(
      `      <content:encoded><![CDATA[${escapeCdata(item.content_html)}]]></content:encoded>`,
    );
    lines.push('    </item>');
  }

  lines.push('  </channel>');
  lines.push('</rss>');

  return lines.join('\n');
}
