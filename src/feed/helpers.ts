import type { ItemSnapshot } from '../db/types';
import { extractSummary } from '../content/markdown';

/** Explicit summary if non-blank, otherwise derived from content_html. */
export function resolveItemSummary(item: ItemSnapshot): string {
  return item.summary !== null && item.summary.trim().length > 0
    ? item.summary
    : extractSummary(item.content_html);
}
