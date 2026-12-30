import type { RevisionItem } from './types';
import { formatRevisionActionLocalized, t } from './i18n';

export const MAX_CHANNEL_INSTRUCTIONS = 4000;
export const MAX_GLOBAL_INSTRUCTIONS = 8000;

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return t('time.never');
  const diffMs = Date.now() - Date.parse(iso);
  if (Number.isNaN(diffMs)) return iso;
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return t('time.justNow');
  if (mins < 60) return t('time.minsAgo', { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('time.hoursAgo', { n: hours });
  const days = Math.floor(hours / 24);
  return t('time.daysAgo', { n: days });
}

export function formatDaysRemaining(purgeAfterIso: string | null): string | null {
  if (!purgeAfterIso) return null;
  const remainingMs = Date.parse(purgeAfterIso) - Date.now();
  if (Number.isNaN(remainingMs)) return null;
  const days = Math.max(0, Math.ceil(remainingMs / 86_400_000));
  return days === 0 ? t('time.purgeSoon') : t('time.purgeInDays', { n: days });
}

export function formatDaysUntil(iso: string): string {
  const remainingMs = Date.parse(iso) - Date.now();
  if (Number.isNaN(remainingMs)) return iso;
  if (remainingMs <= 0) return t('time.expired');
  const days = Math.ceil(remainingMs / 86_400_000);
  return t('time.expiresInDays', { n: days });
}

export function formatRevisionAction(action: RevisionItem['action']): string {
  return formatRevisionActionLocalized(action);
}
