import { describe, expect, it } from 'vitest';
import { normalizeUrl, resolveGuid } from '../src/content/guid';
import {
  extractSummary,
  renderMarkdownToSafeHtml,
  sanitizeHtml,
} from '../src/content/markdown';
import { escapeCdata } from '../src/feed/rss';

describe('normalizeUrl', () => {
  it('lowercases scheme and hostname, removes fragment and redundant trailing slash', () => {
    expect(normalizeUrl('HTTPS://Example.COM/Blog/Post/#section-2')).toBe(
      'https://example.com/Blog/Post',
    );
    expect(normalizeUrl('https://example.com/a/b///')).toBe(
      'https://example.com/a/b',
    );
  });

  it('preserves root trailing slash', () => {
    expect(normalizeUrl('HTTPS://EXAMPLE.COM/')).toBe('https://example.com/');
    expect(normalizeUrl('https://example.com')).toBe('https://example.com/');
  });

  it('strips tracking parameters and sorts remaining query parameters', () => {
    const raw =
      'https://example.com/article/?z=1&utm_source=twitter&fbclid=abc&a=2&gclid=xyz&spm=123&ref=hn&source=rss&UTM_Campaign=launch&a=1';
    expect(normalizeUrl(raw)).toBe('https://example.com/article?a=1&a=2&z=1');
  });

  it('returns original trimmed string if URL is invalid', () => {
    expect(normalizeUrl('  not a valid url  ')).toBe('not a valid url');
    expect(normalizeUrl('   ')).toBe('');
  });
});

describe('resolveGuid', () => {
  it('prefers explicit guid (Priority 1)', async () => {
    const httpGuid = await resolveGuid({
      guid: '  https://example.com/posts/1  ',
      link: 'https://example.com/other',
      title: 'Hello',
      publishedAt: '2026-01-15T10:00:00Z',
    });
    expect(httpGuid).toEqual({
      guid: 'https://example.com/posts/1',
      isPermalink: true,
    });

    const nonHttpGuid = await resolveGuid({
      guid: 'custom-id-42',
      link: 'https://example.com/other',
      title: 'Hello',
      publishedAt: '2026-01-15T10:00:00Z',
    });
    expect(nonHttpGuid).toEqual({
      guid: 'custom-id-42',
      isPermalink: false,
    });
  });

  it('falls back to normalized link (Priority 2)', async () => {
    const res = await resolveGuid({
      link: 'HTTPS://Example.COM/news/42/?utm_medium=social&b=2&a=1#top',
      title: 'News',
      publishedAt: '2026-01-15T10:00:00Z',
    });
    expect(res).toEqual({
      guid: 'https://example.com/news/42?a=1&b=2',
      isPermalink: true,
    });

    const nonHttpLink = await resolveGuid({
      link: 'urn:isbn:0451450523',
      title: 'Book',
      publishedAt: '2026-01-15T10:00:00Z',
    });
    expect(nonHttpLink).toEqual({
      guid: 'urn:isbn:0451450523',
      isPermalink: false,
    });
  });

  it('falls back to deterministic SHA-256 urn hash (Priority 3)', async () => {
    const a = await resolveGuid({
      title: '  Breaking   News! ',
      publishedAt: '2026-03-20T08:15:00Z',
    });
    const b = await resolveGuid({
      title: 'breaking news!',
      publishedAt: '2026-03-20T23:59:59Z',
    });
    const c = await resolveGuid({
      title: 'breaking news!',
      publishedAt: '2026-03-21T00:00:00Z',
    });

    expect(a.isPermalink).toBe(false);
    expect(a.guid).toMatch(/^urn:rss-mcp:[0-9a-f]{16}$/);
    expect(a.guid).toBe(b.guid);
    expect(a.guid).not.toBe(c.guid);
  });
});

