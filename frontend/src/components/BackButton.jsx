import { BackIcon } from './icons.jsx';

/**
 * The back button: a chevron and the name of where it goes, in the top-left corner of every screen inside a section.
 * The second press of a double click is ignored, as is a held Enter: each would go back again from the next screen.
 */
export default function BackButton({ label, onPress, className = '' }) {
  return (
    <button
      type="button"
      className={`back${className ? ` ${className}` : ''}`}
      aria-label={label === 'Back' ? label : `Back to ${label}`}
      onClick={(event) => {
        if (event.detail > 1) return;
        onPress();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.repeat) event.preventDefault();
      }}
    >
      <BackIcon size={20} />
      <span>{label}</span>
    </button>
  );
}
