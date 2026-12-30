import {
  argbFromHex,
  Blend,
  Hct,
  hexFromArgb,
  MaterialDynamicColors,
  SchemeTonalSpot,
  TonalPalette,
} from '@material/material-color-utilities';
import type { MessageKey } from '../i18n';

export interface SeedPreset {
  /** Fallback display name (zh); prefer t(nameKey) for localized UI. */
  name: string;
  nameKey: MessageKey;
  hex: string;
}

export const DEFAULT_SEED_COLOR = '#1a73e8';

export const SEED_PRESETS: SeedPreset[] = [
  { name: '钴蓝', nameKey: 'theme.presetCobalt', hex: '#1a73e8' },
  { name: '青碧', nameKey: 'theme.presetTeal', hex: '#006a6a' },
  { name: '森绿', nameKey: 'theme.presetForest', hex: '#2e7d32' },
  { name: '琥珀', nameKey: 'theme.presetAmber', hex: '#c65200' },
  { name: '赤陶', nameKey: 'theme.presetCoral', hex: '#b5382a' },
  { name: '石板', nameKey: 'theme.presetSlate', hex: '#475569' },
];

const COLOR_ROLES = [
  ['primary', MaterialDynamicColors.primary],
  ['on-primary', MaterialDynamicColors.onPrimary],
  ['primary-container', MaterialDynamicColors.primaryContainer],
  ['on-primary-container', MaterialDynamicColors.onPrimaryContainer],
  ['secondary', MaterialDynamicColors.secondary],
  ['on-secondary', MaterialDynamicColors.onSecondary],
  ['secondary-container', MaterialDynamicColors.secondaryContainer],
  ['on-secondary-container', MaterialDynamicColors.onSecondaryContainer],
  ['tertiary', MaterialDynamicColors.tertiary],
  ['on-tertiary', MaterialDynamicColors.onTertiary],
  ['tertiary-container', MaterialDynamicColors.tertiaryContainer],
  ['on-tertiary-container', MaterialDynamicColors.onTertiaryContainer],
  ['error', MaterialDynamicColors.error],
  ['on-error', MaterialDynamicColors.onError],
  ['error-container', MaterialDynamicColors.errorContainer],
  ['on-error-container', MaterialDynamicColors.onErrorContainer],
  ['background', MaterialDynamicColors.background],
  ['on-background', MaterialDynamicColors.onBackground],
  ['surface', MaterialDynamicColors.surface],
  ['on-surface', MaterialDynamicColors.onSurface],
  ['surface-variant', MaterialDynamicColors.surfaceVariant],
  ['on-surface-variant', MaterialDynamicColors.onSurfaceVariant],
  ['surface-container-lowest', MaterialDynamicColors.surfaceContainerLowest],
  ['surface-container-low', MaterialDynamicColors.surfaceContainerLow],
  ['surface-container', MaterialDynamicColors.surfaceContainer],
  ['surface-container-high', MaterialDynamicColors.surfaceContainerHigh],
  ['surface-container-highest', MaterialDynamicColors.surfaceContainerHighest],
  ['outline', MaterialDynamicColors.outline],
  ['outline-variant', MaterialDynamicColors.outlineVariant],
  ['inverse-surface', MaterialDynamicColors.inverseSurface],
  ['inverse-on-surface', MaterialDynamicColors.inverseOnSurface],
  ['inverse-primary', MaterialDynamicColors.inversePrimary],
] as const;

export function applyDynamicTheme(seedHex: string, isDark: boolean): void {
  const safeHex = /^#[0-9a-fA-F]{6}$/.test(seedHex) ? seedHex : DEFAULT_SEED_COLOR;
  const seedArgb = argbFromHex(safeHex);
  const source = Hct.fromInt(seedArgb);
  const scheme = new SchemeTonalSpot(source, isDark, 0.0);
  const root = document.documentElement;

  for (const [tokenName, dynamicColor] of COLOR_ROLES) {
    root.style.setProperty(`--md-sys-color-${tokenName}`, hexFromArgb(dynamicColor.getArgb(scheme)));
  }

  // Harmonized semantic status tokens (green / amber / red) that adapt to the seed color
  const statusSeeds = [
    ['active', '#1e8e3e'],
    ['paused', '#c26d00'],
    ['archived', '#b3261e'],
  ] as const;

  for (const [name, baseHex] of statusSeeds) {
    const harmonized = Blend.harmonize(argbFromHex(baseHex), seedArgb);
    const palette = TonalPalette.fromInt(harmonized);
    root.style.setProperty(`--app-status-${name}-bg`, hexFromArgb(palette.tone(isDark ? 30 : 90)));
    root.style.setProperty(`--app-status-${name}-fg`, hexFromArgb(palette.tone(isDark ? 90 : 10)));
    root.style.setProperty(`--app-status-${name}-dot`, hexFromArgb(palette.tone(isDark ? 80 : 40)));
  }

  const primaryHex = hexFromArgb(MaterialDynamicColors.primary.getArgb(scheme));
  const tileBgHex = hexFromArgb(MaterialDynamicColors.primaryContainer.getArgb(scheme));
  const tileStrokeHex = hexFromArgb(MaterialDynamicColors.onPrimaryContainer.getArgb(scheme));

  // Harmonized accent stop for the split RSS | MCP brand emblem
  const accentHct = Hct.from(
    source.hue,
    Math.min(72, Math.max(24, source.chroma)),
    isDark ? 72 : 48,
  );
  root.style.setProperty('--app-badge-rss-accent', hexFromArgb(accentHct.toInt()));
  root.style.setProperty(
    '--app-badge-dot',
    isDark
      ? primaryHex
      : hexFromArgb(MaterialDynamicColors.inversePrimary.getArgb(scheme)),
  );

  // Sync live browser tab favicon with current theme colors on a rounded backing tile
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect x="2" y="2" width="60" height="60" rx="16" fill="${tileBgHex}"/><g transform="translate(6 7) scale(1.52)" stroke="${tileStrokeHex}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></g><g transform="translate(27 27) scale(1.38)" stroke="${primaryHex}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1.4" fill="${primaryHex}"/></g></svg>`;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    document.head.appendChild(link);
  }
  link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
