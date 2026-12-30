import { LitElement, css, html } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { MdDialog } from '@material/web/dialog/dialog.js';
import type { CreateChannelPayload } from '../types';
import { MAX_CHANNEL_INSTRUCTIONS } from '../format';
import { LocaleController, t } from '../i18n';

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$|^[a-z0-9]{2}$/;

@customElement('rss-channel-create-dialog')
export class RssChannelCreateDialog extends LitElement {
  readonly i18n = new LocaleController(this);
  @property({ type: Array }) existingSlugs: string[] = [];
  @property({ type: Array }) archivedSlugs: string[] = [];

  @query('md-dialog') private dialogEl!: MdDialog;
  @state() private submitting = false;

  @state() private slug = '';
  @state() private channelTitle = '';
  @state() private description = '';
  @state() private maxItems = '50';
  @state() private language = 'zh-CN';
  @state() private tagsText = '';
  @state() private siteUrl = '';
  @state() private imageUrl = '';
  @state() private ttl = '';
  @state() private instructions = '';
  @state() private showAdvanced = false;
  @state() private errors: Record<string, string> = {};

  static styles = css`
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    md-dialog {
      max-width: min(620px, calc(100vw - 32px));
      width: min(620px, calc(100vw - 32px));
    }

    .form-body {
      display: flex;
      flex-direction: column;
      gap: 16px;
      padding-top: 6px;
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
      --md-outlined-text-field-input-text-line-height: 20px;
    }

    .advanced-toggle {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      padding: 10px 14px;
      border: 1px solid var(--md-sys-color-outline-variant);
      border-radius: var(--md-sys-shape-corner-medium);
      background: var(--md-sys-color-surface-container-low);
      color: var(--md-sys-color-on-surface-variant);
      font: var(--md-sys-typescale-label-large);
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease;
    }

    .advanced-toggle:hover {
      background: var(--md-sys-color-surface-container);
      color: var(--md-sys-color-on-surface);
    }

    .advanced-toggle:focus-visible {
      outline: 2px solid var(--md-sys-color-primary);
      outline-offset: 2px;
    }

    .advanced-left {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }

    .advanced-left md-icon,
    .advanced-toggle .expand-icon {
      font-size: 18px;
      width: 18px;
      height: 18px;
    }

    .advanced-panel {
      display: grid;
      grid-template-columns: 1fr 1fr;
      align-items: start;
      gap: 14px 16px;
      padding: 16px;
      border: 1px solid var(--md-sys-color-outline-variant);
      border-radius: var(--md-sys-shape-corner-medium);
      background: var(--md-sys-color-surface-container-low);
    }

    .quota-row {
      grid-column: 1 / -1;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font: var(--md-sys-typescale-label-large);
      color: var(--md-sys-color-on-surface-variant);
    }

    .quota-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 26px;
      padding: 0 10px;
      border-radius: var(--md-sys-shape-corner-full);
      background: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface-variant);
      font-family: var(--md-ref-typeface-mono);
      font-size: 12px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }

    .quota-ring {
      position: relative;
      width: 16px;
      height: 16px;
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
      --md-circular-progress-size: 16px;
      --md-circular-progress-active-indicator-width: 14;
    }

    .mono {
      font-family: var(--md-ref-typeface-mono);
    }

    .dialog-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 10px;
    }

    @media (max-width: 600px) {
      .form-grid,
      .advanced-panel {
        grid-template-columns: 1fr;
      }
    }
  `;

  /** Closes the dialog; the host calls this only after creation succeeds. */
  public close() {
    this.submitting = false;
    this.dialogEl?.close();
  }

  /** Lets the host mark the dialog busy while the create request is in flight. */
  public setSubmitting(value: boolean) {
    this.submitting = value;
  }

  public open() {
    this.submitting = false;
    this.slug = '';
    this.channelTitle = '';
    this.description = '';
    this.maxItems = '50';
    this.language = 'zh-CN';
    this.tagsText = '';
    this.siteUrl = '';
    this.imageUrl = '';
    this.ttl = '';
    this.instructions = '';
    this.showAdvanced = false;
    this.errors = {};
    this.dialogEl?.show();
  }

