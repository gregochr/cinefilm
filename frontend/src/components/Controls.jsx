import { useId } from 'react';

/** "Dim the lights"-style switch: a real checkbox with role="switch". */
export function Switch({ label, checked, onChange }) {
  return (
    <label className="switch">
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch__track" aria-hidden="true" />
      <span className="switch__label">{label}</span>
    </label>
  );
}

// A phone's row of filters scrolls sideways, and a browser leaves a half-shown control where it is when it takes
// focus: bring all of it, ring included, into view.
const showWhole = (e) => e.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });

/**
 * A native select drawn as a filter button. The select lies, unseen, over the words on the button (`text`), so the
 * list, the keys and what is announced are the browser's own. `on` fills the button white, as a pressed filter.
 */
export function FilterSelect({ label, text, icon, on, value, onChange, options, className }) {
  return (
    <span className={['fselect', on && 'fselect--on', className].filter(Boolean).join(' ')}>
      <select
        aria-label={label}
        className="fselect__select"
        value={value}
        onFocus={showWhole}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <span className="fselect__face" aria-hidden="true" data-testid="filter-face">
        {icon}
        <span className="fselect__text">{text}</span>
      </span>
    </span>
  );
}

/** A button group where each option is a toggle with aria-pressed. `hideLabel` keeps the name for AT only. */
export function Segmented({ label, options, value, onChange, hideLabel }) {
  const id = useId();
  return (
    <div className="field">
      <span id={id} className={hideLabel ? 'sr-only' : 'field__label'}>
        {label}
      </span>
      <div role="group" aria-labelledby={id} className="segmented">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            className="segmented__btn"
            aria-pressed={value === o.value}
            onFocus={showWhole}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A native select with its arrow drawn clear of the edge: the film page's pickers and Edit editions'. */
export function Select({ className = '', ...rest }) {
  return (
    <span className="selectbox">
      <select className={`picker${className}`} {...rest} />
      <svg
        className="selectbox__chevron"
        data-testid="select-chevron"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        aria-hidden="true"
      >
        <path d="M5 9l7 7 7-7" />
      </svg>
    </span>
  );
}

/** A labelled <select>. When `inertText` is set it renders a quiet field that is not a control instead. */
// `{children}` stays in the same slot (after the control) in both branches: FilmDetail's "Fix…" button relies on
// React keeping it mounted when the Subtitles field flips between them, so the focus its dialog returns is not lost.
export function Picker({ label, value, onChange, options, inertText, children }) {
  const id = useId();
  if (inertText) {
    return (
      <div className="field">
        <span id={id} className="field__label">
          {label}
        </span>
        <div className="picker picker--inert" aria-labelledby={id} role="group">
          {inertText}
        </div>
        {children}
      </div>
    );
  }
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">
        {label}
      </label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </Select>
      {children}
    </div>
  );
}
