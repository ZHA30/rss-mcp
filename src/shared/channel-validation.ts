export const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$|^[a-z0-9]{2}$/;
export const LANGUAGE_REGEX = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/;

export const MAX_TITLE_LENGTH = 200;
export const MAX_DESCRIPTION_LENGTH = 1000;
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 64;
export const MAX_CHANNEL_INSTRUCTIONS_LENGTH = 4000;
export const MIN_MAX_ITEMS = 1;
export const MAX_MAX_ITEMS = 500;
export const MIN_TTL = 1;
export const MAX_TTL = 10080;

/** Split comma- or whitespace-separated tag input into non-empty trimmed tags. */
export function parseTagsInput(raw: string): string[] {
  return raw
    .split(/[,，\s]+/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

/** Validate a normalized tag list against server bounds (max 20 tags, each 1..64 chars). */
export function validateTagsList(tags: readonly string[]): 'ok' | 'too_many' | 'invalid_item' {
  if (tags.length > MAX_TAGS) return 'too_many';
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_TAG_LENGTH) {
      return 'invalid_item';
    }
  }
  return 'ok';
}
