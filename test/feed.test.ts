import { describe, expect, it } from 'vitest';
import type { Channel, ChannelSummary, ItemSnapshot } from '../src/db/types';
import {
  buildEtag,
  buildFeedHeaders,
  getEdgeCacheKey,
  isNotModified,
  purgeChannelFeedCache,
} from '../src/feed/cache';
import { renderJsonFeed } from '../src/feed/json-feed';
import { renderOpml } from '../src/feed/opml';
import { buildFeedUrl, renderRssXml } from '../src/feed/rss';

function makeChannel(overrides: Partial<Channel> = {}): Channel {
  return {
    slug: 'ai-daily',
    title: 'AI Daily & Digest <2026>',
    description: 'Curated "AI" updates',
    tags: ['ai', 'C++ & <RSS>'],
    site_url: 'https://news.example.com',
    image_url: null,
    ttl: null,
    instructions: null,
    language: 'en',
    max_items: 50,
    status: 'active',
    is_private: false,
    version: 7,
    version_tag: '2026.04.01.1',
    last_published_at: '2026-04-01T12:00:00.000Z',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-04-01T12:00:00.000Z',
    ...overrides,
  };
}

function makeItem(overrides: Partial<ItemSnapshot> = {}): ItemSnapshot {
  return {
    guid: 'https://news.example.com/posts/1',
    guid_is_permalink: true,
    title: 'Agents & RSS <v2>',
    link: 'https://news.example.com/posts/1',
    author: 'alice@example.com',
    summary: 'Short summary & overview',
    content_format: 'md',
    content_md: '# Hello\n\nBody with ]]> marker',
    content_html: '<h1>Hello</h1><p>Body with ]]> marker</p>',
    categories: [],
    comments: null,
    enclosure: null,
    source: null,
    image: null,
    published_at: '2026-04-01T10:30:00.000Z',
    created_at: '2026-04-01T10:30:00.000Z',
    updated_at: '2026-04-01T11:00:00.000Z',
    ...overrides,
  };
}

describe('buildFeedUrl', () => {
  it('builds public and tokenized feed URLs from dynamic origin', () => {
    expect(buildFeedUrl('https://rss.example.com/', 'ai-daily', 'xml')).toBe(
      'https://rss.example.com/feed/ai-daily.xml',
    );
    expect(
      buildFeedUrl('https://rss.example.com', 'ai-daily', 'json', 'tok_123'),
    ).toBe('https://rss.example.com/feed/ai-daily.json?token=tok_123');
  });
});

