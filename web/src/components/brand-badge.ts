import { LitElement, css, html } from 'lit';
import { customElement } from 'lit/decorators.js';

@customElement('rss-brand-badge')
export class RssBrandBadge extends LitElement {
  static styles = css`
    :host {
      display: inline-flex;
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
      font-weight: 700;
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
  `;

  render() {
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
}

declare global {
  interface HTMLElementTagNameMap {
    'rss-brand-badge': RssBrandBadge;
  }
}
