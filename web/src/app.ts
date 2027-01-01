import { LitElement, css, html, nothing } from 'lit';
import { customElement, query, state } from 'lit/decorators.js';
import '@material/web/progress/linear-progress.js';
import type { MdDialog } from '@material/web/dialog/dialog.js';
import type { MdSwitch } from '@material/web/switch/switch.js';
import type {
  ChannelModel,
  ChannelStatus,
  CreateChannelPayload,
  GlobalInstructionsModel,
  ItemPreview,
  OAuthClientGrant,
  RevisionItem,
  SecuritySettingsModel,
  UpdateChannelPayload,
} from './types';
import { formatRelativeTime, MAX_GLOBAL_INSTRUCTIONS } from './format';
import { api, ApiError } from './api';
import { applyDynamicTheme, DEFAULT_SEED_COLOR } from './styles/dynamic-theme';
import { LocaleController, t } from './i18n';
import type { RssChannelCreateDialog } from './components/channel-create-dialog';
import './components/brand-badge';
import './components/theme-toolbar';
import './components/login-view';
import './components/oauth-authorize-view';
import './components/channel-create-dialog';
import './components/channel-detail-view';
import './components/global-instructions-view';
import './components/oauth-view';

type NavSection = 'channels' | 'global' | 'oauth';
type StatusFilter = 'all' | 'active' | 'paused' | 'archived';

interface OAuthAuthorizeParams {
  clientName: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}

interface RouteState {
  section: NavSection;
  selectedSlug: string | null;
  oauthAuthorize?: OAuthAuthorizeParams | null;
}

function safeStorageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable (private mode / quota); preference just won't persist
  }
}

function emptyGlobalInstructions(): GlobalInstructionsModel {
  return {
    configured: false,
    version: null,
    updated_at: null,
    instructions: null,
    max_length: MAX_GLOBAL_INSTRUCTIONS,
  };
}

function emptySecuritySettings(): SecuritySettingsModel {
  return {
    username: '',
    feed_token: '',
    feed_token_updated_at: null,
    mcp_token: '',
    mcp_token_enabled: false,
    mcp_token_updated_at: null,
  };
}

@customElement('rss-mcp-app')
export class RssMcpApp extends LitElement {
  readonly i18n = new LocaleController(this);
  @query('rss-channel-create-dialog') private createDialog!: RssChannelCreateDialog;
  @query('#row-archive-dialog') private rowArchiveDialog!: MdDialog;
  @query('#row-delete-dialog') private rowDeleteDialog!: MdDialog;
  @query('#dirty-guard-dialog') private dirtyDialog!: MdDialog;
  @query('#main-content') private mainEl!: HTMLElement | null;
  @query('.channel-search input') private searchInputEl!: HTMLInputElement | null;

  @state() private authLoading = true;
  @state() private authenticated = false;
  @state() private setupMode = false;
  @state() private darkTheme = false;
  @state() private seedColor = DEFAULT_SEED_COLOR;
  @state() private section: NavSection = 'channels';
  @state() private selectedSlug: string | null = null;
  @state() private detailLoadingSlug: string | null = null;
  @state() private copiedKey = '';
  @state() private oauthAuthorizeParams: OAuthAuthorizeParams | null = null;
  @state() private statusFilter: StatusFilter = 'active';
  @state() private searchQuery = '';
  @state() private searchFocused = false;
  @state() private activeSuggestionIdx = -1;
  @state() private snackbarMessage = '';
  @state() private snackbarError = false;
  @state() private pendingArchiveChannel: ChannelModel | null = null;
  @state() private pendingDeleteChannel: ChannelModel | null = null;

  @state() private globalInstructions: GlobalInstructionsModel = emptyGlobalInstructions();
  @state() private channels: ChannelModel[] = [];
  @state() private revisionsBySlug: Record<string, RevisionItem[]> = {};
  @state() private itemsBySlug: Record<string, ItemPreview[]> = {};
  @state() private oauthGrants: OAuthClientGrant[] = [];
  @state() private securitySettings: SecuritySettingsModel = emptySecuritySettings();

  private snackbarTimer: number | undefined;
  private pendingNavAction: (() => void) | null = null;
  private pendingNavCancel: (() => void) | null = null;
  private syncingHash = false;
  private detailLoadSeq: Record<string, number> = {};
  private timers = new Set<number>();
  private autoRefreshTimer: number | undefined;
  private lastRefreshAt = 0;
  private refreshInFlight = false;
  private static readonly AUTO_REFRESH_INTERVAL_MS = 15_000;
  private static readonly MIN_AUTO_REFRESH_GAP_MS = 5_000;