describe('renderRssXml', () => {
  it('renders valid RSS 2.0 XML with proper escaping, CDATA splitting, and no token leak', () => {
    const channel = makeChannel({ is_private: true });
    const items = [
      makeItem(),
      makeItem({
        guid: 'urn:rss-mcp:0123456789abcdef',
        guid_is_permalink: false,
        title: 'No Link Item',
        link: null,
        author: null,
        summary: null,
        content_html: '<p>Fallback summary from HTML.</p>',
      }),
    ];

    const xml = renderRssXml(channel, items, 'https://worker.example.dev');

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain(
      '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">',
    );
    expect(xml).toContain(
      '<atom:link href="https://worker.example.dev/feed/ai-daily.xml" rel="self" type="application/rss+xml" />',
    );
    expect(xml).not.toContain('?token=');
    expect(xml).toContain('<generator>rss-mcp</generator>');
    expect(xml).toContain(
      '<docs>https://www.rssboard.org/rss-specification</docs>',
    );
    expect(xml).toContain('<category>ai</category>');
    expect(xml).toContain('<category>C++ &amp; &lt;RSS&gt;</category>');

    // Escaped XML fields
    expect(xml).toContain('<title>AI Daily &amp; Digest &lt;2026&gt;</title>');
    expect(xml).toContain('<description>Curated &quot;AI&quot; updates</description>');
    expect(xml).toContain('<title>Agents &amp; RSS &lt;v2&gt;</title>');
    expect(xml).toContain('<author>alice@example.com</author>');
    expect(xml).toContain(
      '<guid isPermaLink="true">https://news.example.com/posts/1</guid>',
    );
    expect(xml).toContain('<pubDate>Wed, 01 Apr 2026 10:30:00 GMT</pubDate>');

    // Safe CDATA splitting
    expect(xml).toContain(
      '<content:encoded><![CDATA[<h1>Hello</h1><p>Body with ]]]]><![CDATA[> marker</p>]]></content:encoded>',
    );

    // Second item without link/author/summary
    expect(xml).toContain(
      '<guid isPermaLink="false">urn:rss-mcp:0123456789abcdef</guid>',
    );
    expect(xml).toContain(
      '<description>Fallback summary from HTML.</description>',
    );
  });

  it('renders full RSS 2.0 item fields (strict email author vs dc:creator, category, comments, enclosure, source, media:content & media:thumbnail)', () => {
    const channel = makeChannel({
      tags: [],
      last_published_at: '2026-04-01T12:00:00.000Z',
      updated_at: '2026-04-02T15:30:00.000Z',
    });
    const items = [
      makeItem({
        guid: 'item-full',
        author: 'Jane Doe',
        categories: ['AI & Agents', 'Release <v2>'],
        comments: 'https://news.example.com/posts/1#comments',
        enclosure: {
          url: 'https://cdn.example.com/ep1.mp3?a=1&b=2',
          length: 123456,
          type: 'audio/mpeg',
        },
        source: {
          title: 'Upstream & Feed',
          url: 'https://upstream.example.com/rss.xml',
        },
        image: 'https://cdn.example.com/cover.jpg?w=800&h=400',
      }),
      makeItem({
        guid: 'item-handle-and-fallback-image',
        author: '@karpathy',
        image: null,
        content_html:
          '<p>Look at <img src="https://cdn.example.com/body-img.png?v=1&amp;size=lg" alt="fig"></p>',
        enclosure: {
          url: 'https://cdn.example.com/pic.png',
          type: 'image/png',
        },
      }),
      makeItem({
        guid: 'item-strict-email',
        author: 'bob@example.com',
      }),
    ];

    const xml = renderRssXml(channel, items, 'https://worker.example.dev');

    // lastBuildDate uses channel.updated_at (P0-9)
    expect(xml).toContain('<lastBuildDate>Thu, 02 Apr 2026 15:30:00 GMT</lastBuildDate>');

    // Plain name and @handle -> dc:creator; strict email -> author (P0-6)
    expect(xml).toContain('<dc:creator>Jane Doe</dc:creator>');
    expect(xml).not.toContain('<author>Jane Doe</author>');
    expect(xml).toContain('<dc:creator>@karpathy</dc:creator>');
    expect(xml).not.toContain('<author>@karpathy</author>');
    expect(xml).toContain('<author>bob@example.com</author>');

    // Item categories, comments, enclosure, source, media:content + media:thumbnail (P1-3)
    expect(xml).toContain('<category>AI &amp; Agents</category>');
    expect(xml).toContain('<category>Release &lt;v2&gt;</category>');
    expect(xml).toContain(
      '<comments>https://news.example.com/posts/1#comments</comments>',
    );
    expect(xml).toContain(
      '<enclosure url="https://cdn.example.com/ep1.mp3?a=1&amp;b=2" length="123456" type="audio/mpeg" />',
    );
    expect(xml).toContain(
      '<enclosure url="https://cdn.example.com/pic.png" length="0" type="image/png" />',
    );
    expect(xml).toContain(
      '<source url="https://upstream.example.com/rss.xml">Upstream &amp; Feed</source>',
    );
    expect(xml).toContain(
      '<media:content url="https://cdn.example.com/cover.jpg?w=800&amp;h=400" medium="image" />',
    );
    expect(xml).toContain(
      '<media:thumbnail url="https://cdn.example.com/cover.jpg?w=800&amp;h=400" />',
    );
    // Fallback image extracted from content_html
    expect(xml).toContain(
      '<media:content url="https://cdn.example.com/body-img.png?v=1&amp;size=lg" medium="image" />',
    );
    expect(xml).toContain(
      '<media:thumbnail url="https://cdn.example.com/body-img.png?v=1&amp;size=lg" />',
    );
  });

  it('renders channel <image> and <ttl> when image_url and ttl are set', () => {
    const channel = makeChannel({
      image_url: 'https://cdn.example.com/logo.png?v=1&size=lg',
      ttl: 60,
    });
    const xml = renderRssXml(channel, [], 'https://worker.example.dev');

    expect(xml).toContain('    <image>');
    expect(xml).toContain(
      '      <url>https://cdn.example.com/logo.png?v=1&amp;size=lg</url>',
    );
    expect(xml).toContain(
      '      <title>AI Daily &amp; Digest &lt;2026&gt;</title>',
    );
    expect(xml).toContain('      <link>https://news.example.com</link>');
    expect(xml).toContain('    </image>');
    expect(xml).toContain(
      '    <itunes:image href="https://cdn.example.com/logo.png?v=1&amp;size=lg" />',
    );
    expect(xml).toContain('    <ttl>60</ttl>');

    // Omitted when null
    const plainXml = renderRssXml(makeChannel(), [], 'https://worker.example.dev');
    expect(plainXml).not.toContain('<image>');
    expect(plainXml).not.toContain('<itunes:image');
    expect(plainXml).not.toContain('<ttl>');
  });

  it('renders mixed-media podcast/video enclosures with media:content, itunes:duration, and itunes:image', () => {
    const channel = makeChannel({
      image_url: 'https://cdn.example.com/podcast-cover.jpg',
    });
    const items = [
      makeItem({
        guid: 'ep-audio',
        image: 'https://cdn.example.com/ep1-cover.jpg?size=lg&v=1',
        enclosure: {
          url: 'https://cdn.example.com/ep1.mp3?token=abc&v=2',
          length: 2048000,
          type: 'audio/mpeg',
          duration: 1845,
        },
      }),
      makeItem({
        guid: 'ep-video',
        image: null,
        content_html: '<p>Watch <img src="https://cdn.example.com/video-poster.png" alt="poster"></p>',
        enclosure: {
          url: 'https://cdn.example.com/clip.mp4',
          length: 10485760,
          type: 'video/mp4',
          duration: 600,
        },
      }),
      makeItem({
        guid: 'ep-audio-no-duration-no-image',
        image: null,
        content_html: '<p>Audio only</p>',
        enclosure: {
          url: 'https://cdn.example.com/ep2.mp3',
          type: 'audio/mpeg',
        },
      }),
      makeItem({
        guid: 'ep-non-av',
        image: 'https://cdn.example.com/doc-cover.png',
        enclosure: {
          url: 'https://cdn.example.com/slides.pdf',
          length: 51200,
          type: 'application/pdf',
        },
      }),
    ];

    const xml = renderRssXml(channel, items, 'https://worker.example.dev');

    // Channel itunes:image
    expect(xml).toContain(
      '    <itunes:image href="https://cdn.example.com/podcast-cover.jpg" />',
    );

    // Audio item with duration & explicit cover image
    expect(xml).toContain(
      '<enclosure url="https://cdn.example.com/ep1.mp3?token=abc&amp;v=2" length="2048000" type="audio/mpeg" />',
    );
    expect(xml).toContain(
      '<media:content url="https://cdn.example.com/ep1.mp3?token=abc&amp;v=2" type="audio/mpeg" medium="audio" duration="1845" />',
    );
    expect(xml).toContain('<itunes:duration>1845</itunes:duration>');
    expect(xml).toContain(
      '<itunes:image href="https://cdn.example.com/ep1-cover.jpg?size=lg&amp;v=1" />',
    );

    // Video item with duration & fallback image extracted from content_html
    expect(xml).toContain(
      '<media:content url="https://cdn.example.com/clip.mp4" type="video/mp4" medium="video" duration="600" />',
    );
    expect(xml).toContain('<itunes:duration>600</itunes:duration>');
    expect(xml).toContain(
      '<itunes:image href="https://cdn.example.com/video-poster.png" />',
    );

    // Audio item without duration omits duration attr
    expect(xml).toContain(
      '<media:content url="https://cdn.example.com/ep2.mp3" type="audio/mpeg" medium="audio" />',
    );

    // Non-audio/video enclosure does not emit media:content medium or itunes:image
    expect(xml).not.toContain('url="https://cdn.example.com/slides.pdf" type="application/pdf"');
    expect(xml).not.toContain(
      '<itunes:image href="https://cdn.example.com/doc-cover.png" />',
    );
  });
});

