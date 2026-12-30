import { LitElement, css, html, nothing, svg } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { DEFAULT_SEED_COLOR } from '../styles/dynamic-theme';
import './theme-toolbar';

/**
 * Shared auth page chrome: diagonal icon wallpaper, theme toolbar and a dual-column card.
 * Slots: `panel` (extra content under the emblem in the left column) and default (form column).
 */
@customElement('rss-auth-shell')
export class RssAuthShell extends LitElement {
  @property({ type: Boolean }) darkTheme = false;
  @property({ type: String }) seedColor = DEFAULT_SEED_COLOR;
  /** Wider card + stacked emblem/panel content (used by the OAuth consent screen). */
  @property({ type: Boolean, reflect: true }) wide = false;
  @property({ type: String }) panelLabel = '';
  @property({ type: String }) formLabel = '';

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

    .page-pattern {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      z-index: 0;
      opacity: 0.085;
    }

    rss-theme-toolbar {
      position: fixed;
      top: 16px;
      right: 16px;
      z-index: 20;
    }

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

    :host([wide]) .auth-shell {
      max-width: 820px;
      grid-template-columns: 320px 1fr;
    }

    .brand-panel {
      position: relative;
      min-height: 360px;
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
      width: 120px;
      height: 120px;
      border-radius: 32px;
      background: var(--app-card-surface);
      border: 1px solid var(--md-sys-color-outline-variant);
      display: grid;
      place-items: center;
      box-shadow: 0 8px 24px -12px rgba(0, 0, 0, 0.22);
    }

    :host([wide]) .emblem-stage {
      width: 104px;
      height: 104px;
      border-radius: 28px;
    }

    .logo {
      width: 72px;
      height: 72px;
      display: block;
    }

    :host([wide]) .logo {
      width: 62px;
      height: 62px;
    }

    .form-panel {
      padding: 44px 40px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 28px;
    }

    @media (max-width: 760px) {
      .page {
        padding: 72px 16px 24px;
        justify-content: flex-start;
      }

      rss-theme-toolbar {
        top: 12px;
        right: 12px;
      }

      .auth-shell,
      :host([wide]) .auth-shell {
        max-width: 440px;
        grid-template-columns: 1fr;
      }

      .brand-panel {
        min-height: 152px;
        padding: 24px;
        gap: 16px;
        border-right: none;
        border-bottom: 1px solid var(--md-sys-color-outline-variant);
      }

      .emblem-stage,
      :host([wide]) .emblem-stage {
        width: 80px;
        height: 80px;
        border-radius: 22px;
      }

      .logo,
      :host([wide]) .logo {
        width: 48px;
        height: 48px;
      }

      .form-panel {
        padding: 28px 24px 32px;
        gap: 24px;
      }
    }
  `;

  render() {
    return html`
      <div class="page">
        <svg class="page-pattern" aria-hidden="true">
          <defs>
            <pattern
              id="auth-rss-mcp-grid"
              width="92"
              height="92"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(-24)"
            >
              ${this.renderBot(10, 10)} ${this.renderRss(56, 10)} ${this.renderRss(10, 56)}
              ${this.renderBot(56, 56)}
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#auth-rss-mcp-grid)" />
        </svg>

        <rss-theme-toolbar .darkTheme=${this.darkTheme} .seedColor=${this.seedColor}>
        </rss-theme-toolbar>

        <main class="auth-shell">
          <section class="brand-panel" aria-label=${this.panelLabel || nothing}>
            <svg
              class="panel-art"
              viewBox="0 0 300 360"
              preserveAspectRatio="xMidYMid slice"
              fill="none"
              aria-hidden="true"
            >
              <defs>
                <pattern id="panel-dot-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                  <circle
                    cx="2"
                    cy="2"
                    r="1.1"
                    fill="var(--md-sys-color-on-surface)"
                    opacity="0.12"
                  />
                </pattern>
              </defs>
              <rect width="300" height="360" fill="url(#panel-dot-grid)" />
              <circle cx="36" cy="34" r="118" fill="var(--md-sys-color-primary-container)" opacity="0.65" />
              <circle cx="274" cy="332" r="128" fill="var(--md-sys-color-secondary-container)" opacity="0.72" />
              <circle
                cx="150"
                cy="150"
                r="92"
                stroke="var(--md-sys-color-primary)"
                stroke-width="1.2"
                stroke-dasharray="5 6"
                opacity="0.34"
              />
              <circle
                cx="150"
                cy="150"
                r="134"
                stroke="var(--md-sys-color-outline-variant)"
                stroke-width="1"
                opacity="0.75"
              />
              <circle cx="85" cy="85" r="4.5" fill="var(--md-sys-color-primary)" opacity="0.65" />
              <circle cx="215" cy="215" r="4.5" fill="var(--md-sys-color-tertiary)" opacity="0.65" />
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
            <slot name="panel"></slot>
          </section>

          <section class="form-panel" aria-label=${this.formLabel || nothing}>
            <slot></slot>
          </section>
        </main>
      </div>
    `;
  }

  private renderBot(x: number, y: number) {
    return svg`<g
      transform="translate(${x} ${y}) scale(1.05)"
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
    </g>`;
  }

  private renderRss(x: number, y: number) {
    return svg`<g
      transform="translate(${x} ${y}) scale(1.05)"
      fill="none"
      stroke="var(--md-sys-color-primary)"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M4 11a9 9 0 0 1 9 9" />
      <path d="M4 4a16 16 0 0 1 16 16" />
      <circle cx="5" cy="19" r="1.4" fill="var(--md-sys-color-primary)" />
    </g>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'rss-auth-shell': RssAuthShell;
  }
}
