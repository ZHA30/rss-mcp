import { LitElement, css, html, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { MdDialog } from '@material/web/dialog/dialog.js';
import type { GlobalInstructionsModel } from '../types';
import { formatRelativeTime } from '../format';
import { LocaleController, t } from '../i18n';

@customElement('rss-global-instructions-view')
export class RssGlobalInstructionsView extends LitElement {
  readonly i18n = new LocaleController(this);
  @property({ type: Object }) model!: GlobalInstructionsModel;

  @query('#clear-dialog') private clearDialog!: MdDialog;

  @state() private draft = '';
  @state() private errorText = '';
  private syncedSig = '';
  private syncedDraft = '';

  static styles = css`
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
      display: flex;
      align-items: center;
      gap: 10px;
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

    .meta-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .meta-pill {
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
      white-space: nowrap;
      flex-shrink: 0;
    }

    .meta-pill.accent {
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      font-weight: 600;
    }

    .meta-pill md-icon {
      font-size: 14px;
      width: 14px;
      height: 14px;
    }

    .danger-btn {
      --md-filled-button-container-color: var(--md-sys-color-error);
      --md-filled-button-label-text-color: var(--md-sys-color-on-error);
    }

    .danger-outlined-btn {
      --md-outlined-button-label-text-color: var(--md-sys-color-error);
      --md-outlined-button-outline-color: var(--md-sys-color-error);
      --md-outlined-button-icon-color: var(--md-sys-color-error);
    }

    .editor-card {
      padding: 20px;
      border-radius: var(--md-sys-shape-corner-large);
      background: var(--app-card-surface, var(--md-sys-color-surface-container-lowest));
      border: 1px solid var(--md-sys-color-outline-variant);
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    md-outlined-text-field {
      width: 100%;
      --md-outlined-text-field-input-text-font: var(--md-ref-typeface-mono);
      --md-outlined-text-field-input-text-size: 13px;
      --md-outlined-text-field-input-text-line-height: 22px;
    }

    .actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding-top: 4px;
    }

    .left-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .quota-pill {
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

    .quota-ring {
      position: relative;
      width: 22px;
      height: 22px;
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .quota-ring::before {
      content: '';
      position: absolute;
      inset: 2px;
      border-radius: 50%;
      border: 2px solid var(--md-sys-color-outline-variant);
      pointer-events: none;
    }

    .quota-ring md-circular-progress {
      --md-circular-progress-size: 22px;
      --md-circular-progress-active-indicator-width: 12;
    }

    .quota-pill.dirty {
      border-color: transparent;
      background: var(--md-sys-color-primary-container);
      color: var(--md-sys-color-on-primary-container);
      font-family: var(--md-ref-typeface-brand);
      font-weight: 600;
    }

    .quota-pill.quota-warn {
      border-color: transparent;
      background: var(--md-sys-color-tertiary-container);
      color: var(--md-sys-color-on-tertiary-container);
      --md-circular-progress-active-indicator-color: var(--md-sys-color-tertiary);
    }

    .quota-pill.quota-danger {
      border-color: transparent;
      background: var(--md-sys-color-error-container);
      color: var(--md-sys-color-on-error-container);
      --md-circular-progress-active-indicator-color: var(--md-sys-color-error);
    }

    .right-actions {
      display: flex;
      align-items: center;
      gap: 10px;
    }
  `;

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('keydown', this.handleKeydown);
  }

  disconnectedCallback() {
    window.removeEventListener('keydown', this.handleKeydown);
    super.disconnectedCallback();
  }

  private handleKeydown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (this.isDirty && this.draft.trim().length > 0 && this.draft.trim().length <= this.model.max_length) {
        this.handleSave();
      }
    }
  };

  protected willUpdate(changed: PropertyValues<this>) {
    if (changed.has('model') && this.model) {
      const nextInstructions = this.model.instructions ?? '';
      const nextSig = `${this.model.version ?? ''}\n${nextInstructions}`;
      if (!this.syncedSig) {
        this.draft = nextInstructions;
        this.syncedDraft = nextInstructions;
        this.syncedSig = nextSig;
        this.errorText = '';
      } else if (nextSig !== this.syncedSig) {
        const userEditedLocally = this.draft.trim() !== this.syncedDraft.trim();
        const matchesIncoming = this.draft.trim() === nextInstructions.trim();
        if (!userEditedLocally || matchesIncoming) {
          this.draft = nextInstructions;
          this.syncedDraft = nextInstructions;
          this.syncedSig = nextSig;
          this.errorText = '';
        }
      }
    }
  }

  public get isDirty(): boolean {
    return this.draft.trim() !== (this.model?.instructions ?? '').trim();
  }

  private handleSave() {
    const trimmed = this.draft.trim();
    if (!trimmed) {
      this.errorText = t('global.errEmpty');
      return;
    }
    if (trimmed.length > this.model.max_length) {
      this.errorText = t('global.errMax', { max: this.model.max_length });
      return;
    }
    this.errorText = '';
    this.dispatchEvent(
      new CustomEvent('save-global-instructions', {
        detail: { instructions: trimmed },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private confirmClear() {
    this.clearDialog?.close();
    this.dispatchEvent(
      new CustomEvent('save-global-instructions', {
        detail: { instructions: null },
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    const currentLen = this.draft.trim().length;
    const maxLen = this.model.max_length;
    const ratio = Math.min(1, currentLen / maxLen);

    return html`
      <div class="header">
        <h1>${t('global.title')}</h1>
        <div class="meta-group">
          ${this.model.version
            ? html`<span class="meta-pill accent">${this.model.version}</span>`
            : null}
          <span class="meta-pill">
            <md-icon aria-hidden="true">schedule</md-icon>
            ${this.model.configured
              ? formatRelativeTime(this.model.updated_at)
              : t('global.unconfigured')}
          </span>
        </div>
      </div>

      <div class="editor-card">
        <md-outlined-text-field
          label=${t('global.label')}
          type="textarea"
          rows="15"
          .value=${this.draft}
          ?error=${Boolean(this.errorText)}
          .errorText=${this.errorText}
          @input=${(e: Event) => {
            this.draft = (e.target as HTMLInputElement).value;
            if (this.errorText) this.errorText = '';
          }}
        ></md-outlined-text-field>

        <div class="actions">
          <div class="left-actions">
            <md-outlined-button
              class="danger-outlined-btn"
              ?disabled=${!this.model.configured}
              @click=${() => this.clearDialog?.show()}
            >
              <md-icon slot="icon" aria-hidden="true">delete_sweep</md-icon>
              ${t('common.clear')}
            </md-outlined-button>
            <span class="quota-pill ${ratio > 0.95 ? 'quota-danger' : ratio > 0.85 ? 'quota-warn' : ''}">
              <span class="quota-ring">
                <md-circular-progress
                  aria-label="${currentLen} / ${maxLen}"
                  value=${ratio}
                ></md-circular-progress>
              </span>
              <span>${currentLen} / ${maxLen}</span>
            </span>
            ${this.isDirty ? html`<span class="quota-pill dirty">${t('common.unsaved')}</span>` : null}
          </div>

          <div class="right-actions">
            <md-outlined-button
              ?disabled=${!this.isDirty}
              @click=${() => {
                this.draft = this.model.instructions ?? '';
                this.errorText = '';
              }}
            >
              <md-icon slot="icon" aria-hidden="true">undo</md-icon>
              ${t('common.restore')}
            </md-outlined-button>
            <md-filled-button
              ?disabled=${!this.isDirty || currentLen === 0 || currentLen > maxLen}
              @click=${this.handleSave}
            >
              <md-icon slot="icon" aria-hidden="true">save</md-icon>
              ${t('common.save')}
            </md-filled-button>
          </div>
        </div>
      </div>

      <md-dialog id="clear-dialog">
        <div slot="headline">${t('global.clearHeadline')}</div>
        <div slot="content">
          ${t('global.clearContent')}
        </div>
        <div slot="actions">
          <md-outlined-button @click=${() => this.clearDialog?.close()}>
            ${t('common.cancel')}
          </md-outlined-button>
          <md-filled-button class="danger-btn" @click=${this.confirmClear}>
            ${t('common.clear')}
          </md-filled-button>
        </div>
      </md-dialog>
    `;
  }
}
