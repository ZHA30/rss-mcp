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
