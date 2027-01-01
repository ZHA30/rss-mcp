import { describe, expect, it } from 'vitest';
import {
  isSafeHttpUrl,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  parseTagsInput,
  SLUG_REGEX,
  validateTagsList,
} from '../web/src/validation';
import { formatDaysRemaining, formatDaysUntil, formatRelativeTime } from '../web/src/format';
import { getLocale, setLocale, t } from '../web/src/i18n';

describe('web shared validation & formatting utilities', () => {
  it('validates http(s) URLs strictly', () => {
    expect(isSafeHttpUrl('https://example.com/feed')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:8787')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<script>')).toBe(false);
    expect(isSafeHttpUrl('/relative/path')).toBe(false);
    expect(isSafeHttpUrl('')).toBe(false);
    expect(isSafeHttpUrl(null)).toBe(false);
  });

  it('shares SLUG_REGEX and tag parsing/bounds validation', () => {
    expect(SLUG_REGEX.test('ai-news')).toBe(true);
    expect(SLUG_REGEX.test('ab')).toBe(true);
    expect(SLUG_REGEX.test('a')).toBe(false);
    expect(SLUG_REGEX.test('-bad')).toBe(false);
    expect(SLUG_REGEX.test('BadCase')).toBe(false);

    expect(parseTagsInput('ai, daily，engineering  rss')).toEqual([
      'ai',
      'daily',
      'engineering',
      'rss',
    ]);
    expect(parseTagsInput(' , , ')).toEqual([]);

    expect(validateTagsList([])).toBe('ok');
    expect(validateTagsList(Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`))).toBe('ok');
    expect(validateTagsList(Array.from({ length: MAX_TAGS + 1 }, (_, i) => `t${i}`))).toBe(
      'too_many',
    );
    expect(validateTagsList(['a'.repeat(MAX_TAG_LENGTH)])).toBe('ok');
    expect(validateTagsList(['a'.repeat(MAX_TAG_LENGTH + 1)])).toBe('invalid_item');
    expect(validateTagsList(['   '])).toBe('invalid_item');
  });

  it('formats relative timestamps and countdowns across zh/en locales', () => {
    const prev = getLocale();
    try {
      setLocale('en');
      expect(formatRelativeTime(null)).toBe('Never');
      expect(formatRelativeTime(new Date(Date.now() - 10_000).toISOString())).toBe('Just now');
      expect(formatRelativeTime(new Date(Date.now() - 5 * 60_000).toISOString())).toBe('5m ago');
      expect(formatDaysRemaining(null)).toBeNull();
      expect(formatDaysRemaining(new Date(Date.now() + 2 * 86_400_000).toISOString())).toBe(
        'Purges in 2d',
      );
      expect(formatDaysUntil(new Date(Date.now() - 1000).toISOString())).toBe('Expired');
      expect(t('create.errTags', { maxTags: MAX_TAGS, maxLen: MAX_TAG_LENGTH })).toContain('20');

      setLocale('zh');
      expect(formatRelativeTime(null)).toBe('从未发布');
      expect(t('create.errTags', { maxTags: MAX_TAGS, maxLen: MAX_TAG_LENGTH })).toContain('20');
    } finally {
      setLocale(prev);
    }
  });
});
