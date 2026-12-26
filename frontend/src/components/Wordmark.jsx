/**
 * The stand-in mark until a logo is designed: a rounded-rectangle frame outline, 22 by 16 with a 3px stroke.
 * Decorative (the words beside it name the app); its colour comes from `currentColor`.
 */
export function FrameMark({ width = 22 }) {
  return (
    <svg
      className="frame-mark"
      data-testid="frame-mark"
      width={width}
      height={(width * 16) / 22}
      viewBox="0 0 22 16"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="1.5"
        y="1.5"
        width="19"
        height="13"
        rx="2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
      />
    </svg>
  );
}

/** The frame beside "CineFilm": the header's home link and the sign-in card. */
export default function Wordmark() {
  return (
    <>
      <FrameMark />
      <span>CineFilm</span>
    </>
  );
}
