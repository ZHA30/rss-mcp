import { LitElement, css, html } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { MdDialog } from '@material/web/dialog/dialog.js';
import type { MdSwitch } from '@material/web/switch/switch.js';
import type { MdTabs } from '@material/web/tabs/tabs.js';
import type { OAuthClientGrant, SecuritySettingsModel } from '../types';
import { formatDaysUntil, formatRelativeTime } from '../format';
import { LocaleController, t } from '../i18n';
import { sharedActionStyles, sharedReducedMotionStyles } from '../styles/shared';

type RotateTarget = 'feed' | 'mcp' | null;

@customElement('rss-oauth-view')
export class RssOauthView extends LitElement {
  readonly i18n = new LocaleController(this);
  @property({ type: Array }) grants: OAuthClientGrant[] = [];
  @property({ type: Object }) security!: SecuritySettingsModel;

  @query('#revoke-dialog') private revokeDialog!: MdDialog;
  @query('#rotate-dialog') private rotateDialog!: MdDialog;
  @query('#edit-feed-token-dialog') private editFeedTokenDialog!: MdDialog;

  @state() private activeTab = 0;
  @state() private pendingRevoke: OAuthClientGrant | 'all' | null = null;
  @state() private pendingRotate: RotateTarget = null;
  @state() private showFeedToken = false;
  @state() private showMcpToken = false;
  @state() private draftFeedToken = '';
  @state() private feedTokenError = '';
  @state() private submittingFeedToken = false;

  // Account password form
  @state() private editUsername = '';
  @state() private currentPassword = '';
  @state() private newPassword = '';
  @state() private confirmPassword = '';
  @state() private showCurrentPwd = false;
  @state() private showNewPwd = false;
  @state() private showConfirmPwd = false;
  @state() private accountError = '';
  @state() private currentPasswordError = '';
  @state() private newPasswordError = '';
  @state() private confirmError = '';

  willUpdate(changed: Map<PropertyKey, unknown>) {
    if (changed.has('security') && this.security) {
      const prev = changed.get('security') as SecuritySettingsModel | undefined;
      const prevUsername = prev?.username;
      // Sync unless the user has diverged from the previously known server value.
      if (!this.editUsername || this.editUsername === prevUsername) {
        this.editUsername = this.security.username;
      }
    }
  }

