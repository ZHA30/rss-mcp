import type { Channel } from '../db/types';
import { buildFeedUrl, escapeXml } from './rss';

type OpmlChannel = Pick<
  Channel,
  'slug' | 'title' | 'description' | 'site_url' | 'is_private' | 'tags'
>;

function formatChannelOutline(
  channel: OpmlChannel,
  origin: string,
  feedToken: string,
  indent: string,
): string {
  const publicXmlUrl = buildFeedUrl(origin, channel.slug, 'xml');
  const xmlUrl = channel.is_private
    ? buildFeedUrl(origin, channel.slug, 'xml', feedToken)
    : publicXmlUrl;
  const siteUrl = channel.site_url?.trim();
  const htmlUrlAttr = siteUrl ? ` htmlUrl="${escapeXml(siteUrl)}"` : '';

  return `${indent}<outline type="rss" text="${escapeXml(channel.title)}" title="${escapeXml(channel.title)}" description="${escapeXml(channel.description)}" xmlUrl="${escapeXml(xmlUrl)}"${htmlUrlAttr} />`;
}

export function renderOpml(
  channels: OpmlChannel[],
  origin: string,
  feedToken: string,
  opts?: { groupByTag?: boolean },
): string {
  const dateCreated = new Date().toUTCString();
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    '    <title>rss-mcp Subscriptions</title>',
    `    <dateCreated>${escapeXml(dateCreated)}</dateCreated>`,
    '  </head>',
    '  <body>',
  ];

  if (opts?.groupByTag) {
    const groups = new Map<string, OpmlChannel[]>();
    for (const channel of channels) {
      const primaryTag = channel.tags[0]?.trim() || 'Untagged';
      const list = groups.get(primaryTag);
      if (list) {
        list.push(channel);
      } else {
        groups.set(primaryTag, [channel]);
      }
    }

    for (const [tag, group] of groups) {
      lines.push(`    <outline text="${escapeXml(tag)}" title="${escapeXml(tag)}">`);
      for (const channel of group) {
        lines.push(formatChannelOutline(channel, origin, feedToken, '      '));
      }
      lines.push('    </outline>');
    }
  } else {
    for (const channel of channels) {
      lines.push(formatChannelOutline(channel, origin, feedToken, '    '));
    }
  }

  lines.push('  </body>');
  lines.push('</opml>');

  return lines.join('\n');
}