  constructor() {
    super();

    const savedSeed = safeStorageGet('rss-mcp-seed-color');
    if (savedSeed && /^#[0-9a-fA-F]{6}$/.test(savedSeed)) {
      this.seedColor = savedSeed;
    }

    const savedTheme = safeStorageGet('rss-mcp-theme');
    const prefersDark =
      savedTheme === 'dark' ||
      (!savedTheme && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    this.applyTheme(Boolean(prefersDark));
  }

  connectedCallback() {
    super.connectedCallback();
    const initialRoute = this.parseHash(window.location.hash);
    if (initialRoute) {
      this.section = initialRoute.section;
      this.selectedSlug = initialRoute.selectedSlug;
      this.oauthAuthorizeParams = initialRoute.oauthAuthorize ?? null;
    } else {
      this.syncHash(true);
    }
    window.addEventListener('hashchange', this.handleHashChange);
    window.addEventListener('keydown', this.handleGlobalKeydown);
    window.addEventListener('beforeunload', this.handleBeforeUnload);
    window.addEventListener('focus', this.handleWindowFocus);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.syncDocumentTitle();
    void this.bootstrapAuth();
  }

  private handleWindowFocus = () => {
    void this.refreshData({ silent: true });
  };

  private handleVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      void this.refreshData({ silent: true });
    }
  };

  private startAutoRefresh() {
    if (this.autoRefreshTimer !== undefined) return;
    this.autoRefreshTimer = window.setInterval(() => {
      if (this.authenticated && document.visibilityState === 'visible') {
        void this.refreshData({ silent: true });
      }
    }, RssMcpApp.AUTO_REFRESH_INTERVAL_MS);
  }

  private stopAutoRefresh() {
    if (this.autoRefreshTimer !== undefined) {
      window.clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = undefined;
    }
  }

  private async bootstrapAuth() {
    this.authLoading = true;
    try {
      const status = await api.getAuthStatus();
      this.setupMode = !status.initialized;
      this.authenticated = status.initialized && status.authenticated;
      if (this.authenticated) {
        await this.loadAllData();
      }
    } catch {
      this.authenticated = false;
    } finally {
      this.authLoading = false;
    }
  }

  private async loadAllData() {
    this.startAutoRefresh();
    this.lastRefreshAt = Date.now();
    try {
      const [channelsRes, globalRes, secRes] = await Promise.all([
        api.listChannels(),
        api.getGlobalInstructions(),
        api.getSecurity(),
      ]);
      this.channels = channelsRes.channels;
      this.globalInstructions = globalRes;
      this.securitySettings = secRes.security;
      this.oauthGrants = secRes.grants;
      if (this.selectedSlug) {
        if (this.channels.some((c) => c.slug === this.selectedSlug)) {
          await this.loadChannelDetail(this.selectedSlug);
        } else {
          this.selectedSlug = null;
          this.syncHash(true);
        }
      }
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private async refreshData(opts?: { silent?: boolean }) {
    const silent = opts?.silent ?? true;
    if (!this.authenticated || this.refreshInFlight) return;
    if (silent && Date.now() - this.lastRefreshAt < RssMcpApp.MIN_AUTO_REFRESH_GAP_MS) {
      return;
    }
    this.refreshInFlight = true;
    this.lastRefreshAt = Date.now();
    try {
      if (this.section === 'channels') {
        const channelsRes = await api.listChannels();
        if (!this.authenticated) return;
        this.channels = channelsRes.channels;
        if (this.selectedSlug) {
          if (this.channels.some((c) => c.slug === this.selectedSlug)) {
            await this.loadChannelDetail(this.selectedSlug, { silent });
          } else {
            this.selectedSlug = null;
            this.syncHash(true);
          }
        }
      } else if (this.section === 'global') {
        const globalRes = await api.getGlobalInstructions();
        if (!this.authenticated) return;
        this.globalInstructions = globalRes;
      } else if (this.section === 'oauth') {
        const secRes = await api.getSecurity();
        if (!this.authenticated) return;
        this.securitySettings = secRes.security;
        this.oauthGrants = secRes.grants;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        this.resetSessionState();
      } else if (!silent) {
        this.handleApiError(err);
      }
    } finally {
      this.refreshInFlight = false;
    }
  }

  private async loadChannelDetail(slug: string, opts?: { silent?: boolean }) {
    const silent = opts?.silent ?? false;
    const seq = (this.detailLoadSeq[slug] = (this.detailLoadSeq[slug] ?? 0) + 1);
    if (!silent) this.detailLoadingSlug = slug;
    try {
      const detail = await api.getChannelDetail(slug);
      // Drop stale responses (newer request for same slug, or logged out meanwhile).
      if (this.detailLoadSeq[slug] !== seq || !this.authenticated) return;
      this.channels = this.channels.map((c) => (c.slug === slug ? detail.channel : c));
      this.revisionsBySlug = { ...this.revisionsBySlug, [slug]: detail.revisions };
      this.itemsBySlug = { ...this.itemsBySlug, [slug]: detail.items };
    } catch (err) {
      if (err instanceof ApiError && err.status === 404 && this.selectedSlug === slug) {
        // Channel was renamed or purged externally (e.g. via MCP).
        this.selectedSlug = null;
        this.syncHash(true);
        return;
      }
      if (err instanceof ApiError && err.status === 401) {
        this.resetSessionState();
      } else if (!silent) {
        this.handleApiError(err);
      }
    } finally {
      if (!silent && this.detailLoadSeq[slug] === seq && this.detailLoadingSlug === slug) {
        this.detailLoadingSlug = null;
      }
    }
  }

  private schedule(fn: () => void, ms: number) {
    const id = window.setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
  }

  private resetSessionState() {
    this.stopAutoRefresh();
    this.authenticated = false;
    this.channels = [];
    this.oauthGrants = [];
    this.securitySettings = emptySecuritySettings();
    this.revisionsBySlug = {};
    this.itemsBySlug = {};
    this.detailLoadSeq = {};
    this.detailLoadingSlug = null;
    this.globalInstructions = emptyGlobalInstructions();
    this.selectedSlug = null;
    this.oauthAuthorizeParams = null;
  }

  private handleApiError(err: unknown) {
    if (err instanceof ApiError && err.status === 401) {
      this.resetSessionState();
      return;
    }
    const msg = err instanceof Error ? err.message : 'Request failed';
    this.showSnackbar(msg, true);
  }

  disconnectedCallback() {
    this.stopAutoRefresh();
    window.removeEventListener('hashchange', this.handleHashChange);
    window.removeEventListener('keydown', this.handleGlobalKeydown);
    window.removeEventListener('beforeunload', this.handleBeforeUnload);
    window.removeEventListener('focus', this.handleWindowFocus);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    if (this.snackbarTimer) window.clearTimeout(this.snackbarTimer);
    this.snackbarTimer = undefined;
    for (const id of this.timers) window.clearTimeout(id);
    this.timers.clear();
    super.disconnectedCallback();
  }

  updated(changed: Map<PropertyKey, unknown>) {
    this.syncDocumentTitle();
    void changed;
  }

  static styles = css`
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    :host {
      display: block;
      min-height: 100dvh;
      overflow-x: clip;
      color: var(--md-sys-color-on-background);
    }

    .auth-loading {
      min-height: 100dvh;
      display: grid;
      place-items: center;
    }

    .app-shell {
      min-height: 100dvh;
      background: var(--md-sys-color-surface-container-low);
    }

    .app-shell.is-dark {
      background: var(--md-sys-color-background);
    }

    .detail-progress {
      width: 100%;
      border-radius: var(--md-sys-shape-corner-full);
    }

    /* Skip Link */
    .skip-link {
      position: fixed;
      top: -100px;
      left: 16px;
      z-index: 100;
      padding: 10px 16px;
      border-radius: var(--md-sys-shape-corner-small);
      background: var(--md-sys-color-primary);
      color: var(--md-sys-color-on-primary);
      font: var(--md-sys-typescale-label-large);
      text-decoration: none;
    }

    .skip-link:focus-visible {
      top: 12px;
      outline: 2px solid var(--md-sys-color-on-primary);
      outline-offset: 2px;
    }

    /* Top App Bar (Opaque MD3 Surface Container) */
    .top-bar {
      position: sticky;
      top: 0;
      z-index: 20;
      height: 64px;
      padding: 0 16px 0 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      background: var(--md-sys-color-surface-container);
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
    }

    .brand-btn {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      min-height: 48px;
      border: none;
      background: transparent;
      padding: 4px 8px;
      margin-left: -8px;
      border-radius: var(--md-sys-shape-corner-medium);
      cursor: pointer;
      color: var(--md-sys-color-on-surface);
    }

    .brand-btn:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: 2px;
    }

    .brand-icon {
      width: 32px;
      height: 32px;
      flex-shrink: 0;
    }

    .top-right {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    /* App Shell Body: Dedicated 80px Desktop MD3 Navigation Rail + Fluid Main Canvas */
    .app-body {
      display: grid;
      grid-template-columns: 80px minmax(0, 1fr);
      min-height: calc(100dvh - 64px);
    }

    /* Desktop Left MD3 Navigation Rail */
    .nav-rail {
      position: sticky;
      top: 64px;
      height: calc(100dvh - 64px);
      width: 80px;
      background: var(--md-sys-color-surface-container);
      border-right: 1px solid var(--md-sys-color-outline-variant);
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 16px 0;
      gap: 12px;
      z-index: 15;
    }

    .nav-item {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
      width: 64px;
      min-height: 56px;
      border: none;
      background: transparent;
      color: var(--md-sys-color-on-surface-variant);
      padding: 0;
      cursor: pointer;
      font: var(--md-sys-typescale-label-medium);
    }

    .nav-item:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: 2px;
      border-radius: var(--md-sys-shape-corner-medium);
    }

    .nav-indicator {
      position: relative;
      width: 56px;
      height: 32px;
      border-radius: var(--md-sys-shape-corner-full);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      transition: background-color 150ms ease, color 150ms ease;
    }

    .nav-indicator md-icon {
      font-size: 22px;
      width: 22px;
      height: 22px;
      transition: font-variation-settings 150ms ease;
    }

    .nav-item:hover .nav-indicator {
      background: var(--md-sys-color-surface-container-highest);
      color: var(--md-sys-color-on-surface);
    }

    .nav-item.active .nav-indicator {
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
    }

    .nav-item.active .nav-indicator md-icon {
      font-variation-settings: 'FILL' 1, 'wght' 500;
    }

    .nav-label {
      line-height: 16px;
    }

    .nav-item.active .nav-label {
      color: var(--md-sys-color-on-surface);
      font-weight: 600;
    }

    /* Main Content Canvas */
    .content {
      width: 100%;
      max-width: 1040px;
      margin: 0 auto;
      padding: 28px 24px 72px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      outline: none;
    }

    /* Section Header */
    .page-header {
      display: flex;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
    }

    .page-title-group {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }

    .page-header h1 {
      margin: 0;
      font: var(--md-sys-typescale-headline-small);
      letter-spacing: -0.015em;
      color: var(--md-sys-color-on-surface);
      white-space: nowrap;
    }

    .page-header h1:lang(zh-CN) {
      letter-spacing: 0;
    }

    .count-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 26px;
      height: 26px;
      padding: 0 9px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      font-weight: 600;
      line-height: 1;
      font-variant-numeric: tabular-nums;
    }

    .header-actions {
      margin-left: auto;
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      flex-shrink: 0;
    }

    /* Channels Overview Filter Row */
    .filter-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }

    .filter-chips {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .status-chip {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 32px;
      padding: 0 8px 0 12px;
      border-radius: var(--md-sys-shape-corner-small);
      border: 1px solid var(--md-sys-color-outline);
      background: transparent;
      color: var(--md-sys-color-on-surface-variant);
      font: var(--md-sys-typescale-label-large);
      cursor: pointer;
      overflow: hidden;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }

    .status-chip:hover {
      background: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface);
    }

    .status-chip:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: 2px;
    }

    .status-chip.selected {
      padding-left: 8px;
      border-color: transparent;
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
    }

    .status-chip .chip-check {
      font-size: 18px;
      width: 18px;
      height: 18px;
    }

    .chip-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 20px;
      height: 20px;
      padding: 0 6px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-surface-container-highest);
      color: var(--md-sys-color-on-surface-variant);
      font-family: var(--md-ref-typeface-mono);
      font-size: 11px;
      font-weight: 600;
      line-height: 1;
      font-variant-numeric: tabular-nums;
    }

    .status-chip.selected .chip-badge {
      background: var(--md-sys-color-surface-container-lowest);
      color: var(--md-sys-color-on-surface);
    }

    .search-box-wrap {
      position: relative;
      flex: 1 1 220px;
      max-width: 340px;
    }

    .channel-search {
      width: 100%;
      height: 44px;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 0 4px 0 14px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-surface-container-high);
      transition: background-color 150ms ease;
    }

    .channel-search:hover {
      background: var(--md-sys-color-surface-container-highest);
    }

    .channel-search:focus-within {
      background: var(--md-sys-color-surface-container-highest);
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: -2px;
    }

    .search-dropdown {
      position: absolute;
      top: calc(100% + 6px);
      left: 0;
      right: 0;
      z-index: 30;
      padding: 6px;
      border-radius: var(--md-sys-shape-corner-large);
      background: var(--md-sys-color-surface-container);
      border: 1px solid var(--md-sys-color-outline-variant);
      box-shadow: var(--app-elevation-snackbar);
      display: flex;
      flex-direction: column;
      gap: 2px;
      max-height: 320px;
      overflow-y: auto;
    }

    .sug-group-label {
      padding: 6px 10px 4px;
      font: var(--md-sys-typescale-label-small);
      color: var(--md-sys-color-on-surface-variant);
      font-weight: 600;
    }

    .sug-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      width: 100%;
      min-height: 38px;
      padding: 6px 10px;
      border: none;
      border-radius: var(--md-sys-shape-corner-small);
      background: transparent;
      color: var(--md-sys-color-on-surface);
      font: var(--md-sys-typescale-body-medium);
      text-align: left;
      cursor: pointer;
      transition: background-color 120ms ease;
    }

    .sug-item:hover,
    .sug-item.highlighted {
      background: var(--md-sys-color-surface-container-highest);
    }

    .sug-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .sug-left md-icon {
      font-size: 18px;
      width: 18px;
      height: 18px;
      color: var(--md-sys-color-on-surface-variant);
      flex-shrink: 0;
    }

    .sug-title {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .sug-meta {
      font-family: var(--md-ref-typeface-mono);
      font-size: 11px;
      color: var(--md-sys-color-on-surface-variant);
      flex-shrink: 0;
    }

    .sug-empty {
      padding: 12px 10px;
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface-variant);
      text-align: center;
    }

    .channel-search md-icon.search-leading {
      font-size: 20px;
      width: 20px;
      height: 20px;
      color: var(--md-sys-color-on-surface-variant);
      flex-shrink: 0;
    }

    .channel-search input {
      flex: 1;
      min-width: 0;
      height: 100%;
      border: none;
      outline: none;
      background: transparent;
      color: var(--md-sys-color-on-surface);
      font: var(--md-sys-typescale-body-medium);
    }

    .channel-search input::placeholder {
      color: var(--md-sys-color-on-surface-variant);
    }

    .archived-hint-btn {
      align-self: flex-start;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 36px;
      padding: 6px 12px;
      border: 1px solid var(--md-sys-color-outline-variant);
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-surface-container-low);
      color: var(--md-sys-color-primary);
      font: var(--md-sys-typescale-label-medium);
      cursor: pointer;
      transition: background-color 140ms ease;
    }

    .archived-hint-btn:hover {
      background: var(--md-sys-color-surface-container);
    }

    .archived-hint-btn:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: 2px;
    }

    .archived-hint-btn md-icon {
      font-size: 16px;
      width: 16px;
      height: 16px;
    }

    /* Outlined MD3 Multi-Column List Table (Zero Drop Shadow) */
    .table-surface {
      border-radius: var(--md-sys-shape-corner-large);
      background: var(--app-card-surface);
      border: 1px solid var(--md-sys-color-outline-variant);
      overflow: hidden;
    }

    .table-head,
    .channel-row {
      display: grid;
      grid-template-columns: minmax(240px, 2.5fr) 128px 116px 84px 80px;
      align-items: center;
      gap: 16px;
      padding: 0 20px;
    }

    .table-head {
      height: 44px;
      background: var(--md-sys-color-surface-container-low);
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
      font-family: var(--md-ref-typeface-brand);
      font-size: 13px;
      font-weight: 600;
      line-height: 18px;
      letter-spacing: 0.015em;
      color: var(--md-sys-color-on-surface-variant);
      text-align: left;
      user-select: none;
    }

    .channel-row {
      position: relative;
      padding-top: 14px;
      padding-bottom: 14px;
      cursor: pointer;
      transition: background-color 140ms ease;
    }

    .channel-row:not(:last-child) {
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
    }

    .channel-row:hover {
      background: var(--md-sys-color-surface-container-low);
    }

    /* Tonal distinction for paused/archived rows without dimming readable text */
    .channel-row.is-paused,
    .channel-row.is-archived {
      background: var(--md-sys-color-surface-container-low);
    }

    .channel-row.is-paused:hover,
    .channel-row.is-archived:hover {
      background: var(--md-sys-color-surface-container);
    }

    /* Col 1: Channel info */
    .col-channel {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .row-title-line {
      display: flex;
      align-items: baseline;
      gap: 8px;
      min-width: 0;
    }

    .row-title-btn {
      min-width: 0;
      border: none;
      background: transparent;
      padding: 0;
      margin: 0;
      text-align: left;
      font: var(--md-sys-typescale-title-medium);
      color: var(--md-sys-color-on-surface);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      cursor: pointer;
      border-radius: var(--md-sys-shape-corner-extra-small);
    }

    .row-title-btn:hover {
      color: var(--md-sys-color-primary);
    }

    .row-title-btn:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: 2px;
    }

    .row-slug {
      flex-shrink: 0;
      min-width: 0;
      max-width: 45%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      line-height: 16px;
      color: var(--md-sys-color-on-surface-variant);
    }

    .row-updated-inline {
      display: none;
      flex-shrink: 0;
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface-variant);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .row-desc {
      margin: 0;
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface-variant);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .row-tags {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 2px;
      flex-wrap: wrap;
    }

    .tag {
      padding: 2px 8px;
      border-radius: var(--md-sys-shape-corner-small);
      background: var(--md-sys-color-surface-container);
      color: var(--md-sys-color-on-surface-variant);
      font: var(--md-sys-typescale-label-small);
    }

    /* Col 2: Capacity (Circular MD3 Progress + Readout) */
    .col-capacity {
      display: flex;
      align-items: center;
      gap: 10px;
      font-variant-numeric: tabular-nums;
    }

    .cap-ring {
      position: relative;
      width: 28px;
      height: 28px;
      flex-shrink: 0;
      display: grid;
      place-items: center;
    }

    .cap-ring::before {
      content: '';
      position: absolute;
      inset: 3px;
      border-radius: 50%;
      border: 2.5px solid var(--md-sys-color-surface-container-highest);
      pointer-events: none;
    }

    .cap-ring md-circular-progress {
      --md-circular-progress-size: 28px;
      --md-circular-progress-active-indicator-width: 11;
    }

    .cap-nums {
      display: flex;
      align-items: baseline;
      gap: 2px;
      font-family: var(--md-ref-typeface-mono);
      font-size: 13px;
      line-height: 18px;
      color: var(--md-sys-color-on-surface-variant);
      white-space: nowrap;
    }

    .cap-current {
      color: var(--md-sys-color-on-surface);
      font-weight: 600;
    }

    /* Col 3: Last Published / Purge Countdown */
    .head-updated {
      text-align: center;
    }

    .col-updated {
      font-family: var(--md-ref-typeface-plain);
      font-size: 14px;
      line-height: 20px;
      color: var(--md-sys-color-on-surface-variant);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      text-align: center;
    }

    /* Col 4: Write Switch / Archived Badge (Centered symmetrically in column) */
    .head-status {
      text-align: center;
    }

    .col-status {
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .status-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 32px;
      min-width: 52px;
      padding: 0 12px;
      border-radius: var(--md-sys-shape-corner-full);
      border: 1px solid var(--md-sys-color-outline-variant);
      font: var(--md-sys-typescale-label-medium);
      background: var(--app-status-archived-bg);
      color: var(--app-status-archived-fg);
      white-space: nowrap;
    }

    .status-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--app-status-archived-dot);
    }

    /* Col 5: Actions (Fixed 2-slot grid centered symmetrically under header) */
    .head-actions {
      text-align: center;
    }

    .col-actions {
      display: grid;
      grid-template-columns: 40px 40px;
      align-items: center;
      justify-content: center;
      justify-items: center;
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

    .empty-state {
      padding: 56px 24px;
      border-radius: var(--md-sys-shape-corner-large);
      background: var(--app-card-surface);
      border: 1px dashed var(--md-sys-color-outline-variant);
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
      color: var(--md-sys-color-on-surface-variant);
    }

    .empty-state md-icon {
      font-size: 36px;
      width: 36px;
      height: 36px;
      opacity: 0.75;
    }

    /* Persistent MD3 Snackbar Host */
    .snackbar-host {
      position: fixed;
      left: 50%;
      bottom: 24px;
      transform: translateX(-50%);
      z-index: 60;
      max-width: calc(100vw - 32px);
      pointer-events: none;
    }

    .snackbar {
      pointer-events: auto;
      min-height: 48px;
      padding: 12px 16px;
      border-radius: var(--md-sys-shape-corner-extra-small);
      background: var(--md-sys-color-inverse-surface);
      color: var(--md-sys-color-inverse-on-surface);
      font: var(--md-sys-typescale-body-medium);
      box-shadow: var(--app-elevation-snackbar);
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .snackbar.is-error {
      background: var(--md-sys-color-error);
      color: var(--md-sys-color-on-error);
    }

    @media (max-width: 1024px) {
      .search-box-wrap {
        order: 3;
        flex: 1 1 100%;
        max-width: none;
      }
    }

    @media (max-width: 960px) and (min-width: 821px) {
      .table-head,
      .channel-row {
        grid-template-columns: minmax(180px, 2fr) 118px 80px 76px;
      }
      .col-updated,
      .head-updated {
        display: none;
      }
      .row-updated-inline {
        display: inline;
      }
    }

    @media (max-width: 820px) {
      .top-bar {
        padding: 0 12px 0 16px;
      }

      .app-body {
        display: block;
        min-height: calc(100dvh - 64px);
      }

      /* Full-width Docked MD3 Bottom Navigation Bar */
      .nav-rail {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        top: auto;
        width: 100%;
        height: auto;
        min-height: calc(72px + env(safe-area-inset-bottom, 0px));
        padding: 8px 8px calc(8px + env(safe-area-inset-bottom, 0px));
        flex-direction: row;
        justify-content: space-around;
        align-items: center;
        gap: 8px;
        border-right: none;
        border-top: 1px solid var(--md-sys-color-outline-variant);
        z-index: 25;
      }

      .nav-item {
        flex: 1;
        max-width: 120px;
        width: auto;
        min-height: 52px;
      }

      .nav-indicator {
        width: 64px;
        height: 32px;
      }

      .content {
        padding: 20px 16px calc(96px + env(safe-area-inset-bottom, 0px));
      }

      .channel-search {
        height: 48px;
      }

      .table-head {
        display: none;
      }

      /* Compact Mobile Card Layout (keeps updated/purge countdown always visible) */
      .channel-row {
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas:
          'channel channel'
          'capacity status'
          'updated actions';
        gap: 10px 12px;
        padding: 14px 16px;
      }

      .col-channel {
        grid-area: channel;
      }

      .col-capacity {
        grid-area: capacity;
        max-width: 200px;
      }

      .col-status {
        grid-area: status;
        justify-content: flex-end;
      }

      .col-updated {
        grid-area: updated;
        display: block;
        text-align: left;
      }

      .col-actions {
        grid-area: actions;
        margin-left: 0;
        justify-content: flex-end;
      }

      .snackbar-host {
        bottom: calc(92px + env(safe-area-inset-bottom, 0px));
      }
    }

    @media (max-width: 520px) {
      .page-header {
        gap: 12px;
      }
      .header-actions {
        margin-left: 0;
        width: 100%;
      }
      .header-actions md-outlined-button,
      .header-actions md-filled-button {
        flex: 1;
      }
    }

    @media (max-width: 420px) {
      .brand-btn rss-brand-badge {
        display: none;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01ms !important;
      }
    }
  `;

  private applyTheme(dark: boolean) {
    this.darkTheme = dark;
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    safeStorageSet('rss-mcp-theme', dark ? 'dark' : 'light');
    applyDynamicTheme(this.seedColor, dark);
  }

  private applySeedColor(hex: string) {
    this.seedColor = hex.toLowerCase();
    safeStorageSet('rss-mcp-seed-color', this.seedColor);
    applyDynamicTheme(this.seedColor, this.darkTheme);
  }

  private handleGlobalKeydown = (e: KeyboardEvent) => {
    if (!this.authenticated || this.section !== 'channels' || this.selectedSlug) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      this.searchInputEl?.focus();
      return;
    }
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const target = e.composedPath()[0];
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      this.searchInputEl?.focus();
    }
  };

  private handleBeforeUnload = (e: BeforeUnloadEvent) => {
    if (this.isActiveViewDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  };

  private buildHash(section: NavSection, slug: string | null): string {
    if (section === 'channels') {
      return slug ? `#/channels/${encodeURIComponent(slug)}` : '#/channels';
    }
    return `#/${section}`;
  }

  private parseHash(hash: string): RouteState | null {
    const raw = hash.replace(/^#/, '');
    const [cleaned, queryStr = ''] = raw.split('?');
    if (cleaned === '/oauth/authorize') {
      const qs = new URLSearchParams(queryStr);
      return {
        section: 'oauth',
        selectedSlug: null,
        oauthAuthorize: {
          clientName: qs.get('client_name') || '',
          clientId: qs.get('client_id') || '',
          redirectUri: qs.get('redirect_uri') || '',
          scope: qs.get('scope') || 'mcp',
          state: qs.get('state') || '',
          codeChallenge: qs.get('code_challenge') || '',
          codeChallengeMethod: qs.get('code_challenge_method') || 'S256',
        },
      };
    }
    if (!cleaned || cleaned === '/' || cleaned === '/channels') {
      return { section: 'channels', selectedSlug: null, oauthAuthorize: null };
    }
    if (cleaned.startsWith('/channels/')) {
      let slug = '';
      try {
        slug = decodeURIComponent(cleaned.slice('/channels/'.length));
      } catch {
        return { section: 'channels', selectedSlug: null, oauthAuthorize: null };
      }
      if (slug) {
        return { section: 'channels', selectedSlug: slug, oauthAuthorize: null };
      }
      return { section: 'channels', selectedSlug: null, oauthAuthorize: null };
    }
    if (cleaned === '/global') {
      return { section: 'global', selectedSlug: null, oauthAuthorize: null };
    }
    if (cleaned === '/oauth' || cleaned === '/security') {
      return { section: 'oauth', selectedSlug: null, oauthAuthorize: null };
    }
    return null;
  }

  private syncHash(replace = false) {
    const nextHash = this.buildHash(this.section, this.selectedSlug);
    if (window.location.hash === nextHash) return;
    this.syncingHash = true;
    if (replace) {
      window.history.replaceState(null, '', nextHash);
    } else {
      window.location.hash = nextHash;
    }
    this.schedule(() => {
      this.syncingHash = false;
    }, 0);
  }

  private handleHashChange = () => {
    if (this.syncingHash) return;
    const parsed = this.parseHash(window.location.hash);
    if (!parsed) return;
    const nextAuth = parsed.oauthAuthorize ?? null;
    if (
      parsed.section === this.section &&
      parsed.selectedSlug === this.selectedSlug &&
      Boolean(nextAuth) === Boolean(this.oauthAuthorizeParams)
    ) {
      if (nextAuth) {
        this.oauthAuthorizeParams = nextAuth;
      }
      return;
    }
    const prevHash = this.oauthAuthorizeParams
      ? '#/oauth/authorize'
      : this.buildHash(this.section, this.selectedSlug);
    this.runWithDirtyGuard(
      () => {
        this.section = parsed.section;
        this.selectedSlug = parsed.selectedSlug;
        this.oauthAuthorizeParams = nextAuth;
        if (parsed.selectedSlug && this.authenticated) {
          void this.loadChannelDetail(parsed.selectedSlug);
        }
      },
      () => {
        this.syncingHash = true;
        window.history.replaceState(null, '', prevHash);
        this.schedule(() => {
          this.syncingHash = false;
        }, 0);
      },
    );
  };

  private syncDocumentTitle() {
    if (this.authLoading) {
      document.title = 'RSS MCP';
      return;
    }
    if (this.oauthAuthorizeParams) {
      document.title = t('title.oauthAuthorize');
      return;
    }
    if (!this.authenticated) {
      document.title = this.setupMode ? t('title.setup') : t('title.login');
      return;
    }
    if (this.section === 'channels') {
      const ch = this.selectedSlug
        ? this.channels.find((c) => c.slug === this.selectedSlug)
        : null;
      document.title = ch
        ? t('title.channelDetail', { title: ch.title })
        : t('title.channels');
    } else if (this.section === 'global') {
      document.title = t('title.global');
    } else {
      document.title = t('title.security');
    }
  }

  private isActiveViewDirty(): boolean {
    const detailView = this.renderRoot.querySelector('rss-channel-detail-view') as
      | (HTMLElement & { isDirty?: boolean })
      | null;
    if (detailView?.isDirty) return true;
    const globalView = this.renderRoot.querySelector('rss-global-instructions-view') as
      | (HTMLElement & { isDirty?: boolean })
      | null;
    if (globalView?.isDirty) return true;
    return false;
  }

  private runWithDirtyGuard(action: () => void, onCancel?: () => void) {
    if (!this.isActiveViewDirty()) {
      action();
      return;
    }
    this.pendingNavAction = action;
    this.pendingNavCancel = onCancel ?? null;
    this.dirtyDialog?.show();
  }

  private navigateTo(section: NavSection, slug: string | null = null) {
    if (this.section === section && this.selectedSlug === slug) return;
    this.runWithDirtyGuard(() => {
      const sectionChanged = this.section !== section;
      this.section = section;
      this.selectedSlug = slug;
      this.syncHash();
      if (this.authenticated && sectionChanged) {
        void this.refreshData({ silent: true });
      }
    });
  }

  private openChannel(slug: string) {
    this.navigateTo('channels', slug);
    void this.loadChannelDetail(slug);
  }

  private handleSkipToMain(e: Event) {
    e.preventDefault();
    this.mainEl?.focus();
  }

  private showSnackbar(message: string, isError = false) {
    this.snackbarMessage = message;
    this.snackbarError = isError;
    if (this.snackbarTimer) window.clearTimeout(this.snackbarTimer);
    this.snackbarTimer = window.setTimeout(() => {
      this.snackbarMessage = '';
      this.snackbarError = false;
    }, 3000);
  }

  private async handleExportOpml() {
    const exportable = this.channels.filter((c) => c.status !== 'archived');
    if (exportable.length === 0) {
      this.showSnackbar(t('toast.noExportChannels'), true);
      return;
    }
    try {
      const res = await fetch('/api/admin/opml', { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'rss-mcp-subscriptions.opml';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      this.showSnackbar(t('toast.exportedOpml', { count: exportable.length }));
    } catch {
      this.showSnackbar(t('toast.copyFailed'), true);
    }
  }

  private async handleCopy(label: string, text: string, key?: string) {
    const trimmed = label.trim();
    try {
      await navigator.clipboard.writeText(text);
      if (key) {
        this.copiedKey = key;
        this.schedule(() => {
          if (this.copiedKey === key) this.copiedKey = '';
        }, 1500);
      }
      this.showSnackbar(t('toast.copied', { label: trimmed }), false);
    } catch {
      this.showSnackbar(t('toast.copyFailed'), true);
    }
  }

  private handleRowClick(e: MouseEvent, slug: string) {
    const path = e.composedPath();
    for (const node of path) {
      if (!(node instanceof HTMLElement)) continue;
      const tag = node.tagName.toLowerCase();
      if (
        tag === 'button' ||
        tag === 'md-switch' ||
        tag === 'md-icon-button' ||
        node.classList.contains('col-status') ||
        node.classList.contains('col-actions')
      ) {
        return;
      }
      if (node.classList.contains('channel-row')) break;
    }
    this.openChannel(slug);
  }

  private async handleCreateChannel(e: CustomEvent<CreateChannelPayload>) {
    try {
      const { channel: created } = await api.createChannel(e.detail);
      this.createDialog?.close();
      this.channels = [created, ...this.channels];
      this.section = 'channels';
      this.selectedSlug = created.slug;
      this.syncHash();
      await this.loadChannelDetail(created.slug);
      this.showSnackbar(t('toast.createdChannel', { title: created.title }));
    } catch (err) {
      this.createDialog?.setSubmitting(false);
      this.handleApiError(err);
    }
  }

  private async handleUpdateChannel(
    e: CustomEvent<{
      slug: string;
      payload: UpdateChannelPayload;
      newSlug?: string;
      configChanged?: boolean;
    }>,
  ) {
    const { slug, payload, newSlug, configChanged } = e.detail;
    try {
      if (newSlug && newSlug !== slug) {
        let configSaved = false;
        if (configChanged) {
          const { channel: updated } = await api.updateChannel(slug, payload);
          this.channels = this.channels.map((c) => (c.slug === slug ? updated : c));
          configSaved = true;
        }
        try {
          const renamed = await api.renameChannel(slug, newSlug);
          const { [slug]: _oldRevs, ...restRevs } = this.revisionsBySlug;
          const { [slug]: _oldItems, ...restItems } = this.itemsBySlug;
          this.revisionsBySlug = restRevs;
          this.itemsBySlug = restItems;
          this.channels = this.channels.map((c) => (c.slug === slug ? renamed.channel : c));
          this.selectedSlug = renamed.new_slug;
          this.syncHash();
          await this.loadChannelDetail(renamed.new_slug);
          this.showSnackbar(
            t('toast.renamedChannel', { slug: renamed.new_slug, version: renamed.version }),
          );
        } catch (renameErr) {
          if (configSaved) {
            await this.loadChannelDetail(slug, { silent: true });
            if (renameErr instanceof ApiError && renameErr.status === 401) {
              this.resetSessionState();
              return;
            }
            const msg = renameErr instanceof Error ? renameErr.message : 'Rename failed';
            this.showSnackbar(t('toast.renameFailedAfterSave', { error: msg }), true);
            return;
          }
          throw renameErr;
        }
        return;
      }

      const { channel: updated, pruned } = await api.updateChannel(slug, payload);
      this.channels = this.channels.map((c) => (c.slug === slug ? updated : c));
      await this.loadChannelDetail(slug);
      this.showSnackbar(
        pruned > 0
          ? t('toast.savedPruned', { version: updated.version, pruned })
          : t('toast.savedVersion', { version: updated.version }),
      );
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private async setChannelStatusBySlug(slug: string, status: ChannelStatus): Promise<boolean> {
    try {
      const { channel: updated } = await api.setChannelStatus(slug, status);
      this.channels = this.channels.map((c) => (c.slug === slug ? updated : c));
      if (this.selectedSlug === slug) {
        await this.loadChannelDetail(slug);
      }
      this.showSnackbar(
        status === 'active'
          ? t('toast.statusActive')
          : status === 'paused'
            ? t('toast.statusPaused')
            : t('toast.statusArchived'),
      );
      return true;
    } catch (err) {
      this.handleApiError(err);
      return false;
    }
  }

  private async unarchiveChannelBySlug(slug: string) {
    try {
      const { channel: updated } = await api.unarchiveChannel(slug);
      this.channels = this.channels.map((c) => (c.slug === slug ? updated : c));
      if (this.selectedSlug === slug) {
        await this.loadChannelDetail(slug);
      }
      this.showSnackbar(
        t('toast.unarchived', {
          status:
            updated.status === 'active' ? t('channels.filterActive') : t('channels.filterPaused'),
        }),
      );
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private handleChannelStatus(
    e: CustomEvent<{ slug: string; status: ChannelStatus; onSettled?: (ok: boolean) => void }>,
  ) {
    const { slug, status, onSettled } = e.detail;
    void this.setChannelStatusBySlug(slug, status).then((ok) => onSettled?.(ok));
  }

  private handleUnarchiveChannel(e: CustomEvent<{ slug: string }>) {
    void this.unarchiveChannelBySlug(e.detail.slug);
  }

  private async deleteArchivedChannelBySlug(ch: ChannelModel) {
    try {
      await api.deleteArchivedChannel(ch.slug);
      this.channels = this.channels.filter((c) => c.slug !== ch.slug);
      const { [ch.slug]: _revs, ...restRevs } = this.revisionsBySlug;
      const { [ch.slug]: _items, ...restItems } = this.itemsBySlug;
      this.revisionsBySlug = restRevs;
      this.itemsBySlug = restItems;
      if (this.selectedSlug === ch.slug) {
        this.selectedSlug = null;
        this.syncHash(true);
      }
      this.showSnackbar(t('toast.deletedChannel', { title: ch.title }));
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private handleDeleteArchivedChannel(e: CustomEvent<{ slug: string }>) {
    const ch = this.channels.find((c) => c.slug === e.detail.slug);
    if (ch) void this.deleteArchivedChannelBySlug(ch);
  }

  private async handleRollbackChannel(
    e: CustomEvent<{ slug: string; targetVersion: string }>,
  ) {
    const { slug, targetVersion } = e.detail;
    try {
      const res = await api.rollbackChannel(slug, targetVersion, false);
      this.channels = this.channels.map((c) => (c.slug === slug ? res.channel : c));
      await this.loadChannelDetail(slug);
      this.showSnackbar(t('toast.rolledBack', { target: targetVersion, next: res.version }));
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private async handleSaveGlobalInstructions(e: CustomEvent<{ instructions: string | null }>) {
    try {
      const next = await api.setGlobalInstructions(e.detail.instructions);
      this.globalInstructions = next;
      this.showSnackbar(
        next.configured
          ? t('toast.savedVersion', { version: next.version ?? '' })
          : t('toast.clearedVersion', { version: next.version ?? '' }),
      );
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private async handleRevokeOAuth(e: CustomEvent<{ id: string; name: string }>) {
    try {
      await api.revokeOAuthGrant(e.detail.id);
      this.oauthGrants = this.oauthGrants.filter((g) => g.id !== e.detail.id);
      this.showSnackbar(t('toast.revokedOne', { name: e.detail.name }));
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private async handleRevokeAllOAuth() {
    try {
      await api.revokeAllOAuthGrants();
      this.oauthGrants = [];
      this.showSnackbar(t('toast.revokedAll'));
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private async handleRotateToken(e: CustomEvent<{ target: 'feed' | 'mcp' }>) {
    try {
      const res = await api.rotateToken(e.detail.target);
      if (e.detail.target === 'feed') {
        this.securitySettings = {
          ...this.securitySettings,
          feed_token: res.token,
          feed_token_updated_at: res.updated_at,
        };
        const { channels } = await api.listChannels();
        this.channels = channels;
        this.showSnackbar(t('toast.rotatedFeed'));
      } else {
        this.securitySettings = {
          ...this.securitySettings,
          mcp_token: res.token,
          mcp_token_updated_at: res.updated_at,
        };
        this.showSnackbar(t('toast.rotatedMcp'));
      }
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private async handleUpdateFeedToken(
    e: CustomEvent<{ token: string; onSettled?: (ok: boolean) => void }>,
  ) {
    try {
      const res = await api.updateFeedToken(e.detail.token);
      this.securitySettings = {
        ...this.securitySettings,
        feed_token: res.token,
        feed_token_updated_at: res.updated_at,
      };
      const { channels } = await api.listChannels();
      this.channels = channels;
      this.showSnackbar(t('toast.updatedFeed'));
      e.detail.onSettled?.(true);
    } catch (err) {
      e.detail.onSettled?.(false);
      this.handleApiError(err);
    }
  }

  private async handleToggleMcpToken(
    e: CustomEvent<{ enabled: boolean; onSettled?: (ok: boolean) => void }>,
  ) {
    try {
      const res = await api.setMcpTokenEnabled(e.detail.enabled);
      this.securitySettings = {
        ...this.securitySettings,
        mcp_token: res.token,
        mcp_token_enabled: res.enabled,
      };
      this.showSnackbar(res.enabled ? t('toast.mcpEnabled') : t('toast.mcpDisabled'));
      e.detail.onSettled?.(true);
    } catch (err) {
      e.detail.onSettled?.(false);
      this.handleApiError(err);
    }
  }

  private async handleUpdateAccount(
    e: CustomEvent<{
      username: string;
      currentPassword: string;
      newPassword?: string;
      onSuccess?: () => void;
    }>,
  ) {
    try {
      const { onSuccess, ...accountPayload } = e.detail;
      const res = await api.updateAccount(accountPayload);
      this.securitySettings = {
        ...this.securitySettings,
        username: res.username,
      };
      this.showSnackbar(
        e.detail.newPassword ? t('toast.accountPwdUpdated') : t('toast.accountUpdated'),
      );
      onSuccess?.();
    } catch (err) {
      this.handleApiError(err);
    }
  }

  private matchesSearch(ch: ChannelModel, q: string): boolean {
    if (!q) return true;
    return (
      ch.title.toLowerCase().includes(q) ||
      ch.slug.toLowerCase().includes(q) ||
      ch.description.toLowerCase().includes(q) ||
      ch.tags.some((t) => t.toLowerCase().includes(q))
    );
  }

  private get filteredChannels(): ChannelModel[] {
    const q = this.searchQuery.trim().toLowerCase();
    return this.channels.filter((ch) => {
      if (this.statusFilter !== 'all' && ch.status !== this.statusFilter) return false;
      return this.matchesSearch(ch, q);
    });
  }

  private get hiddenArchivedMatchesCount(): number {
    const q = this.searchQuery.trim().toLowerCase();
    if (!q || (this.statusFilter !== 'active' && this.statusFilter !== 'paused')) return 0;
    return this.channels.filter((ch) => ch.status === 'archived' && this.matchesSearch(ch, q))
      .length;
  }

  private get searchSuggestions(): Array<
    | { kind: 'channel'; slug: string; title: string; status: ChannelStatus }
    | { kind: 'tag'; tag: string; count: number }
  > {
    const q = this.searchQuery.trim().toLowerCase();
    const matchedChannels = this.channels
      .filter((ch) => this.matchesSearch(ch, q))
      .slice(0, 4)
      .map((ch) => ({
        kind: 'channel' as const,
        slug: ch.slug,
        title: ch.title,
        status: ch.status,
      }));

    const tagCounts = new Map<string, number>();
    for (const ch of this.channels) {
      for (const t of ch.tags) {
        if (!q || t.toLowerCase().includes(q)) {
          tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
        }
      }
    }
    const matchedTags = Array.from(tagCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 4)
      .map(([tag, count]) => ({ kind: 'tag' as const, tag, count }));

    return [...matchedChannels, ...matchedTags];
  }

  private applySuggestion(
    item:
      | { kind: 'channel'; slug: string; title: string; status: ChannelStatus }
      | { kind: 'tag'; tag: string; count: number },
  ) {
    this.searchFocused = false;
    this.activeSuggestionIdx = -1;
    if (item.kind === 'channel') {
      this.openChannel(item.slug);
    } else {
      this.searchQuery = item.tag;
    }
  }

  private handleSearchKeydown(e: KeyboardEvent) {
    const items = this.searchSuggestions;
    if (e.key === 'Escape') {
      this.searchFocused = false;
      this.activeSuggestionIdx = -1;
      (e.target as HTMLInputElement).blur();
      return;
    }
    if (!this.searchFocused || items.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.activeSuggestionIdx = (this.activeSuggestionIdx + 1) % items.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.activeSuggestionIdx = (this.activeSuggestionIdx - 1 + items.length) % items.length;
    } else if (e.key === 'Enter' && this.activeSuggestionIdx >= 0) {
      const selected = items[this.activeSuggestionIdx];
      if (selected) {
        e.preventDefault();
        this.applySuggestion(selected);
      }
    }
  }

  private renderNavItems() {
    const items: Array<{ id: NavSection; icon: string; label: string }> = [
      { id: 'channels', icon: 'rss_feed', label: t('nav.channels') },
      { id: 'global', icon: 'description', label: t('nav.instructions') },
      { id: 'oauth', icon: 'shield', label: t('nav.security') },
    ];
    return items.map(
      (item) => html`
        <button
          type="button"
          class="nav-item ${this.section === item.id ? 'active' : ''}"
          aria-current=${this.section === item.id ? 'page' : nothing}
          @click=${() => this.navigateTo(item.id, null)}
        >
          <span class="nav-indicator">
            <md-ripple></md-ripple>
            <md-icon aria-hidden="true">${item.icon}</md-icon>
          </span>
          <span class="nav-label">${item.label}</span>
        </button>
      `,
    );
  }

  private renderEmptyState(archivedCount: number) {
    if (this.channels.length === 0) {
      return html`
        <div class="empty-state">
          <md-icon aria-hidden="true">rss_feed</md-icon>
          <span>${t('channels.empty')}</span>
        </div>
      `;
    }

    if (this.statusFilter === 'archived' && archivedCount === 0 && !this.searchQuery.trim()) {
      return html`
        <div class="empty-state">
          <md-icon aria-hidden="true">inventory_2</md-icon>
          <span>${t('channels.empty')}</span>
        </div>
      `;
    }

    return html`
      <div class="empty-state">
        <md-icon aria-hidden="true">search_off</md-icon>
        <span>${t('channels.emptyFiltered')}</span>
      </div>
    `;
  }

  private renderChannelsOverview() {
    const list = this.filteredChannels;
    const activeCount = this.channels.filter((c) => c.status === 'active').length;
    const pausedCount = this.channels.filter((c) => c.status === 'paused').length;
    const archivedCount = this.channels.filter((c) => c.status === 'archived').length;
    const hiddenArchivedMatches = this.hiddenArchivedMatchesCount;

    return html`
      <div class="page-header">
        <div class="page-title-group">
          <h1>${t('channels.title')}</h1>
          <span class="count-badge">${list.length}</span>
        </div>

        <div class="search-box-wrap">
          <div class="channel-search" role="search">
            <md-icon class="search-leading" aria-hidden="true">search</md-icon>
            <input
              type="search"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded=${String(this.searchFocused)}
              aria-controls="channel-search-listbox"
              placeholder=${t('channels.searchPlaceholder')}
              aria-label=${t('channels.searchPlaceholder')}
              .value=${this.searchQuery}
              @focus=${() => {
                this.searchFocused = true;
                this.activeSuggestionIdx = -1;
              }}
              @blur=${() => {
                this.searchFocused = false;
                this.activeSuggestionIdx = -1;
              }}
              @keydown=${this.handleSearchKeydown}
              @input=${(e: Event) => {
                this.searchQuery = (e.target as HTMLInputElement).value;
                this.searchFocused = true;
                this.activeSuggestionIdx = -1;
              }}
            />
            ${this.searchQuery
              ? html`
                  <md-icon-button
                    aria-label=${t('channels.clearSearch')}
                    title=${t('channels.clearSearch')}
                    @mousedown=${(e: Event) => e.preventDefault()}
                    @click=${() => {
                      this.searchQuery = '';
                      this.activeSuggestionIdx = -1;
                    }}
                  >
                    <md-icon aria-hidden="true">close</md-icon>
                  </md-icon-button>
                `
              : null}
          </div>

          ${this.searchFocused
            ? (() => {
                const suggestions = this.searchSuggestions;
                const channelItems = suggestions.filter((s) => s.kind === 'channel');
                const tagItems = suggestions.filter((s) => s.kind === 'tag');
                return html`
                  <div
                    id="channel-search-listbox"
                    class="search-dropdown"
                    role="listbox"
                    aria-label=${t('channels.suggestionsAria')}
                  >
                    ${suggestions.length === 0
                      ? html`<div class="sug-empty">${t('channels.noMatches')}</div>`
                      : html`
                          ${channelItems.length > 0
                            ? html`
                                <div class="sug-group-label">${t('channels.groupChannels')}</div>
                                ${channelItems.map((item, idx) => html`
                                  <button
                                    type="button"
                                    role="option"
                                    aria-selected=${String(this.activeSuggestionIdx === idx)}
                                    class="sug-item ${this.activeSuggestionIdx === idx ? 'highlighted' : ''}"
                                    @mousedown=${(e: Event) => e.preventDefault()}
                                    @click=${() => this.applySuggestion(item)}
                                  >
                                    <span class="sug-left">
                                      <md-icon aria-hidden="true">rss_feed</md-icon>
                                      <span class="sug-title">${item.title}</span>
                                    </span>
                                    <span class="sug-meta">${item.slug}</span>
                                  </button>
                                `)}
                              `
                            : null}
                          ${tagItems.length > 0
                            ? html`
                                <div class="sug-group-label">${t('channels.groupTags')}</div>
                                ${tagItems.map((item, tIdx) => {
                                  const flatIdx = channelItems.length + tIdx;
                                  return html`
                                    <button
                                      type="button"
                                      role="option"
                                      aria-selected=${String(this.activeSuggestionIdx === flatIdx)}
                                      class="sug-item ${this.activeSuggestionIdx === flatIdx ? 'highlighted' : ''}"
                                      @mousedown=${(e: Event) => e.preventDefault()}
                                      @click=${() => this.applySuggestion(item)}
                                    >
                                      <span class="sug-left">
                                        <md-icon aria-hidden="true">tag</md-icon>
                                        <span class="sug-title">${item.tag}</span>
                                      </span>
                                      <span class="sug-meta">
                                        ${t('channels.tagChannelCount', { count: item.count })}
                                      </span>
                                    </button>
                                  `;
                                })}
                              `
                            : null}
                        `}
                  </div>
                `;
              })()
            : null}
        </div>

        <div class="header-actions">
          <md-outlined-button @click=${this.handleExportOpml}>
            <md-icon slot="icon" aria-hidden="true">download</md-icon>
            ${t('channels.exportOpml')}
          </md-outlined-button>
          <md-filled-button @click=${() => this.createDialog?.open()}>
            <md-icon slot="icon" aria-hidden="true">add</md-icon>
            ${t('channels.newChannel')}
          </md-filled-button>
        </div>
      </div>

      <div class="filter-row">
        <div class="filter-chips" role="group">
          ${(
            [
              ['all', t('channels.filterAll'), this.channels.length],
              ['active', t('channels.filterActive'), activeCount],
              ['paused', t('channels.filterPaused'), pausedCount],
              ['archived', t('channels.filterArchived'), archivedCount],
            ] as Array<[StatusFilter, string, number]>
          ).map(
            ([val, label, count]) => html`
              <button
                type="button"
                class="status-chip ${this.statusFilter === val ? 'selected' : ''}"
                aria-pressed=${String(this.statusFilter === val)}
                @click=${() => (this.statusFilter = val)}
              >
                <md-ripple></md-ripple>
                ${this.statusFilter === val
                  ? html`<md-icon class="chip-check" aria-hidden="true">check</md-icon>`
                  : null}
                <span>${label}</span>
                <span class="chip-badge">${count}</span>
              </button>
            `,
          )}
        </div>
      </div>

      ${hiddenArchivedMatches > 0
        ? html`
            <button
              type="button"
              class="archived-hint-btn"
              @click=${() => (this.statusFilter = 'archived')}
            >
              <md-icon aria-hidden="true">inventory_2</md-icon>
              <span>${t('channels.hiddenArchivedHint', { count: hiddenArchivedMatches })}</span>
            </button>
          `
        : null}

      ${list.length === 0
        ? this.renderEmptyState(archivedCount)
        : html`
            <div class="table-surface" role="table" aria-label=${t('channels.title')}>
              <div role="rowgroup">
                <div class="table-head" role="row">
                  <div role="columnheader">${t('channels.colChannel')}</div>
                  <div role="columnheader">${t('channels.colCapacity')}</div>
                  <div class="head-updated" role="columnheader">${t('channels.colLastPublished')}</div>
                  <div class="head-status" role="columnheader">${t('channels.colStatus')}</div>
                  <div class="head-actions" role="columnheader">${t('channels.colActions')}</div>
                </div>
              </div>

              <div role="rowgroup">
                ${list.map(
                  (ch) => html`
                    <div
                      class="channel-row ${ch.status === 'paused' ? 'is-paused' : ''} ${ch.status === 'archived' ? 'is-archived' : ''}"
                      role="row"
                      @click=${(e: MouseEvent) => this.handleRowClick(e, ch.slug)}
                    >
                      <md-ripple></md-ripple>

                      <!-- Col 1: Channel -->
                      <div class="col-channel" role="cell">
                        <div class="row-title-line">
                          <button
                            type="button"
                            class="row-title-btn"
                            @click=${() => this.openChannel(ch.slug)}
                          >
                            ${ch.title}
                          </button>
                          <span class="row-slug" title=${ch.slug}>${ch.slug}</span>
                          <span class="row-updated-inline">
                            · ${ch.status === 'archived' ? '-' : formatRelativeTime(ch.last_published_at)}
                          </span>
                        </div>
                        <p class="row-desc">${ch.description}</p>
                        ${ch.tags.length > 0
                          ? html`
                              <div class="row-tags">
                                ${ch.tags.map((t) => html`<span class="tag">#${t}</span>`)}
                              </div>
                            `
                          : null}
                      </div>

                      <!-- Col 2: Capacity -->
                      <div class="col-capacity" role="cell">
                        <span class="cap-ring">
                          <md-circular-progress
                            aria-label=${t('channels.capacityAria', { used: ch.item_count, max: ch.max_items })}
                            value=${Math.min(1, ch.item_count / Math.max(1, ch.max_items))}
                          ></md-circular-progress>
                        </span>
                        <div class="cap-nums">
                          <span class="cap-current">${ch.item_count}</span>
                          <span>/ ${ch.max_items}</span>
                        </div>
                      </div>

                      <!-- Col 3: Last Published -->
                      <div class="col-updated" role="cell">
                        ${ch.status === 'archived' ? '-' : formatRelativeTime(ch.last_published_at)}
                      </div>

                      <!-- Col 4: Status Switch / Archived Badge -->
                      <div class="col-status" role="cell">
                        ${ch.status === 'archived'
                          ? html`
                              <span class="status-badge">
                                <span class="status-dot" aria-hidden="true"></span>
                                ${t('channels.filterArchived')}
                              </span>
                            `
                          : html`
                              <md-switch
                                icons
                                show-only-selected-icon
                                aria-label=${ch.title}
                                title=${ch.status === 'active'
                                  ? t('channels.switchActiveTitle')
                                  : t('channels.switchPausedTitle')}
                                ?selected=${ch.status === 'active'}
                                @change=${(e: Event) => {
                                  const sw = e.target as MdSwitch;
                                  const selected = sw.selected;
                                  void this.setChannelStatusBySlug(
                                    ch.slug,
                                    selected ? 'active' : 'paused',
                                  ).then((ok) => {
                                    if (!ok) sw.selected = ch.status === 'active';
                                  });
                                }}
                              ></md-switch>
                            `}
                      </div>

                      <!-- Col 5: Actions -->
                      <div class="col-actions" role="cell">
                        ${ch.status === 'archived'
                          ? html`
                              <md-icon-button
                                aria-label=${t('channels.unarchiveChannel')}
                                title=${t('channels.unarchiveChannel')}
                                @click=${() => this.unarchiveChannelBySlug(ch.slug)}
                              >
                                <md-icon aria-hidden="true">unarchive</md-icon>
                              </md-icon-button>
                              <md-icon-button
                                class="archive-icon-btn"
                                aria-label=${t('channels.deleteChannel')}
                                title=${t('channels.deleteChannel')}
                                @click=${() => {
                                  this.pendingDeleteChannel = ch;
                                  this.rowDeleteDialog?.show();
                                }}
                              >
                                <md-icon aria-hidden="true">delete_forever</md-icon>
                              </md-icon-button>
                            `
                          : html`
                              <md-icon-button
                                aria-label=${t('channels.copyRss')}
                                title=${t('channels.copyRss')}
                                @click=${() => this.handleCopy('RSS', ch.feed_url, `rss:${ch.slug}`)}
                              >
                                <md-icon aria-hidden="true">
                                  ${this.copiedKey === `rss:${ch.slug}` ? 'check' : 'rss_feed'}
                                </md-icon>
                              </md-icon-button>
                              <md-icon-button
                                class="archive-icon-btn"
                                aria-label=${t('channels.archiveChannel')}
                                title=${t('channels.archiveChannel')}
                                @click=${() => {
                                  this.pendingArchiveChannel = ch;
                                  this.rowArchiveDialog?.show();
                                }}
                              >
                                <md-icon aria-hidden="true">archive</md-icon>
                              </md-icon-button>
                            `}
                      </div>
                    </div>
                  `,
                )}
              </div>
            </div>
          `}
    `;
  }

  render() {
    if (this.authLoading) {
      return html`
        <div class="auth-loading">
          <md-circular-progress indeterminate aria-label=${t('common.loading')}></md-circular-progress>
        </div>
      `;
    }

    if (this.oauthAuthorizeParams) {
      const p = this.oauthAuthorizeParams;
      return html`
        <rss-oauth-authorize-view
          .authenticated=${this.authenticated}
          .darkTheme=${this.darkTheme}
          .seedColor=${this.seedColor}
          .clientName=${p.clientName}
          .clientId=${p.clientId}
          .redirectUri=${p.redirectUri}
          .scope=${p.scope}
          .oauthState=${p.state}
          .codeChallenge=${p.codeChallenge}
          .codeChallengeMethod=${p.codeChallengeMethod}
          @toggle-theme=${() => this.applyTheme(!this.darkTheme)}
          @change-seed-color=${(e: CustomEvent<{ hex: string }>) =>
            this.applySeedColor(e.detail.hex)}
          @login-success=${() => {
            this.authenticated = true;
            void this.loadAllData();
          }}
          @exit-oauth-authorize=${() => {
            this.oauthAuthorizeParams = null;
            this.navigateTo('oauth', null);
          }}
        ></rss-oauth-authorize-view>
      `;
    }

    if (!this.authenticated) {
      return html`
        <rss-login-view
          .setupMode=${this.setupMode}
          .darkTheme=${this.darkTheme}
          .seedColor=${this.seedColor}
          @toggle-theme=${() => this.applyTheme(!this.darkTheme)}
          @change-seed-color=${(e: CustomEvent<{ hex: string }>) =>
            this.applySeedColor(e.detail.hex)}
          @already-initialized=${() => {
            this.setupMode = false;
          }}
          @setup-success=${() => {
            this.setupMode = false;
            this.authenticated = true;
            this.navigateTo('channels', null);
            void this.loadAllData();
            this.showSnackbar(t('toast.setupDone'));
          }}
          @login-success=${() => {
            this.authenticated = true;
            void this.loadAllData();
            this.showSnackbar(t('toast.loggedIn'));
          }}
        ></rss-login-view>
      `;
    }

    const selectedChannel = this.selectedSlug
      ? this.channels.find((c) => c.slug === this.selectedSlug) ?? null
      : null;

    const archivedSlugs = this.channels
      .filter((c) => c.status === 'archived')
      .map((c) => c.slug);

    return html`
      <div
        class="app-shell ${this.darkTheme ? 'is-dark' : ''}"
        @copy-text=${(e: CustomEvent<{ label: string; text: string }>) =>
          this.handleCopy(e.detail.label, e.detail.text)}
        @create-channel=${this.handleCreateChannel}
        @update-channel=${this.handleUpdateChannel}
        @change-channel-status=${this.handleChannelStatus}
        @unarchive-channel=${this.handleUnarchiveChannel}
        @delete-archived-channel=${this.handleDeleteArchivedChannel}
        @rollback-channel=${this.handleRollbackChannel}
        @save-global-instructions=${this.handleSaveGlobalInstructions}
        @revoke-oauth=${this.handleRevokeOAuth}
        @revoke-all-oauth=${this.handleRevokeAllOAuth}
        @rotate-token=${this.handleRotateToken}
        @update-feed-token=${this.handleUpdateFeedToken}
        @toggle-mcp-token=${this.handleToggleMcpToken}
        @update-account=${this.handleUpdateAccount}
        @back-to-channels=${() => this.navigateTo('channels', null)}
      >
        <a class="skip-link" href="#main-content" @click=${this.handleSkipToMain}>
          ${t('common.skipToMain')}
        </a>

        <header class="top-bar">
          <button
            type="button"
            class="brand-btn"
            aria-label=${t('common.home')}
            @click=${() => this.navigateTo('channels', null)}
          >
            <svg class="brand-icon" viewBox="0 0 64 64" fill="none" aria-hidden="true">
              <g
                transform="translate(3 4) scale(1.68)"
                stroke="currentColor"
                stroke-width="2.1"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M12 8V4H8" />
                <rect width="16" height="12" x="4" y="8" rx="2" />
                <path d="M2 14h2" />
                <path d="M20 14h2" />
                <path d="M15 13v2" />
                <path d="M9 13v2" />
              </g>
              <g
                transform="translate(26 26) scale(1.52)"
                stroke="var(--md-sys-color-primary)"
                stroke-width="2.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M4 11a9 9 0 0 1 9 9" />
                <path d="M4 4a16 16 0 0 1 16 16" />
                <circle cx="5" cy="19" r="1.4" fill="var(--md-sys-color-primary)" />
              </g>
            </svg>
            <rss-brand-badge></rss-brand-badge>
          </button>

          <div class="top-right">
            <rss-theme-toolbar
              .darkTheme=${this.darkTheme}
              .seedColor=${this.seedColor}
              @toggle-theme=${() => this.applyTheme(!this.darkTheme)}
              @change-seed-color=${(e: CustomEvent<{ hex: string }>) =>
                this.applySeedColor(e.detail.hex)}
            ></rss-theme-toolbar>
            <md-icon-button
              aria-label=${t('theme.logout')}
              title=${t('theme.logout')}
              @click=${() =>
                this.runWithDirtyGuard(() => {
                  void api.logout().finally(() => {
                    this.resetSessionState();
                  });
                })}
            >
              <md-icon aria-hidden="true">logout</md-icon>
            </md-icon-button>
          </div>
        </header>

        <div class="app-body">
          <nav class="nav-rail" aria-label=${t('nav.aria')}>
            ${this.renderNavItems()}
          </nav>

          <main id="main-content" class="content" tabindex="-1">
            ${this.section === 'channels'
              ? selectedChannel
                ? html`
                    ${this.detailLoadingSlug === selectedChannel.slug
                      ? html`
                          <md-linear-progress
                            class="detail-progress"
                            indeterminate
                            aria-label=${t('common.loading')}
                          ></md-linear-progress>
                        `
                      : null}
                    <rss-channel-detail-view
                      .channel=${selectedChannel}
                      .revisions=${this.revisionsBySlug[selectedChannel.slug] ?? []}
                      .items=${this.itemsBySlug[selectedChannel.slug] ?? []}
                    ></rss-channel-detail-view>
                  `
                : this.renderChannelsOverview()
              : this.section === 'global'
                ? html`
                    <rss-global-instructions-view
                      .model=${this.globalInstructions}
                    ></rss-global-instructions-view>
                  `
                : html`
                    <rss-oauth-view
                      .grants=${this.oauthGrants}
                      .security=${this.securitySettings}
                    ></rss-oauth-view>
                  `}
          </main>
        </div>

        <rss-channel-create-dialog
          .existingSlugs=${this.channels.map((c) => c.slug)}
          .archivedSlugs=${archivedSlugs}
        ></rss-channel-create-dialog>

        <md-dialog id="row-archive-dialog">
          <div slot="headline">
            ${t('detail.archiveHeadline', { title: this.pendingArchiveChannel?.title ?? '' })}
          </div>
          <div slot="content">${t('detail.archiveContent')}</div>
          <div slot="actions">
            <md-outlined-button @click=${() => this.rowArchiveDialog?.close()}>
              ${t('common.cancel')}
            </md-outlined-button>
            <md-filled-button
              class="danger-btn"
              @click=${() => {
                if (this.pendingArchiveChannel) {
                  void this.setChannelStatusBySlug(this.pendingArchiveChannel.slug, 'archived');
                }
                this.pendingArchiveChannel = null;
                this.rowArchiveDialog?.close();
              }}
            >
              ${t('common.archive')}
            </md-filled-button>
          </div>
        </md-dialog>

        <md-dialog id="row-delete-dialog">
          <div slot="headline">
            ${t('detail.deleteHeadline', { title: this.pendingDeleteChannel?.title ?? '' })}
          </div>
          <div slot="content">${t('detail.deleteContent')}</div>
          <div slot="actions">
            <md-outlined-button @click=${() => this.rowDeleteDialog?.close()}>
              ${t('common.cancel')}
            </md-outlined-button>
            <md-filled-button
              class="danger-btn"
              @click=${() => {
                if (this.pendingDeleteChannel) {
                  void this.deleteArchivedChannelBySlug(this.pendingDeleteChannel);
                }
                this.pendingDeleteChannel = null;
                this.rowDeleteDialog?.close();
              }}
            >
              ${t('common.delete')}
            </md-filled-button>
          </div>
        </md-dialog>

        <md-dialog
          id="dirty-guard-dialog"
          @closed=${() => {
            if (this.pendingNavCancel) {
              this.pendingNavCancel();
              this.pendingNavCancel = null;
            }
            this.pendingNavAction = null;
          }}
        >
          <div slot="headline">${t('dirty.headline')}</div>
          <div slot="content">${t('dirty.content')}</div>
          <div slot="actions">
            <md-outlined-button @click=${() => this.dirtyDialog?.close()}>
              ${t('common.cancel')}
            </md-outlined-button>
            <md-filled-button
              class="danger-btn"
              @click=${() => {
                const act = this.pendingNavAction;
                this.pendingNavAction = null;
                this.pendingNavCancel = null;
                this.dirtyDialog?.close();
                act?.();
              }}
            >
              ${t('common.discard')}
            </md-filled-button>
          </div>
        </md-dialog>

        <div class="snackbar-host" role="status" aria-live="polite" aria-atomic="true">
          ${this.snackbarMessage
            ? html`
                <div class="snackbar ${this.snackbarError ? 'is-error' : ''}">
                  <span>${this.snackbarMessage}</span>
                </div>
              `
            : null}
        </div>
      </div>
    `;
  }
}
