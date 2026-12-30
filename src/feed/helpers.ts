import type { ItemSnapshot } from '../db/types';
import { extractFirstImageUrl, extractSummary } from '../content/markdown';

/** Explicit summary if non-blank, otherwise derived from content_html. */
export function resolveItemSummary(item: ItemSnapshot): string {
  return item.summary !== null && item.summary.trim().length > 0
    ? item.summary
    : extractSummary(item.content_html);
}

/** Explicit image if set, otherwise the first image in content_html. */
export function resolveItemImage(item: ItemSnapshot): string | null | undefined {
  return item.image || extractFirstImageUrl(item.content_html);
}
