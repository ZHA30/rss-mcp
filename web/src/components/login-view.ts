import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { DEFAULT_SEED_COLOR, SEED_PRESETS } from '../styles/dynamic-theme';
import { LocaleController, t, toggleLocale } from '../i18n';
import { api, ApiError } from '../api';

@customElement('rss-login-view')
export class RssLoginView extends LitElement {
  readonly i18n = new LocaleController(this);
  @property({ type: Boolean }) setupMode = false;
  @property({ type: Boolean }) darkTheme = false;
  @property({ type: String }) seedColor = DEFAULT_SEED_COLOR;

  @state() private username = '';
  @state() private password = '';
  @state() private confirmPassword = '';
  @state() private showPassword = false;
  @state() private showConfirmPassword = false;
  @state() private usernameError = '';
  @state() private passwordError = '';
  @state() private confirmError = '';
  @state() private submitting = false;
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

    /* Split MD3 Auth Shell */
    .auth-shell {
      position: relative;
      z-index: 1;
      width: 100%;
      max-width: 760px;
      display: grid;
      grid-template-columns: 300px 1fr;
      border-radius: var(--md-sys-shape-corner-extra-large);
      background: var(--app-card-surface);
      border: 1px solid var(--md-sys-color-outline-variant);
      overflow: hidden;
    }

    /* Left Visual Panel — Expressive MD3 Geometric Composition */
    .brand-panel {
      position: relative;
      min-height: 360px;
      padding: 36px;
      background: var(--md-sys-color-surface-container);
      color: var(--md-sys-color-on-surface);
      display: grid;
      place-items: center;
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
      width: 120px;
      height: 120px;
      border-radius: 32px;
      background: var(--app-card-surface);
      border: 1px solid var(--md-sys-color-outline-variant);
      display: grid;
      place-items: center;
      box-shadow: 0 8px 24px -12px rgba(0, 0, 0, 0.22);
    }

    .logo {
      width: 72px;
      height: 72px;
      display: block;
    }

    /* Right Form Panel */
    .form-panel {
      padding: 44px 40px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 28px;
    }