describe('renderJsonFeed', () => {
  it('renders JSON Feed 1.1 structure without token in feed_url', () => {
    const channel = makeChannel({ is_private: true });
    const items = [
      makeItem(),
      makeItem({
        guid: 'urn:rss-mcp:abcdef0123456789',
        guid_is_permalink: false,
        link: null,
        author: null,
        summary: null,
        content_html: '<p>Auto summary</p>',
      }),
    ];

    const raw = renderJsonFeed(channel, items, 'https://worker.example.dev');
    expect(raw).not.toContain('?token=');

    const feed = JSON.parse(raw);
    expect(feed.version).toBe('https://jsonfeed.org/version/1.1');
    expect(feed.title).toBe(channel.title);
    expect(feed.home_page_url).toBe('https://news.example.com');
    expect(feed.feed_url).toBe('https://worker.example.dev/feed/ai-daily.json');
    expect(feed.description).toBe(channel.description);
    expect(feed.language).toBe('en');
    expect(feed.items).toHaveLength(2);

    expect(feed.items[0]).toEqual({
      id: 'https://news.example.com/posts/1',
      url: 'https://news.example.com/posts/1',
      title: 'Agents & RSS <v2>',
      content_html: '<h1>Hello</h1><p>Body with ]]> marker</p>',
      summary: 'Short summary & overview',
      date_published: '2026-04-01T10:30:00.000Z',
      date_modified: '2026-04-01T11:00:00.000Z',
      authors: [{ name: 'alice@example.com' }],
    });

    expect(feed.items[1].url).toBeUndefined();
    expect(feed.items[1].authors).toBeUndefined();
    expect(feed.items[1].summary).toBe('Auto summary');
    expect(feed.items[1].tags).toBeUndefined();
    expect(feed.items[1].image).toBeUndefined();
    expect(feed.items[1].attachments).toBeUndefined();
  });

  it('renders JSON Feed 1.1 tags, image, and attachments from RSS 2.0 item fields', () => {
    const channel = makeChannel();
    const items = [
      makeItem({
        categories: ['ai', 'podcast'],
        image: 'https://cdn.example.com/cover.webp',
        enclosure: {
          url: 'https://cdn.example.com/ep1.mp3',
          length: 98765,
          type: 'audio/mpeg',
          duration: 1845,
        },
      }),
      makeItem({
        guid: 'item-enclosure-no-length',
        content_html: '<p>With inline <img src="https://cdn.example.com/inline.jpg" alt="x"></p>',
        enclosure: {
          url: 'https://cdn.example.com/ep2.mp3',
          type: 'audio/mpeg',
        },
      }),
      makeItem({
        guid: 'item-video-duration',
        enclosure: {
          url: 'https://cdn.example.com/clip.mp4',
          length: 409600,
          type: 'video/mp4',
          duration: 600,
        },
      }),
    ];

    const feed = JSON.parse(renderJsonFeed(channel, items, 'https://worker.example.dev'));
    expect(feed.items[0].tags).toEqual(['ai', 'podcast']);
    expect(feed.items[0].image).toBe('https://cdn.example.com/cover.webp');
    expect(feed.items[0].attachments).toEqual([
      {
        url: 'https://cdn.example.com/ep1.mp3',
        mime_type: 'audio/mpeg',
        size_in_bytes: 98765,
        duration_in_seconds: 1845,
      },
    ]);
    expect(feed.items[1].image).toBe('https://cdn.example.com/inline.jpg');
    expect(feed.items[1].attachments).toEqual([
      {
        url: 'https://cdn.example.com/ep2.mp3',
        mime_type: 'audio/mpeg',
      },
    ]);
    expect(feed.items[2].attachments).toEqual([
      {
        url: 'https://cdn.example.com/clip.mp4',
        mime_type: 'video/mp4',
        size_in_bytes: 409600,
        duration_in_seconds: 600,
      },
    ]);
  });

  it('renders icon and favicon when channel image_url is set', () => {
    const withIcon = JSON.parse(
      renderJsonFeed(
        makeChannel({ image_url: 'https://cdn.example.com/icon.png' }),
        [],
        'https://worker.example.dev',
      ),
    );
    expect(withIcon.icon).toBe('https://cdn.example.com/icon.png');
    expect(withIcon.favicon).toBe('https://cdn.example.com/icon.png');

    const withoutIcon = JSON.parse(
      renderJsonFeed(makeChannel(), [], 'https://worker.example.dev'),
    );
    expect(withoutIcon.icon).toBeUndefined();
    expect(withoutIcon.favicon).toBeUndefined();
  });
});

