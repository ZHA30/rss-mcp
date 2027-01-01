import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { DEFAULT_SEED_COLOR, SEED_PRESETS } from '../styles/dynamic-theme';
import { LocaleController, t, toggleLocale } from '../i18n';
import { sharedReducedMotionStyles } from '../styles/shared';

/** Locale switch + seed-color popover + dark/light toggle. Emits `change-seed-color` and `toggle-theme`. */
@customElement('rss-theme-toolbar')
export class RssThemeToolbar extends LitElement {
  readonly i18n = new LocaleController(this);
  @property({ type: Boolean }) darkTheme = false;
  @property({ type: String }) seedColor = DEFAULT_SEED_COLOR;
  @state() private pickerOpen = false;

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('click', this.handleDocumentClick);
    window.addEventListener('keydown', this.handleKeydown);
  }

  disconnectedCallback() {
    window.removeEventListener('click', this.handleDocumentClick);
    window.removeEventListener('keydown', this.handleKeydown);
    super.disconnectedCallback();
  }

  private handleKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && this.pickerOpen) {
      e.preventDefault();
      this.closePicker(true);
    }
  };

  private closePicker(restoreFocus = false) {
    this.pickerOpen = false;
    if (restoreFocus) {
      const trigger = this.renderRoot.querySelector<HTMLElement>('.theme-picker-wrap > md-icon-button');
      trigger?.focus();
    }
  }

  private async togglePicker() {
    const opening = !this.pickerOpen;
    this.pickerOpen = opening;
    if (opening) {
      await this.updateComplete;
      const target =
        this.renderRoot.querySelector<HTMLElement>('.swatch-btn.active') ??
        this.renderRoot.querySelector<HTMLElement>('.swatch-btn');
      target?.focus();
    }
  }

  private handleDocumentClick = (e: MouseEvent) => {
    if (!this.pickerOpen) return;
    const wrap = this.renderRoot.querySelector('.theme-picker-wrap');
    if (wrap && !e.composedPath().includes(wrap)) this.pickerOpen = false;
  };

  static styles = [
    sharedReducedMotionStyles,
    css`
      *,
      *::before,
      *::after {
        box-sizing: border-box;
      }

      :host {
        display: inline-flex;
      }

      .utility-bar {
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
        transition:
          transform 120ms ease,
          border-color 120ms ease;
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
    `,
  ];

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  render() {
    return html`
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
            aria-expanded=${String(this.pickerOpen)}
            title=${t('theme.palette')}
            @click=${(e: Event) => {
              e.stopPropagation();
              void this.togglePicker();
            }}
          >
            <md-icon aria-hidden="true">palette</md-icon>
          </md-icon-button>

          ${this.pickerOpen
            ? html`
                <div class="theme-popover" role="dialog" aria-label=${t('theme.paletteTitle')}>
                  <div class="theme-popover-title">${t('theme.paletteTitle')}</div>
                  <div class="swatch-grid">
                    ${SEED_PRESETS.map((preset) => {
                      const name = t(preset.nameKey);
                      return html`
                        <button
                          type="button"
                          class="swatch-btn ${this.seedColor === preset.hex ? 'active' : ''}"
                          style="background: ${preset.hex}"
                          aria-label=${name}
                          title=${name}
                          @click=${() => this.emit('change-seed-color', { hex: preset.hex })}
                        >
                          ${this.seedColor === preset.hex
                            ? html`<md-icon aria-hidden="true">check</md-icon>`
                            : null}
                        </button>
                      `;
                    })}
                  </div>
                  <div class="custom-color-row">
                    <label class="custom-color-label">
                      <input
                        class="custom-color-input"
                        type="color"
                        aria-label=${t('theme.customColor')}
                        .value=${this.seedColor}
                        @input=${(e: Event) =>
                          this.emit('change-seed-color', {
                            hex: (e.target as HTMLInputElement).value,
                          })}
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
          @click=${() => this.emit('toggle-theme')}
        >
          <md-icon aria-hidden="true">${this.darkTheme ? 'light_mode' : 'dark_mode'}</md-icon>
        </md-icon-button>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'rss-theme-toolbar': RssThemeToolbar;
  }
}