  static styles = [
    sharedActionStyles,
    sharedReducedMotionStyles,
    css`
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    :host {
      display: flex;
      flex-direction: column;
      gap: 18px;
    }

    .header {
      min-height: 40px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }

    .title-group {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }

    h1 {
      margin: 0;
      font: var(--md-sys-typescale-headline-small);
      letter-spacing: -0.02em;
    }

    h1:lang(zh-CN) {
      letter-spacing: 0;
    }

    .surface-card {
      border-radius: var(--md-sys-shape-corner-large);
      background: var(--app-card-surface, var(--md-sys-color-surface-container-lowest));
      border: 1px solid var(--md-sys-color-outline-variant);
      overflow: hidden;
    }

    md-tabs {
      --md-primary-tab-container-color: transparent;
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
    }

    /* Key Management Tab */
    .key-section {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 20px;
    }

    .key-section:not(:last-child) {
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
    }

    .key-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }

    .key-meta {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }

    .key-icon-wrap {
      width: 38px;
      height: 38px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .key-icon-wrap.is-muted {
      background: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface-variant);
    }

    .key-icon-wrap md-icon {
      --md-icon-size: 20px;
    }

    .key-titles {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .key-name {
      font: var(--md-sys-typescale-title-medium);
      color: var(--md-sys-color-on-surface);
    }

    .key-sub {
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface-variant);
    }

    .key-bar {
      display: flex;
      align-items: center;
      gap: 12px;
      padding-left: 50px;
    }

    .key-token-box {
      flex: 1;
      display: flex;
      align-items: center;
      gap: 2px;
      min-width: 0;
      height: 44px;
      padding: 0 6px 0 14px;
      border-radius: var(--md-sys-shape-corner-medium);
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid var(--md-sys-color-outline-variant);
    }

    .token-value {
      flex: 1;
      min-width: 0;
      font-family: var(--md-ref-typeface-mono);
      font-size: 13px;
      color: var(--md-sys-color-on-surface);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      user-select: all;
    }

    .key-bar md-outlined-button {
      flex-shrink: 0;
    }

    /* OAuth Table Tab */
    .table-head,
    .grant-row {
      display: grid;
      grid-template-columns: minmax(220px, 2.2fr) 104px 116px 124px 52px;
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

    .grant-row {
      padding-top: 14px;
      padding-bottom: 14px;
      transition: background-color 140ms ease;
    }

    .grant-row:not(:last-child) {
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
    }

    .grant-row:hover {
      background: var(--md-sys-color-surface-container-low);
    }

    .col-client {
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .client-icon-wrap {
      width: 36px;
      height: 36px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface-variant);
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .client-icon-wrap md-icon {
      font-size: 18px;
      width: 18px;
      height: 18px;
    }

    .client-info {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }

    .client-name {
      font: var(--md-sys-typescale-title-medium);
      color: var(--md-sys-color-on-surface);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .client-sub {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 10px;
      font: var(--md-sys-typescale-body-small);
      color: var(--md-sys-color-on-surface-variant);
    }

    .client-active-inline {
      display: none;
      font-variant-numeric: tabular-nums;
    }

    .mono {
      font-family: var(--md-ref-typeface-mono);
      overflow-wrap: anywhere;
      word-break: break-all;
    }

    .head-scopes,
    .head-active,
    .head-expires,
    .head-actions {
      text-align: center;
    }

    .col-scopes {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 6px;
    }

    .scope-pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: var(--md-sys-shape-corner-small);
      background: var(--md-sys-color-surface-container-highest);
      color: var(--md-sys-color-on-surface-variant);
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
    }

    .col-time {
      font-family: var(--md-ref-typeface-plain);
      font-size: 14px;
      line-height: 20px;
      color: var(--md-sys-color-on-surface-variant);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      text-align: center;
    }

    .col-actions {
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .revoke-icon-btn {
      --md-icon-button-icon-color: var(--md-sys-color-error);
      --md-icon-button-hover-icon-color: var(--md-sys-color-error);
      --md-icon-button-focus-icon-color: var(--md-sys-color-error);
      --md-icon-button-pressed-icon-color: var(--md-sys-color-error);
      --md-icon-button-hover-state-layer-color: var(--md-sys-color-error);
      --md-icon-button-pressed-state-layer-color: var(--md-sys-color-error);
    }

    .empty {
      padding: 48px 24px;
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      color: var(--md-sys-color-on-surface-variant);
    }

    .empty md-icon {
      font-size: 36px;
      width: 36px;
      height: 36px;
      opacity: 0.7;
    }

    /* Account Tab */
    .account-form {
      padding: 24px 20px;
      display: flex;
      flex-direction: column;
      gap: 20px;
    }

    .form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      align-items: start;
    }

    md-outlined-text-field {
      width: 100%;
    }

    .form-footer {
      display: flex;
      justify-content: flex-end;
      gap: 10px;
      padding-top: 16px;
      border-top: 1px solid var(--md-sys-color-outline-variant);
    }

    @media (max-width: 960px) and (min-width: 821px) {
      .table-head,
      .grant-row {
        grid-template-columns: minmax(180px, 2fr) 96px 116px 52px;
      }
      .head-active,
      .col-active {
        display: none;
      }
      .client-active-inline {
        display: inline;
      }
    }

    @media (max-width: 820px) {
      .key-section {
        padding: 16px;
      }

      .key-bar {
        padding-left: 0;
        flex-wrap: wrap;
      }

      .key-token-box {
        width: 100%;
      }

      .table-head {
        display: none;
      }

      .grant-row {
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas:
          'client actions'
          'scopes expires'
          'active active';
        gap: 8px 12px;
        padding: 14px 16px;
      }
      .col-client {
        grid-area: client;
      }
      .col-scopes {
        grid-area: scopes;
        justify-content: flex-start;
      }
      .col-active {
        grid-area: active;
        font-size: 13px;
        text-align: left;
      }
      .col-expires {
        grid-area: expires;
        font-size: 13px;
        justify-self: end;
        text-align: right;
      }
      .col-actions {
        grid-area: actions;
        margin-left: 0;
        justify-content: flex-end;
      }

      .form-grid {
        grid-template-columns: 1fr;
      }
    }
  `,
  ];

