import { Marked } from 'marked';
import {
  COMMENT_NODE,
  DOCTYPE_NODE,
  ELEMENT_NODE,
  transform,
  walkSync,
  type ElementNode,
  type Node,
} from 'ultrahtml';
import sanitize from 'ultrahtml/transformers/sanitize';

const marked = new Marked({
  gfm: true,
  breaks: true,
});

const ALLOWED_ELEMENTS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'hr',
  'blockquote',
  'pre',
  'code',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'del',
  's',
  'a',
  'img',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'figure',
  'figcaption',
  'div',
  'span',
  'sub',
  'sup',
  'mark',
  'details',
  'summary',
  'picture',
  'source',
];

const ALLOWED_ATTRIBUTES: Record<string, string[]> = {
  href: ['a'],
  title: ['a', 'img'],
  src: ['img'],
  alt: ['img'],
  width: ['img'],
  height: ['img'],
  srcset: ['source', 'img'],
  sizes: ['img'],
  class: ['code'],
  type: ['source'],
  media: ['source'],
  open: ['details'],
  colspan: ['td', 'th'],
  rowspan: ['td', 'th'],
  align: ['td', 'th'],
  start: ['ol'],
  id: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'div', 'span', 'a'],
};

const ALLOWED_ATTRS_BY_TAG: Record<string, ReadonlySet<string>> = {
  a: new Set(['href', 'title', 'id']),
  img: new Set(['src', 'alt', 'title', 'width', 'height', 'srcset', 'sizes']),
  code: new Set(['class']),
  source: new Set(['srcset', 'type', 'media']),
  details: new Set(['open']),
  td: new Set(['colspan', 'rowspan', 'align']),
  th: new Set(['colspan', 'rowspan', 'align']),
  ol: new Set(['start']),
  h1: new Set(['id']),
  h2: new Set(['id']),
  h3: new Set(['id']),
  h4: new Set(['id']),
  h5: new Set(['id']),
  h6: new Set(['id']),
  p: new Set(['id']),
  li: new Set(['id']),
  div: new Set(['id']),
  span: new Set(['id']),
};

const SAFE_CODE_CLASS_RE = /^language-[a-z0-9_+-]+$/i;
const SAFE_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const SAFE_SRCSET_DESCRIPTOR_RE = /^(?:[1-9]\d*w|(?:\d+(?:\.\d+)?|\.\d+)x)$/i;
const SAFE_TABLE_ALIGN_VALUES = new Set(['left', 'center', 'right']);
const ROOT_WRAPPER_TAG = 'rss-mcp-root';
const ROOT_WRAPPER_STRIP_RE = /<\/?rss-mcp-root\b[^>]*>/gi;

// CJK and full-width punctuation that blocks CommonMark flanking delimiters
// when adjacent to CJK/alphanumeric text (e.g. "**注意：**内容", "内容**「引用」**内容").
const CJK_PUNCT_CLASS =
  '\\u2010-\\u2027\\u2030-\\u205E\\u3001-\\u303F\\uFE30-\\uFE6F\\uFF01-\\uFF0F\\uFF1A-\\uFF20\\uFF3B-\\uFF40\\uFF5B-\\uFF65';
