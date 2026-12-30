import { css } from 'lit';

/** Styles shared by auth-flow views (login / OAuth authorize). */
export const sharedFormStyles = css`
  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  md-outlined-text-field {
    width: 100%;
  }

  .form-title {
    margin: 0;
    font: var(--md-sys-typescale-headline-small);
    color: var(--md-sys-color-on-surface);
  }

  .btn-spinner {
    --md-circular-progress-size: 18px;
    --md-circular-progress-active-indicator-width: 12;
    --md-circular-progress-active-indicator-color: var(--md-sys-color-on-primary);
  }
`;

/** Destructive button variants shared across views and dialogs. */
export const sharedActionStyles = css`
  .danger-btn {
    --md-filled-button-container-color: var(--md-sys-color-error);
    --md-filled-button-label-text-color: var(--md-sys-color-on-error);
  }

  .danger-outlined-btn {
    --md-outlined-button-label-text-color: var(--md-sys-color-error);
    --md-outlined-button-outline-color: var(--md-sys-color-error);
    --md-outlined-button-icon-color: var(--md-sys-color-error);
  }
`;

/** Compact metadata & header pill badges shared across channel/instruction views. */
export const sharedPillStyles = css`
  .meta-pill,
  .header-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: var(--md-sys-shape-corner-full);
    background: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
    font: var(--md-sys-typescale-label-medium);
    color: var(--md-sys-color-on-surface-variant);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
`;

/** Circular capacity / quota ring indicator shared across header & channel views. */
export const sharedQuotaRingStyles = css`
  .cap-ring,
  .quota-ring {
    width: 16px;
    height: 16px;
    transform: rotate(-90deg);
    flex-shrink: 0;
  }

  .cap-ring circle,
  .quota-ring circle {
    fill: none;
    stroke-width: 2.5;
  }

  .cap-ring .ring-track,
  .quota-ring .ring-track {
    stroke: var(--md-sys-color-outline-variant);
  }

  .cap-ring .ring-fill,
  .quota-ring .ring-fill {
    stroke: var(--md-sys-color-primary);
    stroke-linecap: round;
    transition: stroke-dashoffset 220ms ease;
  }
`;

/** Shadow-DOM reduced-motion safeguard. */
export const sharedReducedMotionStyles = css`
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
      scroll-behavior: auto !important;
    }
  }
`;