describe('renderMarkdownToSafeHtml', () => {
  it('renders GFM markdown with allowed tags and attributes', async () => {
    const md = [
      '# Title',
      '',
      'Line 1',
      'Line 2 with **bold** and *italic* and ~~del~~.',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
    ].join('\n');

    const html = await renderMarkdownToSafeHtml(md);
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<br>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<del>del</del>');
    expect(html).toContain('<code class="language-ts">');
    expect(html).toContain('<table>');
    expect(html).toContain('<td>1</td>');
  });

  it('strips dangerous elements, event handlers, and unsafe URI schemes', async () => {
    const malicious = [
      '<script>alert("xss")</script>',
      '<SCRIPT>evil()</SCRIPT>',
      '<iframe src="https://evil.example"></iframe>',
      '<img src="https://example.com/a.png" onerror="alert(1)" onclick="steal()" width="100" alt="pic">',
      '<a href="javascript:alert(1)" onclick="boom()" title="ok">bad js</a>',
      '<a href="java\tscript:alert(1)">obfuscated</a>',
      '<a href="&#106;avascript:alert(1)">dec entity</a>',
      '<a href="&#x6a;avascript:alert(1)">hex entity</a>',
      '<a href="&#106avascript:alert(1)">semicolonless entity</a>',
      '<a href="javascript&colon;alert(1)">named colon entity</a>',
      '<a href="vbscript:msgbox(1)">vb</a>',
      '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">data html</a>',
      '<p style="color:red" data-x="1">clean text</p>',
      '<!-- secret comment -->',
    ].join('\n');

    const html = await renderMarkdownToSafeHtml(malicious);

    expect(html).not.toContain('<script');
    expect(html).not.toContain('alert(');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('avascript:');
    expect(html).not.toContain('&colon;');
    expect(html).not.toContain('vbscript:');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('data-x=');
    expect(html).not.toContain('secret comment');

    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).toContain('width="100"');
    expect(html).toContain('alt="pic"');
    expect(html).toContain('title="ok"');
    expect(html).toContain('<p>clean text</p>');
  });

  it('resolves relative href and src when valid http(s) baseUrl is provided', async () => {
    const md =
      'Read [the guide](/docs/guide.html) and see ![diagram](images/arch.png).';

    const html = await renderMarkdownToSafeHtml(
      md,
      'https://blog.example.com/posts/2026/',
    );

    expect(html).toContain('href="https://blog.example.com/docs/guide.html"');
    expect(html).toContain(
      'src="https://blog.example.com/posts/2026/images/arch.png"',
    );
  });

  it('ignores invalid or non-http(s) baseUrl', async () => {
    const md = 'See [link](/local/path).';
    const html = await renderMarkdownToSafeHtml(md, 'javascript:alert(1)');
    expect(html).toContain('href="/local/path"');
  });

  it('restricts code[class] to valid language-* classes', async () => {
    const html = await renderMarkdownToSafeHtml(
      [
        '<code class="language-c++">int x;</code>',
        '<code class="language-ts_2026">const a = 1;</code>',
        '<code class="language-py evil-hook">print(1)</code>',
        '<code class="malicious-class">bad</code>',
        '<code class="language-js;alert(1)">bad2</code>',
      ].join('\n'),
    );

    expect(html).toContain('<code class="language-c++">int x;</code>');
    expect(html).toContain('<code class="language-ts_2026">const a = 1;</code>');
    expect(html).toContain('<code class="language-py">print(1)</code>');
    expect(html).toContain('<code>bad</code>');
    expect(html).toContain('<code>bad2</code>');
    expect(html).not.toContain('evil-hook');
    expect(html).not.toContain('malicious-class');
    expect(html).not.toContain('alert(1)');
  });

  it('escapes quotes and angle brackets in attribute values to prevent XSS attribute breakout (P0-1)', async () => {
    const payload = '<img src="https://example.com/a.png" alt=\'" onerror="alert(1)\'>';
    const html = await renderMarkdownToSafeHtml(payload);

    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).toContain('alt="&quot; onerror=&quot;alert(1)"');
    expect(html).not.toContain('onerror="alert(1)"');
  });

  it('renders CJK emphasis and strikethrough adjacent to CJK punctuation without leaking sentinels or touching code', async () => {
    const md = [
      '**核心结论：**这是正文。',
      '**（测试）**内容与*斜体：*说明，以及~~删除：~~旧方案。',
      '发布了**「某某模型」**的新版本，支持***「重点」***标注。',
      '行内代码 `**注意：**内容` 与代码块不应被改写：',
      '',
      '```txt',
      '**注意：**内容',
      '内容**「引用」**内容',
      '```',
    ].join('\n');

    const html = await renderMarkdownToSafeHtml(md);

    expect(html).toContain('<strong>核心结论：</strong>这是正文。');
    expect(html).toContain('<strong>（测试）</strong>内容与<em>斜体：</em>说明，以及<del>删除：</del>旧方案。');
    expect(html).toContain('发布了<strong>「某某模型」</strong>的新版本，支持<em><strong>「重点」</strong></em>标注。');
    expect(html).toContain('<code>**注意：**内容</code>');
    expect(html).toContain('<code class="language-txt">**注意：**内容\n内容**「引用」**内容\n</code>');
    expect(html).not.toContain('\uE000');
  });

  it('preserves valid table cell alignment while stripping invalid align values', async () => {
    const md = [
      '| Item | Score | Note |',
      '| :--- | :---: | ---: |',
      '| A | 100 | ok |',
    ].join('\n');

    const html = await renderMarkdownToSafeHtml(md);
    expect(html).toContain('<th align="left">Item</th>');
    expect(html).toContain('<th align="center">Score</th>');
    expect(html).toContain('<th align="right">Note</th>');
    expect(html).toContain('<td align="left">A</td>');
    expect(html).toContain('<td align="center">100</td>');
    expect(html).toContain('<td align="right">ok</td>');

    const dirty = await sanitizeHtml(
      '<table><tr><th align="CENTER">H</th><td align="justify">J</td><td align="evil">E</td></tr></table>',
    );
    expect(dirty).toContain('<th align="center">H</th>');
    expect(dirty).toContain('<td>J</td>');
    expect(dirty).toContain('<td>E</td>');
  });
});

