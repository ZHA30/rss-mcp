import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { DEFAULT_SEED_COLOR, SEED_PRESETS } from '../styles/dynamic-theme';
import { LocaleController, t, toggleLocale } from '../i18n';
import { api } from '../api';

type ConsentDecision = 'pending' | 'approved' | 'denied';

@customElement('rss-oauth-authorize-view')
export class RssOAuthAuthorizeView extends LitElement {
  readonly i18n = new LocaleController(this);
  @property({ type: Boolean }) authenticated = false;
  @property({ type: Boolean }) darkTheme = false;
  @property({ type: String }) seedColor = DEFAULT_SEED_COLOR;
  @property({ type: String }) clientName = '';
  @property({ type: String }) clientId = '';
  @property({ type: String }) redirectUri = '';
  @property({ type: String }) scope = 'mcp';
  @property({ type: String }) oauthState = '';
  @property({ type: String }) codeChallenge = '';
  @property({ type: String }) codeChallengeMethod = 'S256';

  @state() private username = '';
  @state() private password = '';
  @state() private showPassword = false;
  @state() private usernameError = '';
  @state() private passwordError = '';
  @state() private decisionError = '';
  @state() private submitting = false;
  @state() private decision: ConsentDecision = 'pending';
  @state() private themePickerOpen = false;

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('click', this.handleDocumentClick);
  }

  disconnectedCallback() {
    window.removeEventListener('click', this.handleDocumentClick);
    super.disconnectedCallback();
  }

  private handleDocumentClick = (e: MouseEvent) => {
    if (!this.themePickerOpen) return;
    const path = e.composedPath();
    const wrap = this.renderRoot.querySelector('.theme-picker-wrap');
    if (wrap && !path.includes(wrap)) {
      this.themePickerOpen = false;
    }
  };

  private get redirectHost(): string {
    try {
      return new URL(this.redirectUri).host;
    } catch {
      return this.redirectUri;
    }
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
      background: var(--md-sys-color-surface-container-low);
      color: var(--md-sys-color-on-surface);
    }

    .page {
      position: relative;
      min-height: 100dvh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px;
      overflow: hidden;
      isolation: isolate;
    }

    /* Full-page diagonal alternating RSS + Agent icon pattern */
    .page-pattern {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      z-index: 0;
      opacity: 0.085;
    }

    /* Top-right utility toolbar */
    .utility-bar {
      position: fixed;
      top: 16px;
      right: 16px;
      z-index: 20;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 4px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--app-card-surface);
      border: 1px solid var(--md-sys-color-outline-variant);
    }

    .theme-picker-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
    }

    .theme-popover {
      position: absolute;
      top: calc(100% + 10px);
      right: 0;
      width: 224px;
      padding: 14px;
      border-radius: var(--md-sys-shape-corner-large);
      background: var(--md-sys-color-surface-container-high);
      border: 1px solid var(--md-sys-color-outline-variant);
      box-shadow: var(--app-elevation-snackbar);
      z-index: 40;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .theme-popover-title {
      font: var(--md-sys-typescale-label-medium);
      color: var(--md-sys-color-on-surface-variant);
      letter-spacing: 0.04em;
    }

    .swatch-grid {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 8px;
    }

    .swatch-btn {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      border: 2px solid transparent;
      padding: 0;
      cursor: pointer;
      display: grid;
      place-items: center;
      color: #ffffff;
      transition: transform 120ms ease, border-color 120ms ease;
    }

    .swatch-btn:hover {
      transform: scale(1.1);
    }

    .swatch-btn:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: 2px;
    }

    .swatch-btn.active {
      border-color: var(--md-sys-color-on-surface);
    }

    .swatch-btn md-icon {
      --md-icon-size: 16px;
    }

    .custom-color-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding-top: 8px;
      border-top: 1px solid var(--md-sys-color-outline-variant);
    }

    .custom-color-label {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font: var(--md-sys-typescale-label-large);
      color: var(--md-sys-color-on-surface);
      cursor: pointer;
    }

    .custom-color-input {
      width: 26px;
      height: 26px;
      padding: 0;
      border: 1px solid var(--md-sys-color-outline);
      border-radius: 50%;
      background: transparent;
      cursor: pointer;
      overflow: hidden;
    }

    .custom-color-input::-webkit-color-swatch-wrapper {
      padding: 0;
    }

    .custom-color-input::-webkit-color-swatch {
      border: none;
      border-radius: 50%;
    }

    .seed-hex {
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      color: var(--md-sys-color-on-surface-variant);
      text-transform: uppercase;
      font-variant-numeric: tabular-nums;
    }

    /* Split MD3 Consent Shell */
    .auth-shell {
      position: relative;
      z-index: 1;
      width: 100%;
      max-width: 820px;
      display: grid;
      grid-template-columns: 320px 1fr;
      border-radius: var(--md-sys-shape-corner-extra-large);
      background: var(--app-card-surface);
      border: 1px solid var(--md-sys-color-outline-variant);
      overflow: hidden;
    }

    /* Left Visual Panel — Expressive MD3 Geometric Composition */
    .brand-panel {
      position: relative;
      min-height: 380px;
      padding: 32px 28px;
      background: var(--md-sys-color-surface-container);
      color: var(--md-sys-color-on-surface);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 24px;
      overflow: hidden;
      isolation: isolate;
      border-right: 1px solid var(--md-sys-color-outline-variant);
    }

    .panel-art {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      z-index: -1;
    }

    .emblem-stage {
      position: relative;
      width: 104px;
      height: 104px;
      border-radius: 28px;
      background: var(--app-card-surface);
      border: 1px solid var(--md-sys-color-outline-variant);
      display: grid;
      place-items: center;
      box-shadow: 0 8px 24px -12px rgba(0, 0, 0, 0.22);
    }

    .logo {
      width: 62px;
      height: 62px;
      display: block;
    }

    /* Client Identity Card */
    .client-card {
      width: 100%;
      padding: 14px 16px;
      border-radius: var(--md-sys-shape-corner-large);
      background: var(--app-card-surface);
      color: var(--md-sys-color-on-surface);
      border: 1px solid var(--md-sys-color-outline-variant);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .client-head {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .client-avatar {
      width: 36px;
      height: 36px;
      border-radius: var(--md-sys-shape-corner-medium);
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .client-avatar md-icon {
      --md-icon-size: 20px;
    }

    .client-titles {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .client-name {
      font: var(--md-sys-typescale-title-small);
      color: var(--md-sys-color-on-surface);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .client-id {
      font-family: var(--md-ref-typeface-mono);
      font-size: 11px;
      color: var(--md-sys-color-on-surface-variant);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .redirect-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding-top: 10px;
      border-top: 1px solid var(--md-sys-color-outline-variant);
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      color: var(--md-sys-color-on-surface-variant);
      min-width: 0;
    }

    .redirect-row md-icon {
      --md-icon-size: 15px;
      color: var(--md-sys-color-primary);
      flex-shrink: 0;
    }

    .redirect-host {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Right Panel */
    .form-panel {
      padding: 40px 40px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 24px;
    }

    .form-header {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .title-row {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }

    .form-title {
      margin: 0;
      font: var(--md-sys-typescale-headline-small);
      color: var(--md-sys-color-on-surface);
    }

    .brand-badge {
      display: inline-flex;
      align-items: stretch;
      padding: 2px;
      border-radius: 10px;
      background: var(--md-sys-color-surface-container-highest);
      border: 1px solid var(--md-sys-color-outline-variant);
      font-family: var(--md-ref-typeface-brand);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.1em;
      line-height: 1;
    }

    .badge-rss {
      display: inline-flex;
      align-items: center;
      padding: 6px 14px 6px 11px;
      border-radius: 7px 0 0 7px;
      background: linear-gradient(135deg, var(--app-badge-rss-bg), var(--app-badge-rss-accent));
      color: var(--app-badge-rss-fg);
      clip-path: polygon(0 0, 100% 0, calc(100% - 7px) 100%, 0 100%);
    }

    .badge-mcp {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      margin-left: -4px;
      padding: 6px 11px 6px 14px;
      border-radius: 0 7px 7px 0;
      background: var(--app-badge-mcp-bg);
      color: var(--app-badge-mcp-fg);
      font-family: var(--md-ref-typeface-mono);
      font-weight: 600;
      letter-spacing: 0.08em;
      clip-path: polygon(7px 0, 100% 0, 100% 100%, 0 100%);
    }

    .badge-dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--app-badge-dot);
      flex-shrink: 0;
    }

    .form-desc {
      margin: 0;
      font: var(--md-sys-typescale-body-medium);
      color: var(--md-sys-color-on-surface-variant);
    }

    .form-desc strong {
      color: var(--md-sys-color-on-surface);
      font-weight: 600;
    }

    /* Scope Box */
    .scope-box {
      padding: 16px 18px;
      border-radius: var(--md-sys-shape-corner-large);
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid var(--md-sys-color-outline-variant);
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .scope-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .scope-title {
      font: var(--md-sys-typescale-label-large);
      color: var(--md-sys-color-on-surface);
    }

    .scope-chip {
      display: inline-flex;
      align-items: center;
      height: 24px;
      padding: 0 10px;
      border-radius: var(--md-sys-shape-corner-small);
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      font-weight: 600;
    }

    .scope-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .scope-list li {
      display: flex;
      align-items: center;
      gap: 10px;
      font: var(--md-sys-typescale-body-medium);
      color: var(--md-sys-color-on-surface-variant);
    }

    .scope-list md-icon {
      --md-icon-size: 18px;
      color: var(--md-sys-color-primary);
      flex-shrink: 0;
    }

    form {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    md-outlined-text-field {
      width: 100%;
    }

    .action-row {
      display: grid;
      grid-template-columns: 1fr 1.4fr;
      gap: 12px;
      margin-top: 4px;
    }

    .action-row md-outlined-button,
    .action-row md-filled-button {
      width: 100%;
      --md-outlined-button-container-height: 44px;
      --md-filled-button-container-height: 44px;
    }

    .btn-spinner {
      --md-circular-progress-size: 18px;
      --md-circular-progress-active-indicator-width: 12;
      --md-circular-progress-active-indicator-color: var(--md-sys-color-on-primary);
    }

    /* Result State */
    .result-box {
      display: flex;
      flex-direction: column;
      gap: 20px;
      padding: 4px 0;
    }

    .result-icon {
      width: 48px;
      height: 48px;
      border-radius: 50%;
      display: grid;
      place-items: center;
    }

    .result-icon.approved {
      background: var(--md-sys-color-primary-container);
      color: var(--md-sys-color-on-primary-container);
    }

    .result-icon.denied {
      background: var(--md-sys-color-error-container);
      color: var(--md-sys-color-on-error-container);
    }

    .result-icon md-icon {
      --md-icon-size: 26px;
    }

    .result-meta {
      padding: 12px 14px;
      border-radius: var(--md-sys-shape-corner-medium);
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid var(--md-sys-color-outline-variant);
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      color: var(--md-sys-color-on-surface-variant);
      word-break: break-all;
    }

    @media (max-width: 760px) {
      .page {
        padding: 72px 16px 24px;
        justify-content: flex-start;
      }

      .utility-bar {
        top: 12px;
        right: 12px;
      }

      .auth-shell {
        max-width: 440px;
        grid-template-columns: 1fr;
      }

      .brand-panel {
        min-height: auto;
        padding: 24px;
        gap: 16px;
        border-right: none;
        border-bottom: 1px solid var(--md-sys-color-outline-variant);
      }

      .emblem-stage {
        width: 76px;
        height: 76px;
        border-radius: 22px;
      }

      .logo {
        width: 46px;
        height: 46px;
      }

      .form-panel {
        padding: 28px 24px 32px;
        gap: 20px;
      }
    }
  `;

  private async handleLoginSubmit(e: Event) {
    e.preventDefault();
    const user = this.username.trim();
    const pass = this.password;

    this.usernameError = '';
    this.passwordError = '';

    if (!user) {
      this.usernameError = t('auth.errUsernameRequired');
      await this.updateComplete;
      (this.renderRoot.querySelector('#oauth-username') as HTMLElement | null)?.focus();
      return;
    }
    if (!pass) {
      this.passwordError = t('auth.errPasswordRequired');
      await this.updateComplete;
      (this.renderRoot.querySelector('#oauth-password') as HTMLElement | null)?.focus();
      return;
    }

    this.submitting = true;
    try {
      const res = await api.login(user, pass);
      this.dispatchEvent(
        new CustomEvent('login-success', {
          detail: { username: res.username },
          bubbles: true,
          composed: true,
        }),
      );
    } catch {
      this.passwordError = t('auth.errInvalidCreds');
      await this.updateComplete;
      (this.renderRoot.querySelector('#oauth-password') as HTMLElement | null)?.focus();
    } finally {
      this.submitting = false;
    }
  }

  private async handleApprove() {
    this.submitting = true;
    this.decisionError = '';
    try {
      const res = await api.submitOAuthDecision({
        decision: 'approve',
        client_id: this.clientId,
        redirect_uri: this.redirectUri,
        scope: this.scope,
        state: this.oauthState || undefined,
        code_challenge: this.codeChallenge || undefined,
        code_challenge_method: this.codeChallengeMethod || 'S256',
      });
      this.decision = 'approved';
      window.location.assign(res.redirect_to);
    } catch (err) {
      this.decisionError = err instanceof Error ? err.message : 'Authorization failed';
    } finally {
      this.submitting = false;
    }
  }

  private async handleDeny() {
    this.submitting = true;
    this.decisionError = '';
    try {
      const res = await api.submitOAuthDecision({
        decision: 'deny',
        client_id: this.clientId,
        redirect_uri: this.redirectUri,
        scope: this.scope,
        state: this.oauthState || undefined,
      });
      this.decision = 'denied';
      window.location.assign(res.redirect_to);
    } catch {
      if (this.redirectUri) {
        try {
          const target = new URL(this.redirectUri);
          target.searchParams.set('error', 'access_denied');
          if (this.oauthState) target.searchParams.set('state', this.oauthState);
          window.location.assign(target.toString());
          return;
        } catch {
          // ignore invalid redirectUri
        }
      }
      this.decision = 'denied';
    } finally {
      this.submitting = false;
    }
  }

  private handleReset() {
    this.decision = 'pending';
  }

  private emitSeedColor(hex: string) {
    this.dispatchEvent(
      new CustomEvent('change-seed-color', {
        detail: { hex },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private emitToggleTheme() {
    this.dispatchEvent(
      new CustomEvent('toggle-theme', {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private emitExitPreview() {
    this.dispatchEvent(
      new CustomEvent('exit-oauth-authorize', {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderBadge() {
    return html`
      <span class="brand-badge">
        <span class="badge-rss">RSS</span>
        <span class="badge-mcp">
          <span class="badge-dot" aria-hidden="true"></span>
          MCP
        </span>
      </span>
    `;
  }

  render() {
    return html`
      <div class="page">
        <!-- Diagonal alternating dense RSS + Agent/MCP icon wallpaper -->
        <svg class="page-pattern" aria-hidden="true">
          <defs>
            <pattern
              id="oauth-rss-mcp-grid"
              width="92"
              height="92"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(-24)"
            >
              <g
                transform="translate(10 10) scale(1.05)"
                fill="none"
                stroke="var(--md-sys-color-on-surface)"
                stroke-width="1.8"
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
                transform="translate(56 10) scale(1.05)"
                fill="none"
                stroke="var(--md-sys-color-primary)"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M4 11a9 9 0 0 1 9 9" />
                <path d="M4 4a16 16 0 0 1 16 16" />
                <circle cx="5" cy="19" r="1.4" fill="var(--md-sys-color-primary)" />
              </g>
              <g
                transform="translate(10 56) scale(1.05)"
                fill="none"
                stroke="var(--md-sys-color-primary)"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M4 11a9 9 0 0 1 9 9" />
                <path d="M4 4a16 16 0 0 1 16 16" />
                <circle cx="5" cy="19" r="1.4" fill="var(--md-sys-color-primary)" />
              </g>
              <g
                transform="translate(56 56) scale(1.05)"
                fill="none"
                stroke="var(--md-sys-color-on-surface)"
                stroke-width="1.8"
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
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#oauth-rss-mcp-grid)" />
        </svg>

        <div class="utility-bar" aria-label=${t('theme.appearance')}>
          <md-icon-button
            aria-label=${t('theme.switchLang')}
            title=${t('theme.switchLang')}
            @click=${() => toggleLocale()}
          >
            <md-icon aria-hidden="true">translate</md-icon>
          </md-icon-button>

          <div class="theme-picker-wrap">
            <md-icon-button
              aria-label=${t('theme.palette')}
              aria-expanded=${String(this.themePickerOpen)}
              title=${t('theme.palette')}
              @click=${(e: Event) => {
                e.stopPropagation();
                this.themePickerOpen = !this.themePickerOpen;
              }}
            >
              <md-icon aria-hidden="true">palette</md-icon>
            </md-icon-button>

            ${this.themePickerOpen
              ? html`
                  <div class="theme-popover" role="dialog" aria-label=${t('theme.paletteTitle')}>
                    <div class="theme-popover-title">${t('theme.paletteTitle')}</div>
                    <div class="swatch-grid">
                      ${SEED_PRESETS.map(
                        (preset) => html`
                          <button
                            type="button"
                            class="swatch-btn ${this.seedColor === preset.hex ? 'active' : ''}"
                            style="background: ${preset.hex}"
                            aria-label=${preset.name}
                            title=${preset.name}
                            @click=${() => this.emitSeedColor(preset.hex)}
                          >
                            ${this.seedColor === preset.hex
                              ? html`<md-icon aria-hidden="true">check</md-icon>`
                              : null}
                          </button>
                        `,
                      )}
                    </div>
                    <div class="custom-color-row">
                      <label class="custom-color-label">
                        <input
                          class="custom-color-input"
                          type="color"
                          aria-label=${t('theme.customColor')}
                          .value=${this.seedColor}
                          @input=${(e: Event) =>
                            this.emitSeedColor((e.target as HTMLInputElement).value)}
                        />
                        <span>${t('common.custom')}</span>
                      </label>
                      <span class="seed-hex">${this.seedColor}</span>
                    </div>
                  </div>
                `
              : null}
          </div>

          <md-icon-button
            aria-label=${this.darkTheme ? t('theme.toLight') : t('theme.toDark')}
            aria-pressed=${String(this.darkTheme)}
            title=${this.darkTheme ? t('theme.toLight') : t('theme.toDark')}
            @click=${() => this.emitToggleTheme()}
          >
            <md-icon aria-hidden="true">${this.darkTheme ? 'light_mode' : 'dark_mode'}</md-icon>
          </md-icon-button>
        </div>

        <main class="auth-shell">
          <section class="brand-panel" aria-label="授权客户端信息">
            <svg
              class="panel-art"
              viewBox="0 0 320 380"
              preserveAspectRatio="xMidYMid slice"
              fill="none"
              aria-hidden="true"
            >
              <defs>
                <pattern
                  id="oauth-panel-dot-grid"
                  width="20"
                  height="20"
                  patternUnits="userSpaceOnUse"
                >
                  <circle
                    cx="2"
                    cy="2"
                    r="1.1"
                    fill="var(--md-sys-color-on-surface)"
                    opacity="0.12"
                  />
                </pattern>
              </defs>

              <rect width="320" height="380" fill="url(#oauth-panel-dot-grid)" />
              <circle
                cx="38"
                cy="34"
                r="116"
                fill="var(--md-sys-color-primary-container)"
                opacity="0.65"
              />
              <circle
                cx="290"
                cy="350"
                r="130"
                fill="var(--md-sys-color-secondary-container)"
                opacity="0.72"
              />

              <circle
                cx="160"
                cy="128"
                r="82"
                stroke="var(--md-sys-color-primary)"
                stroke-width="1.2"
                stroke-dasharray="5 6"
                opacity="0.34"
              />
              <circle
                cx="160"
                cy="128"
                r="122"
                stroke="var(--md-sys-color-outline-variant)"
                stroke-width="1"
                opacity="0.75"
              />
              <circle cx="102" cy="70" r="4" fill="var(--md-sys-color-primary)" opacity="0.65" />
              <circle cx="218" cy="186" r="4" fill="var(--md-sys-color-tertiary)" opacity="0.65" />
            </svg>

            <div class="emblem-stage" aria-hidden="true">
              <svg class="logo" viewBox="0 0 64 64" fill="none">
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
            </div>

            <div class="client-card">
              <div class="client-head">
                <div class="client-avatar" aria-hidden="true">
                  <md-icon>smart_toy</md-icon>
                </div>
                <div class="client-titles">
                  <span class="client-name" title=${this.clientName}>${this.clientName}</span>
                  <span class="client-id" title=${this.clientId}>${this.clientId}</span>
                </div>
              </div>
              <div class="redirect-row" title=${this.redirectUri}>
                <md-icon aria-hidden="true">link</md-icon>
                <span class="redirect-host">${this.redirectHost}</span>
              </div>
            </div>
          </section>

          <section class="form-panel" aria-label=${t('oauthAuth.title')}>
            ${this.decision === 'approved'
              ? html`
                  <div class="result-box">
                    <div class="result-icon approved" aria-hidden="true">
                      <md-icon>check</md-icon>
                    </div>
                    <div class="form-header">
                      <h1 class="form-title">${t('oauthAuth.approvedTitle')}</h1>
                      <p class="form-desc">
                        ${t('oauthAuth.approvedDesc', { client: this.clientName })}
                      </p>
                    </div>
                    <div class="result-meta">${this.redirectUri}?code=oa_preview_9f3a…</div>
                    <div class="action-row">
                      <md-outlined-button type="button" @click=${this.handleReset}>
                        ${t('oauthAuth.previewAgain')}
                      </md-outlined-button>
                      <md-filled-button type="button" @click=${this.emitExitPreview}>
                        ${t('oauthAuth.backConsole')}
                      </md-filled-button>
                    </div>
                  </div>
                `
              : this.decision === 'denied'
                ? html`
                    <div class="result-box">
                      <div class="result-icon denied" aria-hidden="true">
                        <md-icon>block</md-icon>
                      </div>
                      <div class="form-header">
                        <h1 class="form-title">${t('oauthAuth.deniedTitle')}</h1>
                        <p class="form-desc">
                          ${t('oauthAuth.deniedDesc', { client: this.clientName })}
                        </p>
                      </div>
                      <div class="result-meta">${this.redirectUri}?error=access_denied</div>
                      <div class="action-row">
                        <md-outlined-button type="button" @click=${this.handleReset}>
                          ${t('oauthAuth.previewAgain')}
                        </md-outlined-button>
                        <md-filled-button type="button" @click=${this.emitExitPreview}>
                          ${t('oauthAuth.backConsole')}
                        </md-filled-button>
                      </div>
                    </div>
                  `
                : !this.authenticated
                  ? html`
                      <div class="form-header">
                        <div class="title-row">
                          <h1 class="form-title">${t('auth.login')}</h1>
                          ${this.renderBadge()}
                        </div>
                      </div>

                      <form @submit=${this.handleLoginSubmit} novalidate>
                        <md-outlined-text-field
                          id="oauth-username"
                          label=${t('auth.username')}
                          type="text"
                          autocomplete="username"
                          ?required=${true}
                          .value=${this.username}
                          ?error=${Boolean(this.usernameError)}
                          .errorText=${this.usernameError}
                          ?disabled=${this.submitting}
                          @input=${(e: Event) => {
                            this.username = (e.target as HTMLInputElement).value;
                            if (this.usernameError) this.usernameError = '';
                          }}
                        >
                          <md-icon slot="leading-icon" aria-hidden="true">person</md-icon>
                        </md-outlined-text-field>

                        <md-outlined-text-field
                          id="oauth-password"
                          label=${t('auth.password')}
                          type=${this.showPassword ? 'text' : 'password'}
                          autocomplete="current-password"
                          ?required=${true}
                          .value=${this.password}
                          ?error=${Boolean(this.passwordError)}
                          .errorText=${this.passwordError}
                          ?disabled=${this.submitting}
                          @input=${(e: Event) => {
                            this.password = (e.target as HTMLInputElement).value;
                            if (this.passwordError) this.passwordError = '';
                          }}
                        >
                          <md-icon slot="leading-icon" aria-hidden="true">lock</md-icon>
                          <md-icon-button
                            slot="trailing-icon"
                            type="button"
                            aria-label=${this.showPassword
                              ? t('auth.hidePassword')
                              : t('auth.showPassword')}
                            aria-pressed=${String(this.showPassword)}
                            title=${this.showPassword
                              ? t('auth.hidePassword')
                              : t('auth.showPassword')}
                            @click=${() => (this.showPassword = !this.showPassword)}
                          >
                            <md-icon aria-hidden="true">
                              ${this.showPassword ? 'visibility_off' : 'visibility'}
                            </md-icon>
                          </md-icon-button>
                        </md-outlined-text-field>

                        <div class="action-row">
                          <md-outlined-button
                            type="button"
                            ?disabled=${this.submitting}
                            @click=${this.handleDeny}
                          >
                            ${t('common.cancel')}
                          </md-outlined-button>
                          <md-filled-button type="submit" ?disabled=${this.submitting}>
                            ${this.submitting
                              ? html`
                                  <md-circular-progress
                                    slot="icon"
                                    class="btn-spinner"
                                    indeterminate
                                    aria-hidden="true"
                                  ></md-circular-progress>
                                  ${t('auth.loggingIn')}
                                `
                              : html`
                                  <md-icon slot="icon" aria-hidden="true">login</md-icon>
                                  ${t('oauthAuth.continue')}
                                `}
                          </md-filled-button>
                        </div>
                      </form>
                    `
                  : html`
                      <div class="form-header">
                        <div class="title-row">
                          <h1 class="form-title">${t('oauthAuth.title')}</h1>
                          ${this.renderBadge()}
                        </div>
                        <p class="form-desc">
                          ${t('oauthAuth.requestDesc', { client: this.clientName })}
                        </p>
                      </div>

                      <div class="scope-box">
                        <div class="scope-header">
                          <span class="scope-title">${t('oauthAuth.scopes')}</span>
                          <span class="scope-chip">${this.scope}</span>
                        </div>
                        <ul class="scope-list">
                          <li>
                            <md-icon aria-hidden="true">check_circle</md-icon>
                            <span>${t('oauthAuth.scopeChannels')}</span>
                          </li>
                          <li>
                            <md-icon aria-hidden="true">check_circle</md-icon>
                            <span>${t('oauthAuth.scopeItems')}</span>
                          </li>
                          <li>
                            <md-icon aria-hidden="true">check_circle</md-icon>
                            <span>${t('oauthAuth.scopeInstructions')}</span>
                          </li>
                        </ul>
                      </div>

                      ${this.decisionError
                        ? html`<div class="result-meta" role="alert">${this.decisionError}</div>`
                        : null}

                      <div class="action-row">
                        <md-outlined-button
                          type="button"
                          ?disabled=${this.submitting}
                          @click=${this.handleDeny}
                        >
                          ${t('oauthAuth.deny')}
                        </md-outlined-button>
                        <md-filled-button
                          type="button"
                          ?disabled=${this.submitting}
                          @click=${this.handleApprove}
                        >
                          ${this.submitting
                            ? html`
                                <md-circular-progress
                                  slot="icon"
                                  class="btn-spinner"
                                  indeterminate
                                  aria-hidden="true"
                                ></md-circular-progress>
                                ${t('oauthAuth.approving')}
                              `
                            : html`
                                <md-icon slot="icon" aria-hidden="true">verified_user</md-icon>
                                ${t('oauthAuth.approve')}
                              `}
                        </md-filled-button>
                      </div>
                    `}
          </section>
        </main>
      </div>
    `;
  }
}