describe('renderOpml', () => {
  it('renders valid OPML 2.0 with tokenized private URLs, public URLs, and omits htmlUrl when site_url is null', () => {
    const channels: ChannelSummary[] = [
      {
        ...makeChannel({
          slug: 'public-feed',
          title: 'Public & <Feed>',
          description: 'Desc "1"',
          site_url: 'https://public.example.com',
          is_private: false,
          tags: ['tech'],
        }),
        item_count: 3,
        recent_titles: [],
      },
      {
        ...makeChannel({
          slug: 'private-feed',
          title: 'Private Feed',
          description: 'Secret notes',
          site_url: null,
          is_private: true,
          tags: [],
        }),
        item_count: 1,
        recent_titles: [],
      },
    ];

    const opml = renderOpml(channels, 'https://worker.example.dev/', 'tok_secret&1');
    expect(opml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(opml).toContain('<opml version="2.0">');
    expect(opml).toContain('<head>');
    expect(opml).toContain('<body>');
    expect(opml).toContain(
      '<outline type="rss" text="Public &amp; &lt;Feed&gt;" title="Public &amp; &lt;Feed&gt;" description="Desc &quot;1&quot;" xmlUrl="https://worker.example.dev/feed/public-feed.xml" htmlUrl="https://public.example.com" />',
    );
    expect(opml).toContain(
      '<outline type="rss" text="Private Feed" title="Private Feed" description="Secret notes" xmlUrl="https://worker.example.dev/feed/private-feed.xml?token=tok_secret%261" />',
    );
    expect(opml).not.toContain('htmlUrl="https://worker.example.dev/feed/private-feed.xml"');
    expect(opml).toContain('</body>');
    expect(opml).toContain('</opml>');
  });

  it('groups channels into OPML folders by primary tag when groupByTag is true', () => {
    const channels = [
      makeChannel({
        slug: 'ai-1',
        title: 'AI One',
        description: 'First AI',
        site_url: 'https://ai1.example.com',
        is_private: false,
        tags: ['AI & ML', 'news'],
      }),
      makeChannel({
        slug: 'ai-2',
        title: 'AI Two',
        description: 'Second AI',
        site_url: null,
        is_private: false,
        tags: ['AI & ML'],
      }),
      makeChannel({
        slug: 'misc',
        title: 'Misc Notes',
        description: 'No tags',
        site_url: null,
        is_private: false,
        tags: [],
      }),
    ];

    const opml = renderOpml(channels, 'https://worker.example.dev', 'tok', {
      groupByTag: true,
    });

    expect(opml).toContain('    <outline text="AI &amp; ML" title="AI &amp; ML">');
    expect(opml).toContain(
      '      <outline type="rss" text="AI One" title="AI One" description="First AI" xmlUrl="https://worker.example.dev/feed/ai-1.xml" htmlUrl="https://ai1.example.com" />',
    );
    expect(opml).toContain(
      '      <outline type="rss" text="AI Two" title="AI Two" description="Second AI" xmlUrl="https://worker.example.dev/feed/ai-2.xml" />',
    );
    expect(opml).toContain('    <outline text="Untagged" title="Untagged">');
    expect(opml).toContain(
      '      <outline type="rss" text="Misc Notes" title="Misc Notes" description="No tags" xmlUrl="https://worker.example.dev/feed/misc.xml" />',
    );
  });
});

describe('cache helpers', () => {
  it('builds quoted ETags and evaluates 304 conditional requests', () => {
    const etag = buildEtag('ai-daily', 7);
    expect(etag).toBe('"rss-ai-daily-v7"');

    const lastMod = '2026-04-01T12:00:00.000Z';

    // Exact If-None-Match
    expect(
      isNotModified(
        new Request('https://example.com/feed/ai-daily.xml', {
          headers: { 'If-None-Match': '"rss-ai-daily-v7"' },
        }),
        etag,
        lastMod,
      ),
    ).toBe(true);

    // Weak ETag W/ prefix and multiple ETags
    expect(
      isNotModified(
        new Request('https://example.com/feed/ai-daily.xml', {
          headers: { 'If-None-Match': '"other", W/"rss-ai-daily-v7"' },
        }),
        etag,
        lastMod,
      ),
    ).toBe(true);

    // Wildcard
    expect(
      isNotModified(
        new Request('https://example.com/feed/ai-daily.xml', {
          headers: { 'If-None-Match': '*' },
        }),
        etag,
        lastMod,
      ),
    ).toBe(true);

    // Mismatched ETag takes precedence over matching If-Modified-Since
    expect(
      isNotModified(
        new Request('https://example.com/feed/ai-daily.xml', {
          headers: {
            'If-None-Match': '"rss-ai-daily-v6"',
            'If-Modified-Since': 'Wed, 01 Apr 2026 12:00:00 GMT',
          },
        }),
        etag,
        lastMod,
      ),
    ).toBe(false);

    // If-Modified-Since matching (same second)
    expect(
      isNotModified(
        new Request('https://example.com/feed/ai-daily.xml', {
          headers: { 'If-Modified-Since': 'Wed, 01 Apr 2026 12:00:00 GMT' },
        }),
        etag,
        lastMod,
      ),
    ).toBe(true);

    // If-Modified-Since older than resource
    expect(
      isNotModified(
        new Request('https://example.com/feed/ai-daily.xml', {
          headers: { 'If-Modified-Since': 'Wed, 01 Apr 2026 11:59:59 GMT' },
        }),
        etag,
        lastMod,
      ),
    ).toBe(false);
  });

  it('builds public and private feed headers', () => {
    const pubChannel = makeChannel({ is_private: false });
    const pubXml = buildFeedHeaders(pubChannel, 'xml');
    expect(pubXml.get('Content-Type')).toBe('application/rss+xml; charset=utf-8');
    expect(pubXml.get('X-Content-Type-Options')).toBe('nosniff');
    expect(pubXml.get('Cache-Control')).toBe(
      'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
    );
    expect(pubXml.get('X-Robots-Tag')).toBeNull();
    expect(pubXml.get('Referrer-Policy')).toBeNull();
    expect(pubXml.get('ETag')).toBe('"rss-ai-daily-v7"');
    expect(pubXml.get('Last-Modified')).toBe('Wed, 01 Apr 2026 12:00:00 GMT');

    const privChannel = makeChannel({
      is_private: true,
      last_published_at: '2026-04-01T12:00:00.000Z',
      updated_at: '2026-04-02T15:30:00.000Z',
    });
    const privJson = buildFeedHeaders(privChannel, 'json');
    expect(privJson.get('Content-Type')).toBe(
      'application/feed+json; charset=utf-8',
    );
    expect(privJson.get('X-Content-Type-Options')).toBe('nosniff');
    expect(privJson.get('Cache-Control')).toBe('private, no-cache');
    expect(privJson.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(privJson.get('Referrer-Policy')).toBe('no-referrer');
    expect(privJson.get('ETag')).toBe('"rss-ai-daily-v7"');
    expect(privJson.get('Last-Modified')).toBe('Thu, 02 Apr 2026 15:30:00 GMT');
    expect(
      isNotModified(
        new Request('https://example.com/feed/ai-daily.json', {
          headers: { 'If-Modified-Since': privJson.get('Last-Modified')! },
        }),
        buildEtag(privChannel.slug, privChannel.version),
        privChannel.updated_at,
      ),
    ).toBe(true);
  });

  it('creates canonical edge cache keys and purges both formats safely', async () => {
    const xmlKey = getEdgeCacheKey('https://worker.example.dev', 'ai-daily', 'xml');
    const jsonKey = getEdgeCacheKey('https://worker.example.dev', 'ai-daily', 'json');
    expect(xmlKey.url).toBe('https://worker.example.dev/feed/ai-daily.xml');
    expect(jsonKey.url).toBe('https://worker.example.dev/feed/ai-daily.json');

    await expect(
      purgeChannelFeedCache('https://worker.example.dev', 'ai-daily'),
    ).resolves.toBeUndefined();
  });
});