describe('sanitizeHtml', () => {
  it('preserves 4-space indented HTML and rich web/RSS tags without Markdown code-block mangling', async () => {
    const rawHtml = [
      '<div class="article-body">',
      '    <p>Translated <span>paragraph</span> with <mark>highlight</mark>, H<sub>2</sub>O, and x<sup>2</sup>.</p>',
      '    <details open>',
      '        <summary>More details</summary>',
      '        <p>Nested content</p>',
      '    </details>',
      '    <picture>',
      '        <source srcset="/img/hero.webp 1x, /img/hero@2x.webp 2x" type="image/webp" media="(min-width: 600px)">',
      '        <img src="/img/hero.png" alt="Hero">',
      '    </picture>',
      '</div>',
    ].join('\n');

    const safe = await sanitizeHtml(rawHtml, 'https://blog.example.com/posts/1');

    expect(safe).not.toContain('<pre>');
    expect(safe).not.toContain('<code>');
    expect(safe).toContain('<div>');
    expect(safe).toContain('<span>paragraph</span>');
    expect(safe).toContain('<mark>highlight</mark>');
    expect(safe).toContain('<sub>2</sub>');
    expect(safe).toContain('<sup>2</sup>');
    expect(safe).toContain('<details open="">');
    expect(safe).toContain('<summary>More details</summary>');
    expect(safe).toContain('<picture>');
    expect(safe).toContain(
      'srcset="https://blog.example.com/img/hero.webp 1x, https://blog.example.com/img/hero@2x.webp 2x"',
    );
    expect(safe).toContain('src="https://blog.example.com/img/hero.png"');
    expect(safe).not.toContain('article-body');
  });

  it('strips XSS vectors from raw HTML including script, style, iframe, handlers, and unsafe URLs', async () => {
    const rawHtml = [
      '<style>body { display: none; }</style>',
      '<script>alert(1)</script>',
      '<iframe src="https://evil.example"></iframe>',
      '<div onclick="evil()" onmouseover="bad()">Safe text</div>',
      '<a href="javascript:alert(1)">bad</a>',
      '<a href="vbscript:msgbox(1)">vb</a>',
      '<a href="data:text/html,<script>alert(1)</script>">data</a>',
      '<picture><source srcset="javascript:alert(1) 1x, https://cdn.example.com/ok.webp 2x"></picture>',
      '<code class="language-json bad-class">{}</code>',
    ].join('\n');

    const safe = await sanitizeHtml(rawHtml);

    expect(safe).not.toContain('<style');
    expect(safe).not.toContain('display: none');
    expect(safe).not.toContain('<script');
    expect(safe).not.toContain('<iframe');
    expect(safe).not.toContain('onclick');
    expect(safe).not.toContain('onmouseover');
    expect(safe).not.toContain('javascript:');
    expect(safe).not.toContain('vbscript:');
    expect(safe).not.toContain('data:text/html');
    expect(safe).toContain('<div>Safe text</div>');
    expect(safe).toContain('srcset="https://cdn.example.com/ok.webp 2x"');
    expect(safe).toContain('<code class="language-json">{}</code>');
  });

  it('neutralizes attribute breakout XSS payloads without double-escaping existing entities (P0-1)', async () => {
    const payload =
      '<img src="https://example.com/a.png" alt=\'" onerror="alert(1)\' title="a < b &amp; &quot;ok&quot;">';
    const safe = await sanitizeHtml(payload);

    expect(safe).toContain('src="https://example.com/a.png"');
    expect(safe).toContain('alt="&quot; onerror=&quot;alert(1)"');
    expect(safe).toContain('title="a &lt; b &amp; &quot;ok&quot;"');
    expect(safe).not.toContain('onerror="alert(1)"');
  });

  it('does not crash on leading or stray closing tags (P0-2)', async () => {
    expect(await sanitizeHtml('</p><p>hello</p>')).toBe('<p>hello</p>');
    expect(await sanitizeHtml('</div></span>ok')).toBe('ok');
    expect(await sanitizeHtml('</rss-mcp-root></p><p>safe</p>')).toBe('<p>safe</p>');
  });

  it('preserves comma-containing URLs in srcset while stripping unsafe schemes (P0-5)', async () => {
    const rawHtml = [
      '<picture>',
      '<source srcset="https://example.com/cdn-cgi/image/width=800,quality=80/a.jpg 800w, https://res.cloudinary.com/demo/image/upload/w_400,c_fill/a.jpg 400w, javascript:alert(1) 2x">',
      '<img src="https://example.com/a.jpg" srcset="https://example.com/cdn-cgi/image/width=600,format=auto/a.jpg 600w, https://example.com/fallback.jpg, data:text/html,evil 1x" sizes="(max-width: 600px) 100vw, 600px" alt="pic">',
      '</picture>',
    ].join('');

    const safe = await sanitizeHtml(rawHtml);

    expect(safe).toContain(
      'srcset="https://example.com/cdn-cgi/image/width=800,quality=80/a.jpg 800w, https://res.cloudinary.com/demo/image/upload/w_400,c_fill/a.jpg 400w"',
    );
    expect(safe).toContain(
      'srcset="https://example.com/cdn-cgi/image/width=600,format=auto/a.jpg 600w, https://example.com/fallback.jpg"',
    );
    expect(safe).toContain('sizes="(max-width: 600px) 100vw, 600px"');
    expect(safe).not.toContain('javascript:');
    expect(safe).not.toContain('data:text/html');
  });

  it('allowlists rich typography attributes with strict validation (P1-3)', async () => {
    const rawHtml = [
      '<h2 id="section_1-intro">Intro</h2>',
      '<p id="123-invalid">Bad numeric start id</p>',
      '<div id="valid-box"><span id="bad id">Hi</span><a id="anchor-1" href="https://example.com">Link</a></div>',
      '<ol start="5"><li id="item-5">Five</li></ol>',
      '<ol start="not-a-number"><li>Bad start</li></ol>',
      '<table><tr><th colspan="2" rowspan="1">Head</th><td colspan="101" rowspan="0">Bad spans</td></tr></table>',
    ].join('');

    const safe = await sanitizeHtml(rawHtml);

    expect(safe).toContain('<h2 id="section_1-intro">Intro</h2>');
    expect(safe).toContain('<p>Bad numeric start id</p>');
    expect(safe).toContain('<div id="valid-box"><span>Hi</span><a id="anchor-1" href="https://example.com">Link</a></div>');
    expect(safe).toContain('<ol start="5"><li id="item-5">Five</li></ol>');
    expect(safe).toContain('<ol><li>Bad start</li></ol>');
    expect(safe).toContain('<th colspan="2" rowspan="1">Head</th>');
    expect(safe).toContain('<td>Bad spans</td>');
  });
});

