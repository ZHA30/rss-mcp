import { LitElement, css, html, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { MdDialog } from '@material/web/dialog/dialog.js';
import type { MdTabs } from '@material/web/tabs/tabs.js';
import type {
  ChannelModel,
  ChannelStatus,
  ItemPreview,
  RevisionItem,
  UpdateChannelPayload,
} from '../types';
import {
  formatDaysRemaining,
  formatRelativeTime,
  formatRevisionAction,
  MAX_CHANNEL_INSTRUCTIONS,
} from '../format';
import { api, type RollbackApiResponse } from '../api';
import { LocaleController, t } from '../i18n';
import {
  isSafeHttpUrl,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  parseTagsInput,
  SLUG_REGEX,
  validateTagsList,
} from '../validation';

@customElement('rss-channel-detail-view')
export class RssChannelDetailView extends LitElement {
  readonly i18n = new LocaleController(this);
  @property({ type: Object }) channel!: ChannelModel;
  @property({ type: Array }) revisions: RevisionItem[] = [];
  @property({ type: Array }) items: ItemPreview[] = [];

  @query('#rollback-dialog') private rollbackDialog!: MdDialog;
  @query('#archive-dialog') private archiveDialog!: MdDialog;
  @query('#delete-dialog') private deleteDialog!: MdDialog;
  @query('#rename-dialog') private renameDialog!: MdDialog;

  @state() private activeTab = 0;
  @state() private itemQuery = '';
  @state() private pendingRollbackTarget: RevisionItem | null = null;
  @state() private rollbackDryRun: RollbackApiResponse | null = null;
  @state() private loadingRollbackPreview = false;
  @state() private rollbackPreviewError = false;
  @state() private expandedGuids: Record<string, boolean> = {};
  @state() private copiedKey = '';
  private rollbackPreviewSeq = 0;
  private copyTimer: number | undefined;

  // Form states
  @state() private editSlug = '';
  @state() private channelTitle = '';
  @state() private description = '';
  @state() private maxItems = '50';
  @state() private language = 'zh-CN';
  @state() private tagsText = '';
  @state() private siteUrl = '';
  @state() private imageUrl = '';
  @state() private ttl = '';
  @state() private instructions = '';
  @state() private errors: Record<string, string> = {};
  @state() private pendingRename: {
    newSlug: string;
    payload: UpdateChannelPayload;
    configChanged: boolean;
  } | null = null;

  private syncedSlug = '';
  private syncedConfigSig = '';
  private syncedFormSnapshot: {
    slug: string;
    title: string;
    description: string;
    max_items: number;
    language: string;
    tags: string[];
    site_url: string | null;
    image_url: string | null;
    ttl: number | null;
    instructions: string | null;
  } | null = null;

  static styles = css`
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    :host {
      display: flex;
      flex-direction: column;
      gap: 20px;
    }

    /* Clean Single-Tier Header */
    .detail-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }

    .header-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      flex: 1 1 240px;
    }

    .back-btn {
      margin-left: -10px;
      flex-shrink: 0;
    }

    h1 {
      margin: 0;
      font: var(--md-sys-typescale-headline-small);
      letter-spacing: -0.02em;
      min-width: 0;
      overflow-wrap: anywhere;
    }

    h1:lang(zh-CN) {
      letter-spacing: 0;
    }

    .header-badges {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .header-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 26px;
      padding: 0 10px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface-variant);
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      font-weight: 500;
      line-height: 1;
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }

    .header-pill.accent {
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      font-weight: 600;
    }

    .header-pill md-icon {
      font-size: 14px;
      width: 14px;
      height: 14px;
    }

    .mini-ring {
      position: relative;
      width: 16px;
      height: 16px;
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .mini-ring::before {
      content: '';
      position: absolute;
      inset: 2px;
      border-radius: 50%;
      border: 2px solid var(--md-sys-color-outline-variant);
      pointer-events: none;
    }

    .mini-ring md-circular-progress {
      --md-circular-progress-size: 16px;
      --md-circular-progress-active-indicator-width: 14;
    }

    .toolbar-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    .header-switch {
      margin-right: 6px;
    }

    .archive-icon-btn {
      --md-icon-button-icon-color: var(--md-sys-color-error);
      --md-icon-button-hover-icon-color: var(--md-sys-color-error);
      --md-icon-button-focus-icon-color: var(--md-sys-color-error);
      --md-icon-button-pressed-icon-color: var(--md-sys-color-error);
      --md-icon-button-hover-state-layer-color: var(--md-sys-color-error);
      --md-icon-button-pressed-state-layer-color: var(--md-sys-color-error);
    }

    .danger-btn {
      --md-filled-button-container-color: var(--md-sys-color-error);
      --md-filled-button-label-text-color: var(--md-sys-color-on-error);
    }

    .banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 12px 16px;
      border-radius: var(--md-sys-shape-corner-medium);
      background: var(--md-sys-color-surface-container);
      color: var(--md-sys-color-on-surface-variant);
      font: var(--md-sys-typescale-body-medium);
    }

    .banner.warn {
      background: var(--md-sys-color-error-container);
      color: var(--md-sys-color-on-error-container);
    }

    .banner.caution {
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
    }

    .banner-left {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    /* Full-width Tabbed Workspace */
    .surface-card {
      border-radius: var(--md-sys-shape-corner-large);
      background: var(--app-card-surface, var(--md-sys-color-surface-container-lowest));
      border: 1px solid var(--md-sys-color-outline-variant);
      overflow: hidden;
    }

    md-primary-tab {
      font-variant-numeric: tabular-nums;
    }

    .tab-panel {
      padding: 20px;
      display: flex;
      flex-direction: column;
      gap: 20px;
    }

    .form-section {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .section-title {
      margin: 0;
      font: var(--md-sys-typescale-title-small);
      color: var(--md-sys-color-on-surface-variant);
    }

    .form-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      align-items: start;
      gap: 14px 16px;
    }

    .full {
      grid-column: 1 / -1;
    }

    md-outlined-text-field {
      width: 100%;
    }

    .mono-field {
      --md-outlined-text-field-input-text-font: var(--md-ref-typeface-mono);
      --md-outlined-text-field-input-text-size: 13px;
      --md-outlined-text-field-input-text-line-height: 22px;
    }

    .mono {
      font-family: var(--md-ref-typeface-mono);
    }

    .form-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding-top: 12px;
      border-top: 1px solid var(--md-sys-color-outline-variant);
    }

    .footer-meta {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .footer-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      height: 40px;
      padding: 0 14px;
      border-radius: var(--md-sys-shape-corner-full);
      border: 1px solid var(--md-sys-color-outline-variant);
      background: var(--md-sys-color-surface-container-low);
      color: var(--md-sys-color-on-surface-variant);
      font-family: var(--md-ref-typeface-mono);
      font-size: 13px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }

    .footer-pill md-icon {
      font-size: 16px;
      width: 16px;
      height: 16px;
    }

    .footer-ring {
      position: relative;
      width: 22px;
      height: 22px;
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .footer-ring::before {
      content: '';
      position: absolute;
      inset: 2px;
      border-radius: 50%;
      border: 2px solid var(--md-sys-color-outline-variant);
      pointer-events: none;
    }

    .footer-ring md-circular-progress {
      --md-circular-progress-size: 22px;
      --md-circular-progress-active-indicator-width: 12;
    }

    .footer-pill.dirty {
      border-color: transparent;
      background: var(--md-sys-color-primary-container);
      color: var(--md-sys-color-on-primary-container);
      font-family: var(--md-ref-typeface-brand);
      font-weight: 600;
    }

    .footer-pill.quota-warn {
      border-color: transparent;
      background: var(--md-sys-color-tertiary-container);
      color: var(--md-sys-color-on-tertiary-container);
      --md-circular-progress-active-indicator-color: var(--md-sys-color-tertiary);
    }

    .footer-pill.quota-danger {
      border-color: transparent;
      background: var(--md-sys-color-error-container);
      color: var(--md-sys-color-on-error-container);
      --md-circular-progress-active-indicator-color: var(--md-sys-color-error);
    }

    .footer-btns {
      margin-left: auto;
      display: flex;
      align-items: center;
      gap: 10px;
    }

    /* Structured Revision Rows */
    .rev-list {
      display: flex;
      flex-direction: column;
    }

    .rev-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 14px 0;
    }

    .rev-row:not(:last-child) {
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
    }

    .rev-main {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
      flex: 1;
    }

    .rev-icon-wrap {
      width: 36px;
      height: 36px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface-variant);
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .rev-row.is-current .rev-icon-wrap {
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
    }

    .rev-icon-wrap md-icon {
      font-size: 18px;
      width: 18px;
      height: 18px;
    }

    .rev-body {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .rev-top {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .rev-ver-pill {
      display: inline-flex;
      align-items: center;
      height: 22px;
      padding: 0 8px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .rev-tag {
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      color: var(--md-sys-color-on-surface-variant);
      font-variant-numeric: tabular-nums;
    }

    .rev-time {
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface-variant);
      font-variant-numeric: tabular-nums;
    }

    .rev-summary {
      font: var(--md-sys-typescale-body-medium);
      color: var(--md-sys-color-on-surface);
    }

    .rev-badges {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .rev-badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 6px;
      font: var(--md-sys-typescale-label-small);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .rev-badge--add {
      background: color-mix(in srgb, #2e7d32 18%, var(--md-sys-color-surface-container-high));
      color: #81c784;
    }

    @media (prefers-color-scheme: light) {
      .rev-badge--add {
        background: color-mix(in srgb, #2e7d32 14%, transparent);
        color: #1b5e20;
      }
    }

    .rev-badge--update {
      background: var(--md-sys-color-primary-container);
      color: var(--md-sys-color-on-primary-container);
    }

    .rev-badge--delete {
      background: var(--md-sys-color-error-container);
      color: var(--md-sys-color-on-error-container);
    }

    .rev-badge--muted {
      background: var(--md-sys-color-surface-container-highest);
      color: var(--md-sys-color-on-surface-variant);
    }

    .rev-titles {
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface-variant);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 100%;
    }

    .rev-status-flow {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface);
    }

    .rev-fields {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .rev-action-slot {
      flex-shrink: 0;
    }

    .rev-action-slot md-outlined-button,
    .rev-action-slot md-filled-tonal-button {
      min-width: 96px;
    }

    /* MD3 Pill Search Bar inside Items Tab (matches Channels Overview) */
    .item-search {
      width: 100%;
      max-width: 360px;
      height: 44px;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 0 4px 0 14px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-surface-container-high);
      transition: background-color 150ms ease;
    }

    .item-search:hover {
      background: var(--md-sys-color-surface-container-highest);
    }

    .item-search:focus-within {
      background: var(--md-sys-color-surface-container-highest);
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: -2px;
    }

    .item-search md-icon.search-leading {
      font-size: 20px;
      width: 20px;
      height: 20px;
      color: var(--md-sys-color-on-surface-variant);
      flex-shrink: 0;
    }

    .item-search input {
      flex: 1;
      min-width: 0;
      height: 100%;
      border: none;
      outline: none;
      background: transparent;
      color: var(--md-sys-color-on-surface);
      font: var(--md-sys-typescale-body-medium);
    }

    .item-search input::placeholder {
      color: var(--md-sys-color-on-surface-variant);
    }

    /* Structured Item Rows (matches Revision & Table rhythm) */
    .item-list {
      display: flex;
      flex-direction: column;
    }

    .item-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 14px 0;
    }

    .item-row:not(:last-child) {
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
    }

    .item-main {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      min-width: 0;
      flex: 1;
    }

    .item-body {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .item-title {
      font: var(--md-sys-typescale-title-medium);
      color: var(--md-sys-color-on-surface);
    }

    .item-summary-btn {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      padding: 0;
      border: none;
      background: transparent;
      text-align: left;
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface-variant);
      line-height: 1.5;
      cursor: pointer;
      border-radius: var(--md-sys-shape-corner-extra-small);
    }

    .item-summary-btn.is-expanded {
      display: block;
      -webkit-line-clamp: unset;
      overflow: visible;
    }

    .item-summary-btn:hover {
      color: var(--md-sys-color-on-surface);
    }

    .item-summary-btn:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: 2px;
    }

    .item-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 8px;
      margin-top: 4px;
      font-size: 12px;
      color: var(--md-sys-color-on-surface-variant);
      font-variant-numeric: tabular-nums;
    }

    .author-time-badge {
      display: inline-flex;
      align-items: stretch;
      border-radius: var(--md-sys-shape-corner-small);
      overflow: hidden;
      border: 1px solid var(--md-sys-color-outline-variant);
      font-size: 11px;
      line-height: 1;
      font-variant-numeric: tabular-nums;
    }

    .at-author {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 8px;
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      font-weight: 600;
    }

    .at-author md-icon {
      font-size: 13px;
      width: 13px;
      height: 13px;
    }

    .at-time {
      display: inline-flex;
      align-items: center;
      padding: 4px 8px;
      background: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface-variant);
    }

    .item-end-actions {
      display: grid;
      grid-template-columns: 40px 40px;
      align-items: center;
      justify-items: center;
      gap: 2px;
      margin-right: -8px;
      flex-shrink: 0;
    }

    .tag-pill {
      padding: 3px 8px;
      border-radius: var(--md-sys-shape-corner-small);
      background: var(--md-sys-color-surface-container-highest);
      color: var(--md-sys-color-on-surface-variant);
      font-size: 11px;
      font-family: var(--md-ref-typeface-mono);
      font-variant-numeric: tabular-nums;
    }

    .rollback-loading {
      display: flex;
      justify-content: center;
      padding: 16px 0;
    }

    .rollback-loading md-circular-progress {
      --md-circular-progress-size: 28px;
    }

    .diff-section {
      margin-top: 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .diff-heading {
      font: var(--md-sys-typescale-label-medium);
      color: var(--md-sys-color-on-surface-variant);
    }

    .diff-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 180px;
      overflow-y: auto;
    }

    .diff-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      border-radius: var(--md-sys-shape-corner-small);
      background: var(--md-sys-color-surface-container);
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface);
    }

    .empty-inline {
      padding: 36px 16px;
      text-align: center;
      color: var(--md-sys-color-on-surface-variant);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }

    @media (max-width: 680px) {
      .form-grid {
        grid-template-columns: 1fr;
      }
      .rev-row {
        flex-direction: column;
        align-items: flex-start;
      }
      .rev-action-slot {
        align-self: flex-end;
      }
    }

    @media (max-width: 600px) {
      md-primary-tab {
        --md-primary-tab-container-height: 44px;
        font-size: 12px;
        padding: 0 8px;
      }
    }
  `;

  private computeConfigSig(ch: ChannelModel): string {
    return JSON.stringify({
      title: ch.title,
      description: ch.description,
      max_items: ch.max_items,
      language: ch.language,
      tags: ch.tags,
      site_url: ch.site_url,
      image_url: ch.image_url,
      ttl: ch.ttl,
      instructions: ch.instructions,
    });
  }

  private currentNormalizedForm() {
    const normalizedTags = parseTagsInput(this.tagsText);
    const currentTtl = this.ttl.trim() === '' ? null : Number(this.ttl.trim());
    return {
      slug: this.editSlug.trim().toLowerCase(),
      title: this.channelTitle.trim(),
      description: this.description.trim(),
      max_items: Number(this.maxItems),
      language: this.language.trim(),
      tags: normalizedTags,
      site_url: this.siteUrl.trim() || null,
      image_url: this.imageUrl.trim() || null,
      ttl: currentTtl,
      instructions: this.instructions.trim() || null,
    };
  }

  private matchesSnapshot(
    form: ReturnType<RssChannelDetailView['currentNormalizedForm']>,
    snap: NonNullable<RssChannelDetailView['syncedFormSnapshot']>,
  ): boolean {
    return (
      form.slug === snap.slug &&
      form.title === snap.title &&
      form.description === snap.description &&
      form.max_items === snap.max_items &&
      form.language === snap.language &&
      JSON.stringify(form.tags) === JSON.stringify(snap.tags) &&
      form.site_url === snap.site_url &&
      form.image_url === snap.image_url &&
      form.ttl === snap.ttl &&
      form.instructions === snap.instructions
    );
  }

  private isConfigChanged(): boolean {
    if (!this.channel) return false;
    const form = this.currentNormalizedForm();
    return (
      form.title !== this.channel.title ||
      form.description !== this.channel.description ||
      form.max_items !== this.channel.max_items ||
      form.language !== this.channel.language ||
      JSON.stringify(form.tags) !== JSON.stringify(this.channel.tags) ||
      form.site_url !== this.channel.site_url ||
      form.image_url !== this.channel.image_url ||
      form.ttl !== this.channel.ttl ||
      form.instructions !== (this.channel.instructions?.trim() || null)
    );
  }

  public get isDirty(): boolean {
    if (!this.channel) return false;
    return (
      this.editSlug.trim().toLowerCase() !== this.channel.slug ||
      this.isConfigChanged()
    );
  }

  protected willUpdate(changed: PropertyValues<this>) {
    if (changed.has('channel') && this.channel) {
      const nextSig = this.computeConfigSig(this.channel);
      if (this.channel.slug !== this.syncedSlug || !this.syncedFormSnapshot) {
        this.syncFormFromChannel();
        this.syncedSlug = this.channel.slug;
        this.syncedConfigSig = nextSig;
      } else if (nextSig !== this.syncedConfigSig) {
        const form = this.currentNormalizedForm();
        const userEditedLocally = !this.matchesSnapshot(form, this.syncedFormSnapshot);
        const incomingSnap = {
          slug: this.channel.slug,
          title: this.channel.title,
          description: this.channel.description,
          max_items: this.channel.max_items,
          language: this.channel.language,
          tags: this.channel.tags,
          site_url: this.channel.site_url,
          image_url: this.channel.image_url,
          ttl: this.channel.ttl,
          instructions: this.channel.instructions?.trim() || null,
        };
        if (!userEditedLocally || this.matchesSnapshot(form, incomingSnap)) {
          this.syncFormFromChannel();
          this.syncedConfigSig = nextSig;
        }
      }
    }
  }

  private syncFormFromChannel() {
    this.editSlug = this.channel.slug;
    this.channelTitle = this.channel.title;
    this.description = this.channel.description;
    this.maxItems = String(this.channel.max_items);
    this.language = this.channel.language;
    this.tagsText = this.channel.tags.join(', ');
    this.siteUrl = this.channel.site_url ?? '';
    this.imageUrl = this.channel.image_url ?? '';
    this.ttl = this.channel.ttl !== null ? String(this.channel.ttl) : '';
    this.instructions = this.channel.instructions ?? '';
    this.errors = {};
    this.pendingRename = null;
    this.syncedFormSnapshot = {
      slug: this.channel.slug,
      title: this.channel.title,
      description: this.channel.description,
      max_items: this.channel.max_items,
      language: this.channel.language,
      tags: [...this.channel.tags],
      site_url: this.channel.site_url,
      image_url: this.channel.image_url,
      ttl: this.channel.ttl,
      instructions: this.channel.instructions?.trim() || null,
    };
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('keydown', this.handleKeydown);
  }

  disconnectedCallback() {
    window.removeEventListener('keydown', this.handleKeydown);
    if (this.copyTimer) window.clearTimeout(this.copyTimer);
    this.copyTimer = undefined;
    super.disconnectedCallback();
  }

  private handleKeydown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      if (this.activeTab === 0 || this.activeTab === 1) {
        e.preventDefault();
        if (this.channel && this.channel.status !== 'archived' && this.isDirty) {
          void this.handleSaveConfig();
        }
      }
    }
  };

  private toggleSummary(guid: string) {
    this.expandedGuids = {
      ...this.expandedGuids,
      [guid]: !this.expandedGuids[guid],
    };
  }

  private emitCopy(label: string, text: string, key?: string) {
    if (key) {
      this.copiedKey = key;
      if (this.copyTimer) window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => {
        if (this.copiedKey === key) this.copiedKey = '';
      }, 1500);
    }
    this.dispatchEvent(
      new CustomEvent('copy-text', {
        detail: { label, text },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private emitStatusChange(status: ChannelStatus, sw?: { selected: boolean }) {
    this.dispatchEvent(
      new CustomEvent('change-channel-status', {
        detail: {
          slug: this.channel.slug,
          status,
          // Called by the host once the request settles; re-sync the switch on failure.
          onSettled: (ok: boolean) => {
            if (!ok && sw) sw.selected = this.channel.status === 'active';
          },
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async handleSaveConfig() {
    const errs: Record<string, string> = {};
    const nextSlug = this.editSlug.trim().toLowerCase();
    const title = this.channelTitle.trim();
    const description = this.description.trim();
    const maxItemsNum = Number(this.maxItems);
    const language = this.language.trim();
    const trimmedInst = this.instructions.trim();

    if (!SLUG_REGEX.test(nextSlug)) errs.slug = t('create.errSlug');
    if (!title || title.length > 200) errs.title = t('create.errTitle');
    if (!description || description.length > 1000) errs.description = t('create.errDesc');
    if (!Number.isInteger(maxItemsNum) || maxItemsNum < 1 || maxItemsNum > 500) {
      errs.maxItems = t('create.errMaxItems');
    }
    if (language.length < 2 || language.length > 32) errs.language = t('create.errLang');
    if (this.siteUrl.trim() && !isSafeHttpUrl(this.siteUrl.trim())) errs.siteUrl = t('create.errUrl');
    if (this.imageUrl.trim() && !isSafeHttpUrl(this.imageUrl.trim())) errs.imageUrl = t('create.errUrl');

    let ttlNum: number | null = null;
    if (this.ttl.trim()) {
      const parsed = Number(this.ttl.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10080) {
        errs.ttl = t('create.errTtl');
      } else {
        ttlNum = parsed;
      }
    }
    if (trimmedInst.length > MAX_CHANNEL_INSTRUCTIONS) {
      errs.instructions = t('create.errInstructions', { max: MAX_CHANNEL_INSTRUCTIONS });
    }

    const tags = parseTagsInput(this.tagsText);
    if (validateTagsList(tags) !== 'ok') {
      errs.tags = t('create.errTags', { maxTags: MAX_TAGS, maxLen: MAX_TAG_LENGTH });
    }

    this.errors = errs;
    if (Object.keys(errs).length > 0) {
      if (errs.instructions && Object.keys(errs).length === 1) {
        this.activeTab = 1;
      } else if (!errs.instructions && this.activeTab === 1) {
        this.activeTab = 0;
      }
      await this.updateComplete;
      const firstInvalid = this.renderRoot.querySelector<HTMLElement>(
        'md-outlined-text-field[error]',
      );
      firstInvalid?.focus();
      return;
    }

    const payload: UpdateChannelPayload = {
      title,
      description,
      max_items: maxItemsNum,
      language,
      tags,
      site_url: this.siteUrl.trim() || null,
      image_url: this.imageUrl.trim() || null,
      ttl: ttlNum,
      instructions: trimmedInst || null,
    };

    const slugChanged = nextSlug !== this.channel.slug;
    if (slugChanged) {
      this.pendingRename = {
        newSlug: nextSlug,
        payload,
        configChanged: this.isConfigChanged(),
      };
      this.renameDialog?.show();
      return;
    }

    this.dispatchEvent(
      new CustomEvent('update-channel', {
        detail: { slug: this.channel.slug, payload },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private confirmRename() {
    const pending = this.pendingRename;
    if (!pending) return;
    this.renameDialog?.close();
    this.pendingRename = null;
    this.dispatchEvent(
      new CustomEvent('update-channel', {
        detail: {
          slug: this.channel.slug,
          payload: pending.payload,
          newSlug: pending.newSlug,
          configChanged: pending.configChanged,
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async openRollbackPreview(rev: RevisionItem) {
    const seq = ++this.rollbackPreviewSeq;
    this.pendingRollbackTarget = rev;
    this.rollbackDryRun = null;
    this.rollbackPreviewError = false;
    this.loadingRollbackPreview = true;
    this.rollbackDialog?.show();
    try {
      const res = await api.rollbackChannel(this.channel.slug, rev.version, true);
      if (seq !== this.rollbackPreviewSeq) return;
      this.rollbackDryRun = res;
    } catch {
      if (seq !== this.rollbackPreviewSeq) return;
      this.rollbackDryRun = null;
      this.rollbackPreviewError = true;
    } finally {
      if (seq === this.rollbackPreviewSeq) this.loadingRollbackPreview = false;
    }
  }

  private confirmRollback() {
    if (!this.pendingRollbackTarget) return;
    this.dispatchEvent(
      new CustomEvent('rollback-channel', {
        detail: {
          slug: this.channel.slug,
          targetVersion: this.pendingRollbackTarget.version,
        },
        bubbles: true,
        composed: true,
      }),
    );
    this.rollbackPreviewSeq++;
    this.pendingRollbackTarget = null;
    this.rollbackDialog?.close();
  }

  private formatDuration(sec: number) {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${mins}:${String(rem).padStart(2, '0')}`;
  }

  private renderFormFooter(isArchived: boolean, showInstructionsMeta = false) {
    const instLen = this.instructions.trim().length;
    const instRatio = Math.min(1, instLen / MAX_CHANNEL_INSTRUCTIONS);
    return html`
      <div class="form-footer">
        <div class="footer-meta">
          ${showInstructionsMeta
            ? html`
                ${this.channel.instructions_hash
                  ? html`
                      <span class="footer-pill" title=${t('detail.instructionsHashTitle')}>
                        <md-icon aria-hidden="true">tag</md-icon>
                        ${this.channel.instructions_hash}
                      </span>
                    `
                  : null}
                <span class="footer-pill ${instRatio > 0.95 ? 'quota-danger' : instRatio > 0.85 ? 'quota-warn' : ''}">
                  <span class="footer-ring">
                    <md-circular-progress
                      aria-label=${t('detail.instructionsQuotaAria', { used: instLen, max: MAX_CHANNEL_INSTRUCTIONS })}
                      value=${instRatio}
                    ></md-circular-progress>
                  </span>
                  <span>${instLen} / ${MAX_CHANNEL_INSTRUCTIONS}</span>
                </span>
              `
            : null}
          ${this.isDirty && !isArchived
            ? html`<span class="footer-pill dirty">${t('common.unsaved')}</span>`
            : null}
        </div>
        <div class="footer-btns">
          <md-outlined-button
            ?disabled=${isArchived || !this.isDirty}
            @click=${this.syncFormFromChannel}
          >
            <md-icon slot="icon" aria-hidden="true">undo</md-icon>
            ${t('common.restore')}
          </md-outlined-button>
          <md-filled-button
            ?disabled=${isArchived || !this.isDirty}
            @click=${() => void this.handleSaveConfig()}
          >
            <md-icon slot="icon" aria-hidden="true">save</md-icon>
            ${t('common.save')}
          </md-filled-button>
        </div>
      </div>
    `;
  }

  private formatStatusLabel(status: ChannelStatus): string {
    if (status === 'active') return t('channels.filterActive');
    if (status === 'paused') return t('channels.filterPaused');
    return t('channels.filterArchived');
  }

  private formatChannelField(field: string): string {
    const keyMap: Record<string, Parameters<typeof t>[0]> = {
      title: 'rev.field.title',
      description: 'rev.field.description',
      tags: 'rev.field.tags',
      site_url: 'rev.field.site_url',
      image_url: 'rev.field.image_url',
      ttl: 'rev.field.ttl',
      instructions: 'rev.field.instructions',
      language: 'rev.field.language',
      max_items: 'rev.field.max_items',
      status: 'rev.field.status',
    };
    const key = keyMap[field];
    return key ? t(key) : field;
  }

  private renderItemCountBadges(counts: NonNullable<RevisionItem['item_counts']>) {
    const badges = [];
    if (counts.inserted > 0) {
      badges.push(
        html`<span class="rev-badge rev-badge--add">${t('rev.inserted', { n: counts.inserted })}</span>`,
      );
    }
    if (counts.updated > 0) {
      badges.push(
        html`<span class="rev-badge rev-badge--update">${t('rev.updated', { n: counts.updated })}</span>`,
      );
    }
    if (counts.deleted > 0) {
      badges.push(
        html`<span class="rev-badge rev-badge--delete">${t('rev.deleted', { n: counts.deleted })}</span>`,
      );
    }
    if (counts.pruned > 0) {
      badges.push(
        html`<span class="rev-badge rev-badge--muted">${t('rev.pruned', { n: counts.pruned })}</span>`,
      );
    }
    return badges;
  }

  private renderTitlePreview(rev: RevisionItem) {
    const titles = rev.item_titles;
    if (!titles || titles.length === 0) return null;
    const c = rev.item_counts;
    const total = c ? c.inserted + c.updated + c.deleted + c.pruned : titles.length;
    const formatted = titles.map((title) => `「${title}」`).join(' · ');
    const remaining = total - titles.length;
    return html`
      <div class="rev-titles">
        ${formatted}${remaining > 0 ? ` ${t('rev.moreItems', { n: remaining })}` : ''}
      </div>
    `;
  }

  private renderRevisionSummary(rev: RevisionItem) {
    if (rev.action === 'create_channel') {
      return html`<div class="rev-summary">${t('rev.created')}</div>`;
    }

    if (rev.action === 'set_status' && rev.status_change) {
      return html`
        <div class="rev-status-flow">
          <span class="rev-badge rev-badge--muted">
            ${this.formatStatusLabel(rev.status_change.from)}
          </span>
          <span aria-hidden="true">→</span>
          <span class="rev-badge rev-badge--update">
            ${this.formatStatusLabel(rev.status_change.to)}
          </span>
        </div>
      `;
    }

    if (rev.action === 'update_channel' && rev.channel_fields?.length) {
      const visibleFields = rev.channel_fields.filter(
        (f) => f !== 'previous_status' && f !== 'archived_at',
      );
      return html`
        <div class="rev-badges">
          ${visibleFields.map((f) => html`<span class="tag-pill">${this.formatChannelField(f)}</span>`)}
          ${rev.item_counts?.pruned
            ? html`<span class="rev-badge rev-badge--muted">
                ${t('rev.pruned', { n: rev.item_counts.pruned })}
              </span>`
            : null}
        </div>
      `;
    }

    if (rev.action === 'update_channel' && rev.renamed_from && rev.renamed_to) {
      return html`
        <div class="rev-badges">
          <span class="rev-badge rev-badge--update mono">
            ${t('rev.renamedTo', { from: rev.renamed_from, to: rev.renamed_to })}
          </span>
        </div>
      `;
    }

    if (rev.action === 'publish_items' || rev.action === 'delete_item') {
      if (rev.item_counts) {
        return html`
          <div class="rev-badges">${this.renderItemCountBadges(rev.item_counts)}</div>
          ${this.renderTitlePreview(rev)}
        `;
      }
    }

    if (rev.action === 'rollback') {
      const hasBadges =
        rev.item_counts &&
        rev.item_counts.inserted +
          rev.item_counts.updated +
          rev.item_counts.deleted +
          rev.item_counts.pruned >
          0;
      return html`
        <div class="rev-badges">
          ${rev.rolled_back_to !== undefined
            ? html`<span class="rev-badge rev-badge--update">
                ${t('rev.rolledBackTo', { version: rev.rolled_back_to })}
              </span>`
            : null}
          ${hasBadges && rev.item_counts ? this.renderItemCountBadges(rev.item_counts) : null}
        </div>
        ${this.renderTitlePreview(rev)}
      `;
    }

    return html`<div class="rev-summary">${rev.summary}</div>`;
  }

  render() {
    const isArchived = this.channel.status === 'archived';
    const shrinkPruneCount =
      Number.isInteger(Number(this.maxItems)) && Number(this.maxItems) > 0
        ? Math.max(0, this.channel.item_count - Number(this.maxItems))
        : 0;

    const q = this.itemQuery.trim().toLowerCase();
    const filteredItems = q
      ? this.items.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            item.summary.toLowerCase().includes(q) ||
            (item.link ?? '').toLowerCase().includes(q),
        )
      : this.items;

    const rollbackDryRun = this.rollbackDryRun;
    const capRatio = Math.min(1, this.channel.item_count / Math.max(1, this.channel.max_items));

    return html`
      <div class="detail-header">
        <div class="header-left">
          <md-icon-button
            class="back-btn"
            aria-label=${t('detail.back')}
            title=${t('detail.back')}
            @click=${() =>
              this.dispatchEvent(
                new CustomEvent('back-to-channels', { bubbles: true, composed: true }),
              )}
          >
            <md-icon aria-hidden="true">arrow_back</md-icon>
          </md-icon-button>

          <h1>${this.channel.title}</h1>
          <div class="header-badges">
            <span class="header-pill accent">${this.channel.version}</span>
            <span class="header-pill">
              <span class="mini-ring">
                <md-circular-progress
                  aria-label="${this.channel.item_count} / ${this.channel.max_items}"
                  value=${capRatio}
                ></md-circular-progress>
              </span>
              <span>${this.channel.item_count} / ${this.channel.max_items}</span>
            </span>
            <span class="header-pill">
              <md-icon aria-hidden="true">schedule</md-icon>
              <span>${isArchived ? '-' : formatRelativeTime(this.channel.last_published_at)}</span>
            </span>
          </div>
        </div>

        ${!isArchived
          ? html`
              <div class="toolbar-actions">
                <md-switch
                  class="header-switch"
                  icons
                  show-only-selected-icon
                  aria-label=${this.channel.title}
                  title=${this.channel.status === 'active'
                    ? t('channels.switchActiveTitle')
                    : t('channels.switchPausedTitle')}
                  ?selected=${this.channel.status === 'active'}
                  @change=${(e: Event) => {
                    const sw = e.target as HTMLInputElement & { selected: boolean };
                    this.emitStatusChange(sw.selected ? 'active' : 'paused', sw);
                  }}
                ></md-switch>
                <md-icon-button
                  aria-label=${t('channels.copyRss')}
                  title=${t('channels.copyRss')}
                  @click=${() => this.emitCopy('RSS', this.channel.feed_url, 'rss')}
                >
                  <md-icon aria-hidden="true">${this.copiedKey === 'rss' ? 'check' : 'rss_feed'}</md-icon>
                </md-icon-button>
                <md-icon-button
                  class="archive-icon-btn"
                  aria-label=${t('channels.archiveChannel')}
                  title=${t('channels.archiveChannel')}
                  @click=${() => this.archiveDialog?.show()}
                >
                  <md-icon aria-hidden="true">archive</md-icon>
                </md-icon-button>
              </div>
            `
          : null}
      </div>

      ${isArchived
        ? html`
            <div class="banner warn">
              <div class="banner-left">
                <md-icon aria-hidden="true">schedule</md-icon>
                <span>
                  ${t('detail.archivedBanner', {
                    remaining: formatDaysRemaining(this.channel.purge_after) ?? '7d',
                  })}
                </span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                <md-filled-tonal-button
                  @click=${() =>
                    this.dispatchEvent(
                      new CustomEvent('unarchive-channel', {
                        detail: { slug: this.channel.slug },
                        bubbles: true,
                        composed: true,
                      }),
                    )}
                >
                  ${t('common.unarchive')}
                </md-filled-tonal-button>
                <md-icon-button
                  class="archive-icon-btn"
                  aria-label=${t('channels.deleteChannel')}
                  title=${t('channels.deleteChannel')}
                  @click=${() => this.deleteDialog?.show()}
                >
                  <md-icon aria-hidden="true">delete_forever</md-icon>
                </md-icon-button>
              </div>
            </div>
          `
        : null}

      <!-- Main Tabbed Card -->
      <div class="surface-card">
          <md-tabs
            .activeTabIndex=${this.activeTab}
            @change=${(e: Event) => {
              this.activeTab = (e.target as MdTabs).activeTabIndex;
            }}
          >
            <md-primary-tab id="tab-config" aria-controls="panel-config">
              <md-icon slot="icon" aria-hidden="true">tune</md-icon>
              ${t('detail.tabConfig')}
            </md-primary-tab>
            <md-primary-tab id="tab-instructions" aria-controls="panel-instructions">
              <md-icon slot="icon" aria-hidden="true">description</md-icon>
              ${t('detail.tabInstructions')}
            </md-primary-tab>
            <md-primary-tab id="tab-revisions" aria-controls="panel-revisions">
              <md-icon slot="icon" aria-hidden="true">history</md-icon>
              ${t('detail.tabRevisions', { count: this.revisions.length })}
            </md-primary-tab>
            <md-primary-tab id="tab-items" aria-controls="panel-items">
              <md-icon slot="icon" aria-hidden="true">article</md-icon>
              ${t('detail.tabItems', { count: this.channel.item_count })}
            </md-primary-tab>
          </md-tabs>
          <md-divider></md-divider>

          ${this.activeTab === 0
            ? html`
                <div
                  class="tab-panel"
                  role="tabpanel"
                  id="panel-config"
                  aria-labelledby="tab-config"
                >
                  ${shrinkPruneCount > 0 && !isArchived
                    ? html`
                        <div class="banner caution">
                          <div class="banner-left">
                            <md-icon aria-hidden="true">info</md-icon>
                            <span>${t('detail.pruneBanner', { count: shrinkPruneCount })}</span>
                          </div>
                        </div>
                      `
                    : null}

                  <div class="form-section">
                    <h2 class="section-title">${t('detail.sectionBasic')}</h2>
                    <div class="form-grid">
                      <md-outlined-text-field
                        class="full"
                        label=${t('create.title')}
                        ?required=${true}
                        .value=${this.channelTitle}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.title)}
                        .errorText=${this.errors.title ?? ''}
                        @input=${(e: Event) =>
                          (this.channelTitle = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        class="mono-field"
                        label=${t('create.slug')}
                        ?required=${true}
                        .value=${this.editSlug}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.slug)}
                        .errorText=${this.errors.slug ?? ''}
                        @input=${(e: Event) =>
                          (this.editSlug = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        label=${t('create.language')}
                        ?required=${true}
                        .value=${this.language}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.language)}
                        .errorText=${this.errors.language ?? ''}
                        @input=${(e: Event) =>
                          (this.language = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        class="full"
                        label=${t('create.description')}
                        type="textarea"
                        rows="2"
                        ?required=${true}
                        .value=${this.description}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.description)}
                        .errorText=${this.errors.description ?? ''}
                        @input=${(e: Event) =>
                          (this.description = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        class="full"
                        label=${t('create.tags')}
                        .value=${this.tagsText}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.tags)}
                        .errorText=${this.errors.tags ?? ''}
                        @input=${(e: Event) =>
                          (this.tagsText = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>
                    </div>
                  </div>

                  <md-divider></md-divider>

                  <div class="form-section">
                    <h2 class="section-title">${t('detail.sectionRetention')}</h2>
                    <div class="form-grid">
                      <md-outlined-text-field
                        label=${t('create.maxItems')}
                        type="number"
                        ?required=${true}
                        .value=${this.maxItems}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.maxItems)}
                        .errorText=${this.errors.maxItems ?? ''}
                        @input=${(e: Event) =>
                          (this.maxItems = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        label=${t('create.ttl')}
                        type="number"
                        .value=${this.ttl}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.ttl)}
                        .errorText=${this.errors.ttl ?? ''}
                        @input=${(e: Event) => (this.ttl = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        label=${t('create.siteUrl')}
                        .value=${this.siteUrl}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.siteUrl)}
                        .errorText=${this.errors.siteUrl ?? ''}
                        @input=${(e: Event) =>
                          (this.siteUrl = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>

                      <md-outlined-text-field
                        label=${t('create.imageUrl')}
                        .value=${this.imageUrl}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.imageUrl)}
                        .errorText=${this.errors.imageUrl ?? ''}
                        @input=${(e: Event) =>
                          (this.imageUrl = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>
                    </div>
                  </div>

                  ${this.renderFormFooter(isArchived)}
                </div>
              `
            : this.activeTab === 1
              ? html`
                  <div
                    class="tab-panel"
                    role="tabpanel"
                    id="panel-instructions"
                    aria-labelledby="tab-instructions"
                  >
                    <div class="form-section">
                      <md-outlined-text-field
                        class="mono-field"
                        label=${t('create.instructions')}
                        type="textarea"
                        rows="12"
                        .value=${this.instructions}
                        ?disabled=${isArchived}
                        ?error=${Boolean(this.errors.instructions)}
                        .errorText=${this.errors.instructions ?? ''}
                        @input=${(e: Event) =>
                          (this.instructions = (e.target as HTMLInputElement).value)}
                      ></md-outlined-text-field>
                    </div>

                    ${this.renderFormFooter(isArchived, true)}
                  </div>
                `
              : this.activeTab === 2
                ? html`
                    <div
                      class="tab-panel"
                      role="tabpanel"
                      id="panel-revisions"
                      aria-labelledby="tab-revisions"
                    >
                      ${this.revisions.length === 0
                        ? html`
                            <div class="empty-inline">
                              <md-icon aria-hidden="true">history</md-icon>
                              <span>${t('detail.noRevisions')}</span>
                            </div>
                          `
                        : html`
                            <div class="rev-list" role="list">
                              ${this.revisions.map((rev) => {
                                const isCurrent = rev.version === this.channel.version;
                                return html`
                                  <div
                                    class="rev-row ${isCurrent ? 'is-current' : ''}"
                                    role="listitem"
                                  >
                                    <div class="rev-main">
                                      <span class="rev-icon-wrap" aria-hidden="true">
                                        <md-icon>
                                          ${rev.action === 'rollback'
                                            ? 'settings_backup_restore'
                                            : rev.action === 'publish_items'
                                              ? 'publish'
                                              : rev.action === 'set_status'
                                                ? 'toggle_on'
                                                : 'edit_note'}
                                        </md-icon>
                                      </span>
                                      <div class="rev-body">
                                        <div class="rev-top">
                                          <span class="rev-ver-pill">${rev.version}</span>
                                          <span class="tag-pill">
                                            ${formatRevisionAction(rev.action)}
                                          </span>
                                          <span class="rev-time">
                                            ${formatRelativeTime(rev.created_at)}
                                          </span>
                                        </div>
                                        ${this.renderRevisionSummary(rev)}
                                      </div>
                                    </div>

                                    <div class="rev-action-slot">
                                      ${isCurrent
                                        ? html`
                                            <md-filled-tonal-button disabled>
                                              ${t('detail.currentVersion')}
                                            </md-filled-tonal-button>
                                          `
                                        : html`
                                            <md-outlined-button
                                              ?disabled=${isArchived}
                                              @click=${() => this.openRollbackPreview(rev)}
                                            >
                                              ${t('common.rollback')}
                                            </md-outlined-button>
                                          `}
                                    </div>
                                  </div>
                                `;
                              })}
                            </div>
                          `}
                    </div>
                  `
                : html`
                    <div
                      class="tab-panel"
                      role="tabpanel"
                      id="panel-items"
                      aria-labelledby="tab-items"
                    >
                      <div class="item-search" role="search">
                        <md-icon class="search-leading" aria-hidden="true">search</md-icon>
                        <input
                          type="search"
                          placeholder=${t('detail.searchItems')}
                          aria-label=${t('detail.searchItems')}
                          .value=${this.itemQuery}
                          @keydown=${(e: KeyboardEvent) => {
                            if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
                          }}
                          @input=${(e: Event) =>
                            (this.itemQuery = (e.target as HTMLInputElement).value)}
                        />
                        ${this.itemQuery
                          ? html`
                              <md-icon-button
                                aria-label=${t('channels.clearSearch')}
                                title=${t('channels.clearSearch')}
                                @click=${() => (this.itemQuery = '')}
                              >
                                <md-icon aria-hidden="true">close</md-icon>
                              </md-icon-button>
                            `
                          : null}
                      </div>

                      ${filteredItems.length === 0
                        ? html`
                            <div class="empty-inline">
                              <md-icon aria-hidden="true">inbox</md-icon>
                              <span>
                                ${this.itemQuery
                                  ? t('detail.noMatchedItems')
                                  : t('detail.noItems')}
                              </span>
                            </div>
                          `
                        : html`
                            <div class="item-list" role="list">
                              ${filteredItems.map(
                                (item) => html`
                                  <div class="item-row" role="listitem">
                                    <div class="item-main">
                                      <span class="rev-icon-wrap" aria-hidden="true">
                                        <md-icon>
                                          ${item.enclosure
                                            ? 'podcasts'
                                            : item.content_format === 'html'
                                              ? 'code'
                                              : 'description'}
                                        </md-icon>
                                      </span>
                                      <div class="item-body">
                                        <div class="item-title">${item.title}</div>
                                        ${item.summary
                                          ? html`
                                              <button
                                                type="button"
                                                class="item-summary-btn ${this.expandedGuids[item.guid] ? 'is-expanded' : ''}"
                                                aria-expanded=${String(Boolean(this.expandedGuids[item.guid]))}
                                                title=${this.expandedGuids[item.guid]
                                                  ? t('detail.collapseSummary')
                                                  : t('detail.expandSummary')}
                                                @click=${() => this.toggleSummary(item.guid)}
                                              >
                                                ${item.summary}
                                              </button>
                                            `
                                          : null}
                                        <div class="item-meta">
                                          <span class="author-time-badge">
                                            ${item.author
                                              ? html`
                                                  <span class="at-author">
                                                    <md-icon aria-hidden="true">smart_toy</md-icon>
                                                    ${item.author}
                                                  </span>
                                                `
                                              : null}
                                            <span class="at-time">
                                              ${formatRelativeTime(item.published_at)}
                                            </span>
                                          </span>
                                          <span class="tag-pill">
                                            ${item.content_format.toUpperCase()}
                                          </span>
                                          ${item.enclosure?.duration
                                            ? html`<span class="tag-pill">${t('detail.media', { duration: this.formatDuration(item.enclosure.duration) })}</span>`
                                            : null}
                                          ${item.categories.map(
                                            (cat) => html`<span class="tag-pill">#${cat}</span>`,
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                    <div class="item-end-actions">
                                      <md-icon-button
                                        aria-label=${t('detail.copyGuid')}
                                        title=${t('detail.copyGuid')}
                                        @click=${() => this.emitCopy('GUID', item.guid, `guid:${item.guid}`)}
                                      >
                                        <md-icon aria-hidden="true">
                                          ${this.copiedKey === `guid:${item.guid}` ? 'check' : 'content_copy'}
                                        </md-icon>
                                      </md-icon-button>
                                      ${isSafeHttpUrl(item.link)
                                        ? html`
                                            <md-icon-button
                                              aria-label=${t('detail.openLink')}
                                              title=${t('detail.openLink')}
                                              href=${item.link}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                            >
                                              <md-icon aria-hidden="true">open_in_new</md-icon>
                                            </md-icon-button>
                                          `
                                        : html`<span aria-hidden="true"></span>`}
                                    </div>
                                  </div>
                                `,
                              )}
                            </div>
                          `}
                    </div>
                  `}
      </div>

      <md-dialog id="archive-dialog">
        <div slot="headline">${t('detail.archiveHeadline', { title: this.channel.title })}</div>
        <div slot="content">${t('detail.archiveContent')}</div>
        <div slot="actions">
          <md-outlined-button @click=${() => this.archiveDialog?.close()}>
            ${t('common.cancel')}
          </md-outlined-button>
          <md-filled-button
            class="danger-btn"
            @click=${() => {
              this.archiveDialog?.close();
              this.emitStatusChange('archived');
            }}
          >
            ${t('common.archive')}
          </md-filled-button>
        </div>
      </md-dialog>

      <md-dialog id="delete-dialog">
        <div slot="headline">${t('detail.deleteHeadline', { title: this.channel.title })}</div>
        <div slot="content">${t('detail.deleteContent')}</div>
        <div slot="actions">
          <md-outlined-button @click=${() => this.deleteDialog?.close()}>
            ${t('common.cancel')}
          </md-outlined-button>
          <md-filled-button
            class="danger-btn"
            @click=${() => {
              this.deleteDialog?.close();
              this.dispatchEvent(
                new CustomEvent('delete-archived-channel', {
                  detail: { slug: this.channel.slug },
                  bubbles: true,
                  composed: true,
                }),
              );
            }}
          >
            ${t('common.delete')}
          </md-filled-button>
        </div>
      </md-dialog>

      <md-dialog id="rename-dialog">
        <div slot="headline">${t('detail.renameHeadline')}</div>
        <div slot="content">
          ${this.pendingRename
            ? t('detail.renameContent', {
                from: this.channel.slug,
                to: this.pendingRename.newSlug,
              })
            : ''}
        </div>
        <div slot="actions">
          <md-outlined-button
            @click=${() => {
              this.pendingRename = null;
              this.renameDialog?.close();
            }}
          >
            ${t('common.cancel')}
          </md-outlined-button>
          <md-filled-button class="danger-btn" @click=${this.confirmRename}>
            ${t('detail.renameConfirm')}
          </md-filled-button>
        </div>
      </md-dialog>

      <md-dialog id="rollback-dialog">
        <div slot="headline">
          ${t('detail.rollbackHeadline', { version: this.pendingRollbackTarget?.version ?? '' })}
        </div>
        <div slot="content">
          ${this.pendingRollbackTarget
            ? html`
                <div>
                  <strong class="mono">${this.channel.version}</strong> →
                  <strong class="mono">${this.pendingRollbackTarget.version}</strong>
                </div>

                ${this.loadingRollbackPreview
                  ? html`
                      <div class="rollback-loading">
                        <md-circular-progress
                          indeterminate
                          aria-label=${t('common.loading')}
                        ></md-circular-progress>
                      </div>
                    `
                  : this.rollbackPreviewError
                    ? html`
                        <div class="diff-section">
                          <div class="diff-row" role="alert">
                            ${t('detail.rollbackPreviewError')}
                          </div>
                        </div>
                      `
                  : rollbackDryRun
                    ? html`
                        ${rollbackDryRun.channel_fields_reverted.length > 0
                          ? html`
                              <div class="diff-section">
                                <div class="diff-heading">
                                  ${t('detail.diffConfig', {
                                    count: rollbackDryRun.channel_fields_reverted.length,
                                  })}
                                </div>
                                <div class="diff-list">
                                  ${rollbackDryRun.channel_fields_reverted.map(
                                    (field) => html`
                                      <div class="diff-row">
                                        <span class="tag-pill">${this.formatChannelField(field)}</span>
                                      </div>
                                    `,
                                  )}
                                </div>
                              </div>
                            `
                          : null}

                        ${rollbackDryRun.items_deleted > 0
                          ? html`
                              <div class="diff-section">
                                <div class="diff-heading">
                                  ${t('detail.diffRemoved', {
                                    count: rollbackDryRun.items_deleted,
                                  })}
                                </div>
                              </div>
                            `
                          : null}

                        ${rollbackDryRun.items_restored > 0
                          ? html`
                              <div class="diff-section">
                                <div class="diff-heading">
                                  ${t('detail.diffRestored', {
                                    count: rollbackDryRun.items_restored,
                                  })}
                                </div>
                              </div>
                            `
                          : null}

                        ${rollbackDryRun.items_reverted > 0
                          ? html`
                              <div class="diff-section">
                                <div class="diff-heading">
                                  ${t('detail.diffReverted', {
                                    count: rollbackDryRun.items_reverted,
                                  })}
                                </div>
                              </div>
                            `
                          : null}

                        ${rollbackDryRun.channel_fields_reverted.length === 0 &&
                        rollbackDryRun.items_deleted === 0 &&
                        rollbackDryRun.items_restored === 0 &&
                        rollbackDryRun.items_reverted === 0
                          ? html`
                              <div class="diff-section">
                                <div class="diff-row">${t('detail.diffEmpty')}</div>
                              </div>
                            `
                          : null}
                      `
                    : null}
              `
            : null}
        </div>
        <div slot="actions">
          <md-outlined-button @click=${() => this.rollbackDialog?.close()}>
            ${t('common.cancel')}
          </md-outlined-button>
          ${this.rollbackPreviewError
            ? html`
                <md-outlined-button
                  @click=${() =>
                    this.pendingRollbackTarget &&
                    void this.openRollbackPreview(this.pendingRollbackTarget)}
                >
                  ${t('detail.retryPreview')}
                </md-outlined-button>
              `
            : null}
          <md-filled-button
            class=${rollbackDryRun && rollbackDryRun.items_deleted > 0 ? 'danger-btn' : ''}
            ?disabled=${this.loadingRollbackPreview || this.rollbackPreviewError}
            @click=${this.confirmRollback}
          >
            ${t('common.rollback')}
          </md-filled-button>
        </div>
      </md-dialog>
    `;
  }
}