  private maskToken(token: string): string {
    if (!token) return '—';
    if (token.length <= 8) return '••••••••';
    return `${token.slice(0, 6)}••••••••••••${token.slice(-4)}`;
  }

  private emitCopy(label: string, text: string) {
    this.dispatchEvent(
      new CustomEvent('copy-text', {
        detail: { label, text },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private askRevoke(target: OAuthClientGrant | 'all') {
    this.pendingRevoke = target;
    this.revokeDialog?.show();
  }

  private confirmRevoke() {
    if (!this.pendingRevoke) return;
    if (this.pendingRevoke === 'all') {
      this.dispatchEvent(new CustomEvent('revoke-all-oauth', { bubbles: true, composed: true }));
    } else {
      this.dispatchEvent(
        new CustomEvent('revoke-oauth', {
          detail: { id: this.pendingRevoke.id, name: this.pendingRevoke.client_name },
          bubbles: true,
          composed: true,
        }),
      );
    }
    this.pendingRevoke = null;
    this.revokeDialog?.close();
  }

  private askRotate(target: RotateTarget) {
    this.pendingRotate = target;
    this.rotateDialog?.show();
  }

  private confirmRotate() {
    if (!this.pendingRotate) return;
    this.dispatchEvent(
      new CustomEvent('rotate-token', {
        detail: { target: this.pendingRotate },
        bubbles: true,
        composed: true,
      }),
    );
    this.pendingRotate = null;
    this.rotateDialog?.close();
  }

  private openEditFeedToken() {
    this.draftFeedToken = this.security?.feed_token ?? '';
    this.feedTokenError = '';
    this.submittingFeedToken = false;
    this.editFeedTokenDialog?.show();
  }

  private handleSaveFeedToken(e: Event) {
    e.preventDefault();
    if (this.submittingFeedToken) return;
    const trimmed = this.draftFeedToken.trim();
    if (!trimmed) {
      this.feedTokenError = t('security.errTokenRequired');
      return;
    }
    if (trimmed.length < 8) {
      this.feedTokenError = t('security.errTokenMin');
      return;
    }
    if (/\s/.test(trimmed)) {
      this.feedTokenError = t('security.errTokenSpace');
      return;
    }
    this.submittingFeedToken = true;
    this.dispatchEvent(
      new CustomEvent('update-feed-token', {
        detail: {
          token: trimmed,
          onSettled: (ok: boolean) => {
            this.submittingFeedToken = false;
            if (ok) {
              this.editFeedTokenDialog?.close();
            }
          },
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handleToggleMcpToken(e: Event) {
    const sw = e.target as MdSwitch;
    this.dispatchEvent(
      new CustomEvent('toggle-mcp-token', {
        detail: {
          enabled: sw.selected,
          onSettled: (ok: boolean) => {
            if (!ok) {
              sw.selected = this.security.mcp_token_enabled;
            }
          },
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handleSaveAccount(e: Event) {
    e.preventDefault();
    this.accountError = '';
    this.currentPasswordError = '';
    this.newPasswordError = '';
    this.confirmError = '';

    const user = this.editUsername.trim();
    if (!user) {
      this.accountError = t('auth.errUsernameRequired');
      return;
    }
    if (!this.currentPassword) {
      this.currentPasswordError = t('security.errCurrentPwd');
      return;
    }
    if (this.newPassword && this.newPassword.length < 8) {
      this.newPasswordError = t('security.errNewPwdMin');
      return;
    }
    if (this.newPassword && this.newPassword !== this.confirmPassword) {
      this.confirmError = t('security.errNewPwdMismatch');
      return;
    }

    this.dispatchEvent(
      new CustomEvent('update-account', {
        detail: {
          username: user,
          currentPassword: this.currentPassword,
          newPassword: this.newPassword || undefined,
          onSuccess: () => this.clearPasswordFields(),
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** Clear password inputs; call only after the account update API succeeded. */
  clearPasswordFields() {
    this.currentPassword = '';
    this.newPassword = '';
    this.confirmPassword = '';
    this.currentPasswordError = '';
    this.newPasswordError = '';
    this.confirmError = '';
  }

  private renderKeysPanel() {
    const sec = this.security;
    if (!sec) return null;

    return html`
      <div role="tabpanel" id="panel-keys" aria-labelledby="tab-keys">
        <div class="key-section">
          <div class="key-head">
            <div class="key-meta">
              <span class="key-icon-wrap" aria-hidden="true">
                <md-icon>rss_feed</md-icon>
              </span>
              <div class="key-titles">
                <span class="key-name">${t('security.feedToken')}</span>
                <span class="key-sub">${t('security.feedTokenSub')}</span>
              </div>
            </div>
          </div>

          <div class="key-bar">
            <div class="key-token-box">
              <span class="token-value">
                ${this.showFeedToken ? sec.feed_token : this.maskToken(sec.feed_token)}
              </span>
              <md-icon-button
                aria-label=${this.showFeedToken ? t('common.hide') : t('common.show')}
                aria-pressed=${String(this.showFeedToken)}
                title=${this.showFeedToken ? t('common.hide') : t('common.show')}
                @click=${() => (this.showFeedToken = !this.showFeedToken)}
              >
                <md-icon aria-hidden="true">
                  ${this.showFeedToken ? 'visibility_off' : 'visibility'}
                </md-icon>
              </md-icon-button>
              <md-icon-button
                aria-label=${t('common.copy')}
                title=${t('common.copy')}
                @click=${() => this.emitCopy(t('security.feedToken'), sec.feed_token)}
              >
                <md-icon aria-hidden="true">content_copy</md-icon>
              </md-icon-button>
              <md-icon-button
                aria-label=${t('common.edit')}
                title=${t('common.edit')}
                @click=${this.openEditFeedToken}
              >
                <md-icon aria-hidden="true">edit</md-icon>
              </md-icon-button>
            </div>
            <md-outlined-button @click=${() => this.askRotate('feed')}>
              <md-icon slot="icon" aria-hidden="true">refresh</md-icon>
              ${t('common.rotate')}
            </md-outlined-button>
          </div>
        </div>

        <div class="key-section">
          <div class="key-head">
            <div class="key-meta">
              <span
                class="key-icon-wrap ${sec.mcp_token_enabled ? '' : 'is-muted'}"
                aria-hidden="true"
              >
                <md-icon>key</md-icon>
              </span>
              <div class="key-titles">
                <span class="key-name">${t('security.mcpToken')}</span>
                <span class="key-sub">${t('security.mcpTokenSub')}</span>
              </div>
            </div>

            <md-switch
              aria-label=${t('security.mcpToken')}
              ?selected=${sec.mcp_token_enabled}
              @change=${this.handleToggleMcpToken}
            ></md-switch>
          </div>

          ${sec.mcp_token_enabled
            ? html`
                <div class="key-bar">
                  <div class="key-token-box">
                    <span class="token-value">
                      ${this.showMcpToken ? sec.mcp_token : this.maskToken(sec.mcp_token)}
                    </span>
                    <md-icon-button
                      aria-label=${this.showMcpToken ? t('common.hide') : t('common.show')}
                      aria-pressed=${String(this.showMcpToken)}
                      title=${this.showMcpToken ? t('common.hide') : t('common.show')}
                      @click=${() => (this.showMcpToken = !this.showMcpToken)}
                    >
                      <md-icon aria-hidden="true">
                        ${this.showMcpToken ? 'visibility_off' : 'visibility'}
                      </md-icon>
                    </md-icon-button>
                    <md-icon-button
                      aria-label=${t('common.copy')}
                      title=${t('common.copy')}
                      @click=${() => this.emitCopy(t('security.mcpToken'), sec.mcp_token)}
                    >
                      <md-icon aria-hidden="true">content_copy</md-icon>
                    </md-icon-button>
                  </div>
                  <md-outlined-button @click=${() => this.askRotate('mcp')}>
                    <md-icon slot="icon" aria-hidden="true">refresh</md-icon>
                    ${t('common.rotate')}
                  </md-outlined-button>
                </div>
              `
            : null}
        </div>
      </div>
    `;
  }

  private renderOAuthPanel() {
    return html`
      <div role="tabpanel" id="panel-oauth" aria-labelledby="tab-oauth">
        ${this.grants.length === 0
          ? html`
              <div class="empty">
                <md-icon aria-hidden="true">shield</md-icon>
                <span>${t('security.noGrants')}</span>
              </div>
            `
          : html`
              <div role="table" aria-label=${t('security.tabOAuth', { count: this.grants.length })}>
                <div role="rowgroup">
                  <div class="table-head" role="row">
                    <div role="columnheader">${t('security.colClient')}</div>
                    <div class="head-scopes" role="columnheader">${t('security.colScopes')}</div>
                    <div class="head-active" role="columnheader">${t('security.colActive')}</div>
                    <div class="head-expires" role="columnheader">${t('security.colExpires')}</div>
                    <div class="head-actions" role="columnheader">${t('security.colActions')}</div>
                  </div>
                </div>

                <div role="rowgroup">
                  ${this.grants.map(
                    (grant) => html`
                      <div class="grant-row" role="row">
                        <div class="col-client" role="cell">
                          <span class="client-icon-wrap" aria-hidden="true">
                            <md-icon>smart_toy</md-icon>
                          </span>
                          <div class="client-info">
                            <span class="client-name">${grant.client_name}</span>
                            <div class="client-sub">
                              <span class="mono">${grant.client_id}</span>
                              <span>${grant.redirect_host}</span>
                              <span class="client-active-inline">
                                · ${formatRelativeTime(grant.last_used_at)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div class="col-scopes" role="cell">
                          ${grant.scopes.map(
                            (scope) => html`<span class="scope-pill">${scope}</span>`,
                          )}
                        </div>

                        <div class="col-time col-active" role="cell">
                          ${formatRelativeTime(grant.last_used_at)}
                        </div>

                        <div class="col-time col-expires" role="cell">
                          ${formatDaysUntil(grant.expires_at)}
                        </div>

                        <div class="col-actions" role="cell">
                          <md-icon-button
                            class="revoke-icon-btn"
                            aria-label=${t('common.revoke')}
                            title=${t('common.revoke')}
                            @click=${() => this.askRevoke(grant)}
                          >
                            <md-icon aria-hidden="true">link_off</md-icon>
                          </md-icon-button>
                        </div>
                      </div>
                    `,
                  )}
                </div>
              </div>
            `}
      </div>
    `;
  }

  private renderAccountPanel() {
    return html`
      <form
        class="account-form"
        role="tabpanel"
        id="panel-account"
        aria-labelledby="tab-account"
        @submit=${this.handleSaveAccount}
        novalidate
      >
        <div class="form-grid">
          <md-outlined-text-field
            label=${t('auth.username')}
            type="text"
            autocomplete="username"
            ?required=${true}
            .value=${this.editUsername}
            ?error=${Boolean(this.accountError)}
            .errorText=${this.accountError}
            @input=${(e: Event) => {
              this.editUsername = (e.target as HTMLInputElement).value;
              if (this.accountError) this.accountError = '';
            }}
          >
            <md-icon slot="leading-icon" aria-hidden="true">person</md-icon>
          </md-outlined-text-field>

          <md-outlined-text-field
            label=${t('security.currentPassword')}
            type=${this.showCurrentPwd ? 'text' : 'password'}
            autocomplete="current-password"
            ?required=${true}
            .value=${this.currentPassword}
            ?error=${Boolean(this.currentPasswordError)}
            .errorText=${this.currentPasswordError}
            @input=${(e: Event) => {
              this.currentPassword = (e.target as HTMLInputElement).value;
              if (this.currentPasswordError) this.currentPasswordError = '';
            }}
          >
            <md-icon slot="leading-icon" aria-hidden="true">lock</md-icon>
            <md-icon-button
              slot="trailing-icon"
              type="button"
              aria-label=${this.showCurrentPwd ? t('auth.hidePassword') : t('auth.showPassword')}
              aria-pressed=${String(this.showCurrentPwd)}
              title=${this.showCurrentPwd ? t('auth.hidePassword') : t('auth.showPassword')}
              @click=${() => (this.showCurrentPwd = !this.showCurrentPwd)}
            >
              <md-icon aria-hidden="true">
                ${this.showCurrentPwd ? 'visibility_off' : 'visibility'}
              </md-icon>
            </md-icon-button>
          </md-outlined-text-field>

          <md-outlined-text-field
            label=${t('security.newPassword')}
            type=${this.showNewPwd ? 'text' : 'password'}
            autocomplete="new-password"
            .value=${this.newPassword}
            ?error=${Boolean(this.newPasswordError)}
            .errorText=${this.newPasswordError}
            @input=${(e: Event) => {
              this.newPassword = (e.target as HTMLInputElement).value;
              if (this.newPasswordError) this.newPasswordError = '';
            }}
          >
            <md-icon slot="leading-icon" aria-hidden="true">key</md-icon>
            <md-icon-button
              slot="trailing-icon"
              type="button"
              aria-label=${this.showNewPwd ? t('auth.hidePassword') : t('auth.showPassword')}
              aria-pressed=${String(this.showNewPwd)}
              title=${this.showNewPwd ? t('auth.hidePassword') : t('auth.showPassword')}
              @click=${() => (this.showNewPwd = !this.showNewPwd)}
            >
              <md-icon aria-hidden="true">
                ${this.showNewPwd ? 'visibility_off' : 'visibility'}
              </md-icon>
            </md-icon-button>
          </md-outlined-text-field>

          <md-outlined-text-field
            label=${t('security.confirmNewPassword')}
            type=${this.showConfirmPwd ? 'text' : 'password'}
            autocomplete="new-password"
            .value=${this.confirmPassword}
            ?error=${Boolean(this.confirmError)}
            .errorText=${this.confirmError}
            @input=${(e: Event) => {
              this.confirmPassword = (e.target as HTMLInputElement).value;
              if (this.confirmError) this.confirmError = '';
            }}
          >
            <md-icon slot="leading-icon" aria-hidden="true">lock_reset</md-icon>
            <md-icon-button
              slot="trailing-icon"
              type="button"
              aria-label=${this.showConfirmPwd ? t('auth.hidePassword') : t('auth.showPassword')}
              aria-pressed=${String(this.showConfirmPwd)}
              title=${this.showConfirmPwd ? t('auth.hidePassword') : t('auth.showPassword')}
              @click=${() => (this.showConfirmPwd = !this.showConfirmPwd)}
            >
              <md-icon aria-hidden="true">
                ${this.showConfirmPwd ? 'visibility_off' : 'visibility'}
              </md-icon>
            </md-icon-button>
          </md-outlined-text-field>
        </div>

        <div class="form-footer">
          <md-filled-button type="submit">${t('common.save')}</md-filled-button>
        </div>
      </form>
    `;
  }

  render() {
    return html`
      <div class="header">
        <div class="title-group">
          <h1>${t('security.title')}</h1>
        </div>
        ${this.activeTab === 1 && this.grants.length > 0
          ? html`
              <md-outlined-button
                class="danger-outlined-btn"
                @click=${() => this.askRevoke('all')}
              >
                <md-icon slot="icon" aria-hidden="true">link_off</md-icon>
                ${t('security.revokeAll')}
              </md-outlined-button>
            `
          : null}
      </div>

      <div class="surface-card">
        <md-tabs
          .activeTabIndex=${this.activeTab}
          @change=${(e: Event) => {
            this.activeTab = (e.target as MdTabs).activeTabIndex;
          }}
        >
          <md-primary-tab id="tab-keys" aria-controls="panel-keys">
            ${t('security.tabKeys')}
          </md-primary-tab>
          <md-primary-tab id="tab-oauth" aria-controls="panel-oauth">
            ${t('security.tabOAuth', { count: this.grants.length })}
          </md-primary-tab>
          <md-primary-tab id="tab-account" aria-controls="panel-account">
            ${t('security.tabAccount')}
          </md-primary-tab>
        </md-tabs>

        ${this.activeTab === 0
          ? this.renderKeysPanel()
          : this.activeTab === 1
            ? this.renderOAuthPanel()
            : this.renderAccountPanel()}
      </div>

      <md-dialog id="revoke-dialog">
        <div slot="headline">
          ${this.pendingRevoke === 'all'
            ? t('security.revokeAllHeadline')
            : t('security.revokeOneHeadline')}
        </div>
        <div slot="content">
          ${this.pendingRevoke === 'all'
            ? t('security.revokeAllContent', { count: this.grants.length })
            : this.pendingRevoke
              ? t('security.revokeOneContent', { name: this.pendingRevoke.client_name })
              : ''}
        </div>
        <div slot="actions">
          <md-outlined-button @click=${() => this.revokeDialog?.close()}>
            ${t('common.cancel')}
          </md-outlined-button>
          <md-filled-button class="danger-btn" @click=${this.confirmRevoke}>
            ${t('common.revoke')}
          </md-filled-button>
        </div>
      </md-dialog>

      <md-dialog id="rotate-dialog">
        <div slot="headline">
          ${this.pendingRotate === 'feed'
            ? t('security.rotateFeedHeadline')
            : t('security.rotateMcpHeadline')}
        </div>
        <div slot="content">
          ${this.pendingRotate === 'feed'
            ? t('security.rotateFeedContent')
            : t('security.rotateMcpContent')}
        </div>
        <div slot="actions">
          <md-outlined-button @click=${() => this.rotateDialog?.close()}>
            ${t('common.cancel')}
          </md-outlined-button>
          <md-filled-button class="danger-btn" @click=${this.confirmRotate}>
            ${t('common.rotate')}
          </md-filled-button>
        </div>
      </md-dialog>

      <md-dialog id="edit-feed-token-dialog">
        <div slot="headline">${t('security.editFeedHeadline')}</div>
        <form id="edit-feed-token-form" slot="content" @submit=${this.handleSaveFeedToken} novalidate>
          <md-outlined-text-field
            label=${t('security.feedToken')}
            type="text"
            ?required=${true}
            ?disabled=${this.submittingFeedToken}
            .value=${this.draftFeedToken}
            ?error=${Boolean(this.feedTokenError)}
            .errorText=${this.feedTokenError}
            supporting-text=${t('security.editFeedHint')}
            @input=${(e: Event) => {
              this.draftFeedToken = (e.target as HTMLInputElement).value;
              if (this.feedTokenError) this.feedTokenError = '';
            }}
          >
            <md-icon slot="leading-icon" aria-hidden="true">rss_feed</md-icon>
          </md-outlined-text-field>
        </form>
        <div slot="actions">
          <md-outlined-button
            ?disabled=${this.submittingFeedToken}
            @click=${() => this.editFeedTokenDialog?.close()}
          >
            ${t('common.cancel')}
          </md-outlined-button>
          <md-filled-button
            type="submit"
            form="edit-feed-token-form"
            ?disabled=${this.submittingFeedToken}
          >
            ${t('common.save')}
          </md-filled-button>
        </div>
      </md-dialog>
    `;
  }
}