describe('extractSummary', () => {
  it('strips HTML tags, decodes entities, and collapses whitespace', () => {
    const html =
      '<p>Hello &amp; <strong>welcome</strong></p><p>It&#39;s &quot;great&quot;&nbsp;&nbsp;to see &lt;you&gt;.</p>';
    expect(extractSummary(html)).toBe(
      'Hello & welcome It\'s "great" to see <you>.',
    );
  });

  it('strips unclosed <script and <style tags cleanly from trailing HTML', () => {
    expect(extractSummary('<p>Safe intro</p><script>alert("xss")')).toBe('Safe intro');
    expect(extractSummary('<p>Visible</p><style type="text/css">body { display: none;')).toBe(
      'Visible',
    );
  });

  it('truncates cleanly with ellipsis when exceeding maxLength', () => {
    const html = `<p>${'word '.repeat(80)}</p>`;
    const summary = extractSummary(html, 50);
    expect(summary.length).toBeLessThanOrEqual(50);
    expect(summary.endsWith('…')).toBe(true);
  });

  it('is CJK-aware: counts full-width chars as width 2 and prefers natural CJK boundaries', () => {
    const cjk =
      '<p>人工智能正在快速改变软件工程的工作方式。今天的深度分析介绍了三个核心趋势，以及未来几年的落地路径和潜在风险。</p>';
    const summary = extractSummary(cjk, 50);

    // 50 visual columns fits at most 24 CJK chars + ellipsis (instead of 49 CJK chars).
    expect(summary.length).toBeLessThanOrEqual(25);
    expect(summary.endsWith('…')).toBe(true);
    // Should cleanly cut at the sentence boundary "。" (21 CJK chars = width 42 <= 49)
    expect(summary).toBe('人工智能正在快速改变软件工程的工作方式。…');

    // Clause boundary preference when no sentence boundary is in range
    const clauseText =
      '<p>本周更新包含多项重要性能优化，同时修复了安全漏洞并且增强了多端兼容性表现</p>';
    const clauseSummary = extractSummary(clauseText, 40);
    expect(clauseSummary).toBe('本周更新包含多项重要性能优化…');
  });
});

