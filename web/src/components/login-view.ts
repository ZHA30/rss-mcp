import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { DEFAULT_SEED_COLOR } from '../styles/dynamic-theme';
import { LocaleController, t } from '../i18n';
import { sharedFormStyles } from '../styles/shared';
import './auth-shell';
import './brand-badge';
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

  static styles = [
    sharedFormStyles,
    css`
      :host {
        display: block;
      }

      .form-header {
        display: flex;
        align-items: center;
        gap: 12px;
      }

      .submit-btn {
        width: 100%;
        margin-top: 4px;
        --md-filled-button-container-height: 44px;
      }
    `,
  ];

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

  render() {
    const title = this.setupMode ? t('auth.setup') : t('auth.login');
    return html`
      <rss-auth-shell
        .darkTheme=${this.darkTheme}
        .seedColor=${this.seedColor}
        .formLabel=${title}
      >
            <div class="form-header">
              <h1 class="form-title">${this.setupMode ? t('auth.setup') : t('auth.login')}</h1>
              <rss-brand-badge></rss-brand-badge>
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
      </rss-auth-shell>
    `;
  }
}