const CJK_OPENING_DELIM_RE = new RegExp(
  `(?<=[\\p{L}\\p{N}])(?<!\\\\)(\\*{1,3}|~~)([${CJK_PUNCT_CLASS}])`,
  'gu',
);
const CJK_CLOSING_DELIM_RE = new RegExp(
  `([${CJK_PUNCT_CLASS}])(?<!\\\\)(\\*{1,3}|~~)(?=[\\p{L}\\p{N}])`,
  'gu',
);
const PROTECTED_CODE_RE =
  /(^|\n)([ ]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ ]{0,3}\3[ \t]*(?=\n|$)|$))|(`+)([\s\S]*?)\4/g;

function pickSentinel(input: string): string {
  for (let code = 0xe000; code <= 0xe0ff; code++) {
    const ch = String.fromCharCode(code);
    if (!input.includes(ch)) return ch;
  }
  return '\uE000';
}

function preprocessCjkEmphasis(md: string): { text: string; sentinel: string | null } {
  // Fast path: skip if no emphasis/strikethrough delimiters exist.
  if (!md.includes('*') && !md.includes('~')) {
    return { text: md, sentinel: null };
  }

  const sentinel = pickSentinel(md);
  let changed = false;

  const transformProse = (segment: string): string => {
    if (!segment.includes('*') && !segment.includes('~')) return segment;
    const next = segment
      .replace(CJK_OPENING_DELIM_RE, `$1${sentinel}$2`)
      .replace(CJK_CLOSING_DELIM_RE, `$1${sentinel}$2`);
    if (next !== segment) changed = true;
    return next;
  };

  let out = '';
  let lastIndex = 0;
  PROTECTED_CODE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROTECTED_CODE_RE.exec(md)) !== null) {
    if (match.index > lastIndex) {
      out += transformProse(md.slice(lastIndex, match.index));
    }
    out += match[0];
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < md.length) {
    out += transformProse(md.slice(lastIndex));
  }

  return { text: out, sentinel: changed ? sentinel : null };
}

function escapeAttrValue(value: string): string {
  return value
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseValidHttpBaseUrl(baseUrl?: string): URL | null {
  if (!baseUrl) return null;
  const trimmed = baseUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function decodeUriEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);?/gi, (match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return !Number.isNaN(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    })
    .replace(/&#([0-9]+);?/g, (match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return !Number.isNaN(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    })
    .replace(/&([a-zA-Z]+);?/g, (match, name: string) => {
      const lower = name.toLowerCase();
      if (lower === 'colon') return ':';
      if (lower === 'tab') return '\t';
      if (lower === 'newline') return '\n';
      const decoded = NAMED_ENTITIES[lower];
      return decoded !== undefined ? decoded : match;
    });
}

function sanitizeUri(
  rawValue: string,
  kind: 'href' | 'src',
  baseUrl: URL | null,
): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  // Decode HTML entities (including numeric entities with optional semicolon)
  // and strip ASCII control chars/whitespace before inspecting the URI scheme
  // to block obfuscated payloads like "&#106;avascript:", "&#x6a;avascript:",
  // "&#106avascript:", "javascript&colon;", or "java\tscript:".
  const decoded = decodeUriEntities(trimmed);
  const compact = decoded.replace(/[\u0000-\u001f\u007f\s]+/g, '');

  if (/^(javascript|vbscript):/i.test(compact)) {
    return null;
  }
  if (/^data:text\/html/i.test(compact)) {
    return null;
  }

  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(compact);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (kind === 'href') {
      if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') {
        return trimmed;
      }
      return null;
    }
    // kind === 'src'
    if (scheme === 'http' || scheme === 'https') {
      return trimmed;
    }
    if (
      scheme === 'data' &&
      /^data:image\/(png|jpe?g|gif|webp|avif|bmp|x-icon);/i.test(compact)
    ) {
      return trimmed;
    }
    return null;
  }

  // Protocol-relative URLs ("//host/path") are ambiguous without a base: reject them.
  if (!baseUrl && /^[\\/]{2}/.test(compact)) {
    return null;
  }

  // Relative URL
  if (baseUrl) {
    try {
      const resolved = new URL(trimmed, baseUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
        return null;
      }
      return resolved.toString();
    } catch {
      return null;
    }
  }

  return trimmed;
}

function unwrapRoot(doc: Node): Node {
  if ('children' in doc && Array.isArray(doc.children)) {
    const first = doc.children[0];
    if (
      first &&
      first.type === ELEMENT_NODE &&
      first.name.toLowerCase() === ROOT_WRAPPER_TAG
    ) {
      doc.children = first.children ?? [];
    }
  }
  return doc;
}

function normalizeAndStripComments(doc: Node): Node {
  const removals: Array<() => void> = [];

  walkSync(doc, (node, parent) => {
    if (node.type === ELEMENT_NODE) {
      node.name = node.name.toLowerCase();
    } else if (
      (node.type === COMMENT_NODE || node.type === DOCTYPE_NODE) &&
      parent &&
      'children' in parent
    ) {
      removals.push(() => {
        parent.children = parent.children.filter((child: Node) => child !== node);
      });
    }
  });

  for (let i = removals.length - 1; i >= 0; i--) {
    removals[i]!();
  }
  return doc;
}

function isAsciiWhitespace(ch: string): boolean {
  return (
    ch === ' ' ||
    ch === '\t' ||
    ch === '\n' ||
    ch === '\r' ||
    ch === '\f'
  );
}

// Parse srcset per HTML Living Standard so URLs containing commas
// (e.g. Cloudflare /cdn-cgi/image/width=800,quality=80/a.jpg or Cloudinary)
// are preserved while still stripping dangerous URI schemes.
function sanitizeSrcset(rawValue: string, baseUrl: URL | null): string | null {
  const safeCandidates: string[] = [];
  const len = rawValue.length;
  let pos = 0;

  while (pos < len) {
    // Skip leading ASCII whitespace and commas.
    while (pos < len && (isAsciiWhitespace(rawValue[pos]!) || rawValue[pos] === ',')) {
      pos++;
    }
    if (pos >= len) break;

    // Collect URL until ASCII whitespace or end of string.
    const urlStart = pos;
    while (pos < len && !isAsciiWhitespace(rawValue[pos]!)) {
      pos++;
    }
    let url = rawValue.slice(urlStart, pos);
    let descriptor = '';

    if (url.endsWith(',')) {
      // Trailing comma(s) terminate the candidate with no descriptor.
      url = url.replace(/,+$/, '');
    } else {
      // Skip whitespace between URL and optional descriptor.
      while (pos < len && isAsciiWhitespace(rawValue[pos]!)) {
        pos++;
      }

      // Collect descriptor until an unparenthesized comma or end of string.
      const descStart = pos;
      let inParens = false;
      while (pos < len) {
        const ch = rawValue[pos]!;
        if (ch === '(') {
          inParens = true;
        } else if (ch === ')') {
          inParens = false;
        } else if (ch === ',' && !inParens) {
          break;
        }
        pos++;
      }
      descriptor = rawValue.slice(descStart, pos).trim();
      if (pos < len && rawValue[pos] === ',') {
        pos++;
      }
    }

    if (!url) continue;
    const safeUrl = sanitizeUri(url, 'src', baseUrl);
    if (safeUrl === null) continue;

    if (!descriptor) {
      safeCandidates.push(safeUrl);
    } else if (SAFE_SRCSET_DESCRIPTOR_RE.test(descriptor)) {
      safeCandidates.push(`${safeUrl} ${descriptor}`);
    }
  }

  return safeCandidates.length > 0 ? safeCandidates.join(', ') : null;
}

function parseBoundedInt(rawValue: string, min: number, max: number): string | null {
  const trimmed = rawValue.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num) || num < min || num > max) return null;
  return String(num);
}

function enforceAttributesAndUrls(baseUrl: URL | null): (doc: Node) => Node {
  return (doc: Node) => {
    walkSync(doc, (node) => {
      if (node.type !== ELEMENT_NODE) return;

      const el = node as ElementNode;
      const allowed = ALLOWED_ATTRS_BY_TAG[el.name];
      const nextAttrs: Record<string, string> = {};

      if (allowed && el.attributes) {
        for (const [rawKey, rawVal] of Object.entries(el.attributes)) {
          const key = rawKey.toLowerCase();
          if (!allowed.has(key)) continue;

          if (el.name === 'a' && key === 'href') {
            const safe = sanitizeUri(rawVal, 'href', baseUrl);
            if (safe !== null) {
              nextAttrs.href = escapeAttrValue(safe);
            }
          } else if (el.name === 'img' && key === 'src') {
            const safe = sanitizeUri(rawVal, 'src', baseUrl);
            if (safe !== null) {
              nextAttrs.src = escapeAttrValue(safe);
            }
          } else if ((el.name === 'source' || el.name === 'img') && key === 'srcset') {
            const safe = sanitizeSrcset(rawVal, baseUrl);
            if (safe !== null) {
              nextAttrs.srcset = escapeAttrValue(safe);
            }
          } else if (el.name === 'code' && key === 'class') {
            const safeClasses = rawVal
              .trim()
              .split(/\s+/)
              .filter((token) => SAFE_CODE_CLASS_RE.test(token));
            if (safeClasses.length > 0) {
              nextAttrs.class = escapeAttrValue(safeClasses.join(' '));
            }
          } else if (
            (el.name === 'td' || el.name === 'th') &&
            (key === 'colspan' || key === 'rowspan')
          ) {
            const safe = parseBoundedInt(rawVal, 1, 100);
            if (safe !== null) {
              nextAttrs[key] = safe;
            }
          } else if ((el.name === 'td' || el.name === 'th') && key === 'align') {
            const normalized = rawVal.trim().toLowerCase();
            if (SAFE_TABLE_ALIGN_VALUES.has(normalized)) {
              nextAttrs.align = normalized;
            }
          } else if (el.name === 'ol' && key === 'start') {
            const safe = parseBoundedInt(rawVal, -1000000, 1000000);
            if (safe !== null) {
              nextAttrs.start = safe;
            }
          } else if (key === 'id') {
            const trimmed = rawVal.trim();
            if (SAFE_ID_RE.test(trimmed)) {
              nextAttrs.id = trimmed;
            }
          } else {
            nextAttrs[key] = escapeAttrValue(rawVal);
          }
        }
      }

      el.attributes = nextAttrs;
    });
    return doc;
  };
}

export async function sanitizeHtml(
  rawHtml: string,
  baseUrl?: string,
): Promise<string> {
  const parsedBaseUrl = parseValidHttpBaseUrl(baseUrl);
  const strippedWrapper = rawHtml.replace(ROOT_WRAPPER_STRIP_RE, '');
  const wrapped = `<${ROOT_WRAPPER_TAG}>${strippedWrapper}</${ROOT_WRAPPER_TAG}>`;

  const safeHtml = await transform(wrapped, [
    unwrapRoot,
    normalizeAndStripComments,
    sanitize({
      allowElements: ALLOWED_ELEMENTS,
      allowAttributes: ALLOWED_ATTRIBUTES,
      allowComponents: false,
      allowCustomElements: false,
      allowComments: false,
    }),
    enforceAttributesAndUrls(parsedBaseUrl),
  ]);

  return safeHtml.trim();
}

export async function renderMarkdownToSafeHtml(
  md: string,
  baseUrl?: string,
): Promise<string> {
  const { text, sentinel } = preprocessCjkEmphasis(md);
  let rawHtml = await marked.parse(text);
  if (sentinel) {
    rawHtml = rawHtml.split(sentinel).join('');
  }
  return sanitizeHtml(rawHtml, baseUrl);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g,
    (match, entity: string) => {
      if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const code = Number.parseInt(entity.slice(2), 16);
        if (!Number.isNaN(code) && code >= 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      if (entity.startsWith('#')) {
        const code = Number.parseInt(entity.slice(1), 10);
        if (!Number.isNaN(code) && code >= 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      const decoded = NAMED_ENTITIES[entity.toLowerCase()];
      return decoded !== undefined ? decoded : match;
    },
  );
}

function charVisualWidth(codePoint: number): number {
  if (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
    (codePoint >= 0x3040 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x20000 && codePoint <= 0x2fffd) ||
    (codePoint >= 0x30000 && codePoint <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function extractSummary(html: string, maxLength = 240): string {
  if (!html || maxLength <= 0) return '';

  // Remove script/style blocks just in case raw HTML is passed directly.
  const withoutScripts = html.replace(
    /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,
    ' ',
  ).replace(/<(script|style)\b[\s\S]*$/i, ' '); // unclosed trailing <script/<style
  // Strip tags, replacing with space to avoid merging adjacent text blocks.
  const stripped = withoutScripts.replace(/<[^>]+>/g, ' ');
  const decoded = decodeHtmlEntities(stripped);
  const collapsed = decoded.replace(/\s+/g, ' ').trim();

  if (!collapsed) return '';

  const chars = Array.from(collapsed);
  const widths = chars.map((ch) => charVisualWidth(ch.codePointAt(0)!));
  const totalWidth = widths.reduce((sum, w) => sum + w, 0);

  if (totalWidth <= maxLength) {
    return collapsed;
  }

  if (maxLength === 1) {
    return '…';
  }

  const budget = maxLength - 1;
  let usedWidth = 0;
  let cutIndex = 0;
  const sentenceMinWidth = Math.floor(budget * 0.5);
  const clauseMinWidth = Math.floor(budget * 0.6);

  let bestSentenceCut = -1;
  let bestClauseCut = -1;
  let bestSpaceCut = -1;

  for (let i = 0; i < chars.length; i++) {
    const w = widths[i]!;
    if (usedWidth + w > budget) break;
    usedWidth += w;
    cutIndex = i + 1;

    const ch = chars[i]!;
    const next = chars[i + 1];

    if (usedWidth >= sentenceMinWidth) {
      if (ch === '。' || ch === '！' || ch === '？') {
        bestSentenceCut = cutIndex;
      } else if (
        (ch === '.' || ch === '!' || ch === '?') &&
        next === ' '
      ) {
        bestSentenceCut = cutIndex;
      }
    }

    if (usedWidth >= clauseMinWidth) {
      if (ch === '；' || ch === '，') {
        // Cut before trailing CJK comma/semicolon so we don't emit "，…"
        bestClauseCut = i;
      } else if (ch === ' ') {
        bestSpaceCut = i;
      }
    }
  }

  const chosenEnd =
    bestSentenceCut !== -1
      ? bestSentenceCut
      : bestClauseCut !== -1
        ? bestClauseCut
        : bestSpaceCut !== -1
          ? bestSpaceCut
          : cutIndex;

  const truncated = chars.slice(0, chosenEnd).join('').trimEnd();
  return `${truncated}…`;
}