describe('escapeCdata', () => {
  it('splits ]]> sequences safely inside CDATA', () => {
    expect(escapeCdata('before ]]> after')).toBe(
      'before ]]]]><![CDATA[> after',
    );
    expect(escapeCdata('a]]>b]]>c')).toBe(
      'a]]]]><![CDATA[>b]]]]><![CDATA[>c',
    );
  });
});

describe('protocol-relative URL sanitization & UTC resolveGuid', () => {
  it('rejects protocol-relative URLs when baseUrl is omitted, but resolves them when baseUrl is given', async () => {
    const withoutBase = await sanitizeHtml(
      '<p><a href="//evil.example/phish">Click</a><img src="//evil.example/pixel.png" alt="x"></p>',
    );
    expect(withoutBase).not.toContain('evil.example');

    const withBase = await sanitizeHtml(
      '<p><a href="//cdn.example.com/post">Click</a></p>',
      'https://blog.example.com/articles/1',
    );
    expect(withBase).toContain('href="https://cdn.example.com/post"');
  });

  it('normalizes publishedAt to UTC YYYY-MM-DD in resolveGuid', async () => {
    const offsetDate = await resolveGuid({
      title: 'Midnight Release',
      publishedAt: '2026-06-01T23:30:00-05:00', // 2026-06-02T04:30:00Z
    });
    const utcDate = await resolveGuid({
      title: 'Midnight Release',
      publishedAt: '2026-06-02T04:30:00Z',
    });
    expect(offsetDate.guid).toBe(utcDate.guid);
    expect(offsetDate.isPermalink).toBe(false);
  });
});
