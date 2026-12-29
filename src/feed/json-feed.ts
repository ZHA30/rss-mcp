import type { Channel, ItemSnapshot } from '../db/types';
import { extractFirstImageUrl, extractSummary } from '../content/markdown';
import { buildFeedUrl } from './rss';

export interface JsonFeedAuthor {
  name: string;
}

export interface JsonFeedAttachment {
  url: string;
  mime_type: string;
  size_in_bytes?: number;
  duration_in_seconds?: number;
}

export interface JsonFeedItem {
  id: string;
  url?: string;
  title: string;
  content_html: string;
  summary: string;
  image?: string;
  date_published: string;
  date_modified: string;
  authors?: JsonFeedAuthor[];
  tags?: string[];
  attachments?: JsonFeedAttachment[];
}

export interface JsonFeedDocument {
  version: 'https://jsonfeed.org/version/1.1';
  title: string;
  home_page_url?: string;
  feed_url: string;
  description: string;
  icon?: string;
  favicon?: string;
  language: string;
  items: JsonFeedItem[];
}

export function renderJsonFeed(
  channel: Channel,
  items: ItemSnapshot[],
  origin: string,
): string {
  // Never leak feed token into feed_url.
  const feedUrl = buildFeedUrl(origin, channel.slug, 'json');

  const feedItems: JsonFeedItem[] = items.map((item) => {
    const summary =
      item.summary !== null && item.summary.trim().length > 0
        ? item.summary
        : extractSummary(item.content_html);

    const entry: JsonFeedItem = {
      id: item.guid,
      title: item.title,
      content_html: item.content_html,
      summary,
      date_published: item.published_at,
      date_modified: item.updated_at,
    };

    if (item.link) {
      entry.url = item.link;
    }

    if (item.author) {
      entry.authors = [{ name: item.author }];
    }

    if (item.categories.length > 0) {
      entry.tags = item.categories;
    }

    const effectiveImage = item.image || extractFirstImageUrl(item.content_html);
    if (effectiveImage) {
      entry.image = effectiveImage;
    }

    if (item.enclosure) {
      const attachment: JsonFeedAttachment = {
        url: item.enclosure.url,
        mime_type: item.enclosure.type,
      };
      if (item.enclosure.length !== undefined) {
        attachment.size_in_bytes = item.enclosure.length;
      }
      if (item.enclosure.duration !== undefined) {
        attachment.duration_in_seconds = item.enclosure.duration;
      }
      entry.attachments = [attachment];
    }

    return entry;
  });

  const doc: JsonFeedDocument = {
    version: 'https://jsonfeed.org/version/1.1',
    title: channel.title,
    feed_url: feedUrl,
    description: channel.description,
    language: channel.language,
    items: feedItems,
  };

  if (channel.site_url) {
    doc.home_page_url = channel.site_url;
  }

  if (channel.image_url) {
    doc.icon = channel.image_url;
    doc.favicon = channel.image_url;
  }

  return JSON.stringify(doc, null, 2);
}
