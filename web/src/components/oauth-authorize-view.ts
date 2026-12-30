import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { DEFAULT_SEED_COLOR } from '../styles/dynamic-theme';
import { LocaleController, t } from '../i18n';
import { sharedFormStyles } from '../styles/shared';
import './auth-shell';
import './brand-badge';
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

  private get redirectHost(): string {
    try {
      return new URL(this.redirectUri).host;
    } catch {
      return this.redirectUri;
    }
  }

  static styles = [
    sharedFormStyles,
    css`
      :host {
        display: block;
      }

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

      .form-desc {
        margin: 0;
        font: var(--md-sys-typescale-body-medium);
        color: var(--md-sys-color-on-surface-variant);
      }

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
    `,
  ];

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
      this.decisionError = err instanceof Error ? err.message : t('oauthAuth.errFailed');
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
    } catch (err) {
      // Never fall back to a client-supplied redirect_uri; only server-returned redirect_to is trusted.
      this.decisionError = err instanceof Error ? err.message : t('oauthAuth.errDeniedFailed');
      this.decision = 'pending';
    } finally {
      this.submitting = false;
    }
  }

  private handleReset() {
    this.decision = 'pending';
  }

  private emitExitPreview() {
    this.dispatchEvent(
      new CustomEvent('exit-oauth-authorize', {
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    return html`
      <rss-auth-shell
        wide
        .darkTheme=${this.darkTheme}
        .seedColor=${this.seedColor}
        .panelLabel=${this.clientName || t('oauthAuth.title')}
        .formLabel=${t('oauthAuth.title')}
      >
            <div class="client-card" slot="panel">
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
                          <rss-brand-badge></rss-brand-badge>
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
                          <rss-brand-badge></rss-brand-badge>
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
      </rss-auth-shell>
    `;
  }
}
