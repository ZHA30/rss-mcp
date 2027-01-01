export {
  LANGUAGE_REGEX,
  MAX_CHANNEL_INSTRUCTIONS_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_MAX_ITEMS,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  MAX_TITLE_LENGTH,
  MAX_TTL,
  MIN_MAX_ITEMS,
  MIN_TTL,
  parseTagsInput,
  SLUG_REGEX,
  validateTagsList,
} from '../../src/shared/channel-validation';

/** Returns true only for well-formed absolute http(s) URLs. */
export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}