    .form-header {
      display: flex;
      align-items: center;
      gap: 12px;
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

    form {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    md-outlined-text-field {
      width: 100%;
    }

    .submit-btn {
      width: 100%;
      margin-top: 4px;
      --md-filled-button-container-height: 44px;
    }

    .btn-spinner {
      --md-circular-progress-size: 18px;
      --md-circular-progress-active-indicator-width: 12;
      --md-circular-progress-active-indicator-color: var(--md-sys-color-on-primary);
    }

    @media (max-width: 720px) {
      .page {
        padding: 72px 16px 24px;
        justify-content: flex-start;
      }

      .utility-bar {
        top: 12px;
        right: 12px;
      }

      .auth-shell {
        max-width: 420px;
        grid-template-columns: 1fr;
      }

      .brand-panel {
        min-height: 152px;
        padding: 24px;
        border-right: none;
        border-bottom: 1px solid var(--md-sys-color-outline-variant);
      }

      .emblem-stage {
        width: 84px;
        height: 84px;
        border-radius: 24px;
      }

      .logo {
        width: 52px;
        height: 52px;
      }

      .form-panel {
        padding: 28px 24px 32px;
        gap: 24px;
      }
    }
  `;

  private async handleSubmit(e: Event) {
    e.preventDefault();
    const user = this.username.trim();
    const pass = this.password;

    this.usernameError = '';
    this.passwordError = '';
    this.confirmError = '';

    if (!user) {
      this.usernameError = t('auth.errUsernameRequired');
      await this.updateComplete;
      (this.renderRoot.querySelector('#login-username') as HTMLElement | null)?.focus();
      return;
    }
    if (!pass) {
      this.passwordError = t('auth.errPasswordRequired');
      await this.updateComplete;
      (this.renderRoot.querySelector('#login-password') as HTMLElement | null)?.focus();
      return;
    }
    if (this.setupMode) {
      if (pass.length < 8) {
        this.passwordError = t('auth.errPasswordMin');
        await this.updateComplete;
        (this.renderRoot.querySelector('#login-password') as HTMLElement | null)?.focus();
        return;
      }
      if (this.confirmPassword !== pass) {
        this.confirmError = t('auth.errPasswordMismatch');
        await this.updateComplete;
        (this.renderRoot.querySelector('#login-confirm-password') as HTMLElement | null)?.focus();
        return;
      }
    }

    this.submitting = true;
    try {
      if (this.setupMode) {
        const res = await api.setup(user, pass);
        this.dispatchEvent(
          new CustomEvent('setup-success', {
            detail: { username: res.username },
            bubbles: true,
            composed: true,
          }),
        );
      } else {
        const res = await api.login(user, pass);
        this.dispatchEvent(
          new CustomEvent('login-success', {
            detail: { username: res.username },
            bubbles: true,
            composed: true,
          }),
        );
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ALREADY_INITIALIZED') {
        this.dispatchEvent(
          new CustomEvent('already-initialized', { bubbles: true, composed: true }),
        );
      } else {
        this.passwordError = t('auth.errInvalidCreds');
        await this.updateComplete;
        (this.renderRoot.querySelector('#login-password') as HTMLElement | null)?.focus();
      }
    } finally {
      this.submitting = false;
    }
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

  render() {
    return html`
      <div class="page">
        <!-- Diagonal alternating dense RSS + Agent/MCP icon wallpaper -->
        <svg class="page-pattern" aria-hidden="true">
          <defs>
            <pattern
              id="login-rss-mcp-grid"
              width="92"
              height="92"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(-24)"
            >
              <!-- Row 1 Col 1: Agent Bot -->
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

              <!-- Row 1 Col 2: RSS Signal -->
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

              <!-- Row 2 Col 1: RSS Signal -->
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

              <!-- Row 2 Col 2: Agent Bot -->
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
          <rect width="100%" height="100%" fill="url(#login-rss-mcp-grid)" />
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
          <section class="brand-panel" aria-hidden="true">
            <svg
              class="panel-art"
              viewBox="0 0 300 360"
              preserveAspectRatio="xMidYMid slice"
              fill="none"
            >
              <defs>
                <pattern
                  id="panel-dot-grid"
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

              <!-- Tonal geometric backdrop -->
              <rect width="300" height="360" fill="url(#panel-dot-grid)" />
              <circle
                cx="36"
                cy="34"
                r="118"
                fill="var(--md-sys-color-primary-container)"
                opacity="0.65"
              />
              <circle
                cx="274"
                cy="332"
                r="128"
                fill="var(--md-sys-color-secondary-container)"
                opacity="0.72"
              />

              <!-- Precision orbital rings centered on the emblem -->
              <circle
                cx="150"
                cy="180"
                r="92"
                stroke="var(--md-sys-color-primary)"
                stroke-width="1.2"
                stroke-dasharray="5 6"
                opacity="0.34"
              />
              <circle
                cx="150"
                cy="180"
                r="134"
                stroke="var(--md-sys-color-outline-variant)"
                stroke-width="1"
                opacity="0.75"
              />

              <!-- Signal nodes on orbit -->
              <circle cx="85" cy="115" r="4.5" fill="var(--md-sys-color-primary)" opacity="0.65" />
              <circle cx="215" cy="245" r="4.5" fill="var(--md-sys-color-tertiary)" opacity="0.65" />
              <circle
                cx="242"
                cy="180"
                r="3"
                fill="var(--md-sys-color-primary)"
                opacity="0.45"
              />
            </svg>

            <div class="emblem-stage">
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
          </section>

          <section class="form-panel" aria-label=${this.setupMode ? t('auth.setup') : t('auth.login')}>
            <div class="form-header">
              <h1 class="form-title">${this.setupMode ? t('auth.setup') : t('auth.login')}</h1>
              <span class="brand-badge">
                <span class="badge-rss">RSS</span>
                <span class="badge-mcp">
                  <span class="badge-dot" aria-hidden="true"></span>
                  MCP
                </span>
              </span>
            </div>

            <form @submit=${this.handleSubmit} novalidate>
              <md-outlined-text-field
                id="login-username"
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
                id="login-password"
                label=${t('auth.password')}
                type=${this.showPassword ? 'text' : 'password'}
                autocomplete=${this.setupMode ? 'new-password' : 'current-password'}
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
                  aria-label=${this.showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  aria-pressed=${String(this.showPassword)}
                  title=${this.showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  @click=${() => (this.showPassword = !this.showPassword)}
                >
                  <md-icon aria-hidden="true">
                    ${this.showPassword ? 'visibility_off' : 'visibility'}
                  </md-icon>
                </md-icon-button>
              </md-outlined-text-field>

              ${this.setupMode
                ? html`
                    <md-outlined-text-field
                      id="login-confirm-password"
                      label=${t('auth.confirmPassword')}
                      type=${this.showConfirmPassword ? 'text' : 'password'}
                      autocomplete="new-password"
                      ?required=${true}
                      .value=${this.confirmPassword}
                      ?error=${Boolean(this.confirmError)}
                      .errorText=${this.confirmError}
                      ?disabled=${this.submitting}
                      @input=${(e: Event) => {
                        this.confirmPassword = (e.target as HTMLInputElement).value;
                        if (this.confirmError) this.confirmError = '';
                      }}
                    >
                      <md-icon slot="leading-icon" aria-hidden="true">lock_reset</md-icon>
                      <md-icon-button
                        slot="trailing-icon"
                        type="button"
                        aria-label=${this.showConfirmPassword
                          ? t('auth.hidePassword')
                          : t('auth.showPassword')}
                        aria-pressed=${String(this.showConfirmPassword)}
                        title=${this.showConfirmPassword
                          ? t('auth.hidePassword')
                          : t('auth.showPassword')}
                        @click=${() => (this.showConfirmPassword = !this.showConfirmPassword)}
                      >
                        <md-icon aria-hidden="true">
                          ${this.showConfirmPassword ? 'visibility_off' : 'visibility'}
                        </md-icon>
                      </md-icon-button>
                    </md-outlined-text-field>
                  `
                : null}

              <md-filled-button
                class="submit-btn"
                type="submit"
                ?disabled=${this.submitting}
              >
                ${this.submitting
                  ? html`
                      <md-circular-progress
                        slot="icon"
                        class="btn-spinner"
                        indeterminate
                        aria-hidden="true"
                      ></md-circular-progress>
                      ${this.setupMode ? t('auth.initializing') : t('auth.loggingIn')}
                    `
                  : html`
                      <md-icon slot="icon" aria-hidden="true">
                        ${this.setupMode ? 'person_add' : 'login'}
                      </md-icon>
                      ${this.setupMode ? t('auth.createAndLogin') : t('auth.login')}
                    `}
              </md-filled-button>
            </form>
          </section>
        </main>
      </div>
    `;
  }
}