  private validateUrl(raw: string): boolean {
    if (!raw.trim()) return true;
    try {
      const u = new URL(raw.trim());
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  private handleSubmit(e: Event) {
    e.preventDefault();
    void this.handleCreate();
  }

  private async handleCreate() {
    if (this.submitting) return;
    const errs: Record<string, string> = {};
    const slug = this.slug.trim().toLowerCase();
    if (!SLUG_REGEX.test(slug)) {
      errs.slug = t('create.errSlug');
    } else if (this.archivedSlugs.includes(slug)) {
      errs.slug = t('create.errSlugArchived');
    } else if (this.existingSlugs.includes(slug)) {
      errs.slug = t('create.errSlugExists', { slug });
    }

    const title = this.channelTitle.trim();
    if (!title || title.length > 200) {
      errs.title = t('create.errTitle');
    }

    const description = this.description.trim();
    if (!description || description.length > 1000) {
      errs.description = t('create.errDesc');
    }

    const maxItemsNum = Number(this.maxItems);
    if (!Number.isInteger(maxItemsNum) || maxItemsNum < 1 || maxItemsNum > 500) {
      errs.maxItems = t('create.errMaxItems');
    }

    const language = this.language.trim();
    if (language.length < 2 || language.length > 32) {
      errs.language = t('create.errLang');
    }

    if (!this.validateUrl(this.siteUrl)) {
      errs.siteUrl = t('create.errUrl');
    }
    if (!this.validateUrl(this.imageUrl)) {
      errs.imageUrl = t('create.errUrl');
    }

    let ttlNum: number | null = null;
    if (this.ttl.trim()) {
      const parsed = Number(this.ttl.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10080) {
        errs.ttl = t('create.errTtl');
      } else {
        ttlNum = parsed;
      }
    }

    const trimmedInst = this.instructions.trim();
    if (trimmedInst.length > MAX_CHANNEL_INSTRUCTIONS) {
      errs.instructions = t('create.errInstructions', { max: MAX_CHANNEL_INSTRUCTIONS });
    }

    if (errs.siteUrl || errs.imageUrl || errs.ttl || errs.instructions) {
      this.showAdvanced = true;
    }

    this.errors = errs;
    if (Object.keys(errs).length > 0) {
      await this.updateComplete;
      const firstInvalid = this.renderRoot.querySelector<HTMLElement>(
        'md-outlined-text-field[error]',
      );
      firstInvalid?.focus();
      return;
    }

    const tags = this.tagsText
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    const payload: CreateChannelPayload = {
      slug,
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

    this.submitting = true;
    this.dispatchEvent(
      new CustomEvent('create-channel', {
        detail: payload,
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    const instLen = this.instructions.trim().length;
    const slugPreview = this.slug.trim().toLowerCase() || '<slug>';
    const advancedFilledCount = [this.siteUrl, this.imageUrl, this.ttl, this.instructions].filter(
      (v) => v.trim().length > 0,
    ).length;

    return html`
      <md-dialog>
        <div slot="headline">${t('create.headline')}</div>
        <form
          id="create-channel-form"
          slot="content"
          class="form-body"
          novalidate
          @submit=${this.handleSubmit}
        >
          <div class="form-grid">
            <md-outlined-text-field
              label=${t('create.title')}
              placeholder=${t('create.titlePlaceholder')}
              ?required=${true}
              .value=${this.channelTitle}
              ?error=${Boolean(this.errors.title)}
              .errorText=${this.errors.title ?? ''}
              @input=${(e: Event) => (this.channelTitle = (e.target as HTMLInputElement).value)}
            ></md-outlined-text-field>

            <md-outlined-text-field
              label=${t('create.slug')}
              placeholder=${t('create.slugPlaceholder')}
              supporting-text="/feed/${slugPreview}.xml"
              ?required=${true}
              .value=${this.slug}
              ?error=${Boolean(this.errors.slug)}
              .errorText=${this.errors.slug ?? ''}
              @input=${(e: Event) => (this.slug = (e.target as HTMLInputElement).value)}
            ></md-outlined-text-field>

            <md-outlined-text-field
              class="full"
              label=${t('create.description')}
              type="textarea"
              rows="2"
              ?required=${true}
              .value=${this.description}
              ?error=${Boolean(this.errors.description)}
              .errorText=${this.errors.description ?? ''}
              @input=${(e: Event) => (this.description = (e.target as HTMLInputElement).value)}
            ></md-outlined-text-field>

            <md-outlined-text-field
              label=${t('create.maxItems')}
              type="number"
              ?required=${true}
              .value=${this.maxItems}
              ?error=${Boolean(this.errors.maxItems)}
              .errorText=${this.errors.maxItems ?? ''}
              @input=${(e: Event) => (this.maxItems = (e.target as HTMLInputElement).value)}
            ></md-outlined-text-field>

            <md-outlined-text-field
              label=${t('create.language')}
              placeholder="zh-CN / en-US"
              ?required=${true}
              .value=${this.language}
              ?error=${Boolean(this.errors.language)}
              .errorText=${this.errors.language ?? ''}
              @input=${(e: Event) => (this.language = (e.target as HTMLInputElement).value)}
            ></md-outlined-text-field>

            <md-outlined-text-field
              class="full"
              label=${t('create.tags')}
              placeholder="ai, daily, engineering"
              .value=${this.tagsText}
              @input=${(e: Event) => (this.tagsText = (e.target as HTMLInputElement).value)}
            ></md-outlined-text-field>
          </div>

          <button
            type="button"
            class="advanced-toggle"
            aria-expanded=${String(this.showAdvanced)}
            @click=${() => (this.showAdvanced = !this.showAdvanced)}
          >
            <span class="advanced-left">
              <md-icon aria-hidden="true">tune</md-icon>
              <span>
                ${t('create.moreOptions')}${advancedFilledCount > 0 ? ` (${advancedFilledCount})` : ''}
              </span>
            </span>
            <md-icon class="expand-icon" aria-hidden="true">
              ${this.showAdvanced ? 'expand_less' : 'expand_more'}
            </md-icon>
          </button>

          ${this.showAdvanced
            ? html`
                <div class="advanced-panel">
                  <md-outlined-text-field
                    label=${t('create.siteUrl')}
                    .value=${this.siteUrl}
                    ?error=${Boolean(this.errors.siteUrl)}
                    .errorText=${this.errors.siteUrl ?? ''}
                    @input=${(e: Event) => (this.siteUrl = (e.target as HTMLInputElement).value)}
                  ></md-outlined-text-field>

                  <md-outlined-text-field
                    label=${t('create.imageUrl')}
                    .value=${this.imageUrl}
                    ?error=${Boolean(this.errors.imageUrl)}
                    .errorText=${this.errors.imageUrl ?? ''}
                    @input=${(e: Event) => (this.imageUrl = (e.target as HTMLInputElement).value)}
                  ></md-outlined-text-field>

                  <md-outlined-text-field
                    class="full"
                    label=${t('create.ttl')}
                    type="number"
                    .value=${this.ttl}
                    ?error=${Boolean(this.errors.ttl)}
                    .errorText=${this.errors.ttl ?? ''}
                    @input=${(e: Event) => (this.ttl = (e.target as HTMLInputElement).value)}
                  ></md-outlined-text-field>

                  <div class="quota-row">
                    <span>${t('create.instructions')}</span>
                    <span class="quota-pill">
                      <span class="quota-ring">
                        <md-circular-progress
                          aria-label="${instLen} / ${MAX_CHANNEL_INSTRUCTIONS}"
                          value=${Math.min(1, instLen / MAX_CHANNEL_INSTRUCTIONS)}
                        ></md-circular-progress>
                      </span>
                      <span>${instLen} / ${MAX_CHANNEL_INSTRUCTIONS}</span>
                    </span>
                  </div>

                  <md-outlined-text-field
                    class="full mono-field"
                    label=${t('create.instructions')}
                    type="textarea"
                    rows="4"
                    .value=${this.instructions}
                    ?error=${Boolean(this.errors.instructions)}
                    .errorText=${this.errors.instructions ?? ''}
                    @input=${(e: Event) =>
                      (this.instructions = (e.target as HTMLInputElement).value)}
                  ></md-outlined-text-field>
                </div>
              `
            : null}

          <button type="submit" hidden aria-hidden="true" tabindex="-1"></button>
        </form>

        <div slot="actions" class="dialog-actions">
          <md-outlined-button @click=${() => this.dialogEl?.close()}>
            ${t('common.cancel')}
          </md-outlined-button>
          <md-filled-button ?disabled=${this.submitting} @click=${() => void this.handleCreate()}>
            ${t('common.create')}
          </md-filled-button>
        </div>
      </md-dialog>
    `;
  }
}
