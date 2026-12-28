// How a folding screen is held: folded like a book, like a laptop, or flat (which is also every other screen).
// The caller reads the window; this only decides (docs/engineering/iphone-duo-plan.md, decision 9).

/** Two halves side by side, or one above the other, where `window.viewport.segments` is not there to say. */
export const BOOK_QUERY = '(horizontal-viewport-segments: 2)';
export const LAPTOP_QUERY = '(vertical-viewport-segments: 2)';

const hasArea = (rect) =>
  Number.isFinite(rect?.x) && Number.isFinite(rect.y) && rect.width > 0 && rect.height > 0;

/** `second` starts at or past where `first` ends along one axis, and the two overlap along the other. */
function follows(first, second, [along, size], [across, breadth]) {
  return (
    second[along] >= first[along] + first[size] &&
    first[across] < second[across] + second[breadth] &&
    second[across] < first[across] + first[breadth]
  );
}

const X = ['x', 'width'];
const Y = ['y', 'height'];

function postureOfSegments(segments) {
  if (!Array.isArray(segments) || segments.length !== 2 || !segments.every(hasArea)) return 'flat';
  const [left, right] = [...segments].sort((a, b) => a.x - b.x);
  if (follows(left, right, X, Y)) return 'book';
  const [top, bottom] = [...segments].sort((a, b) => a.y - b.y);
  if (follows(top, bottom, Y, X)) return 'laptop';
  return 'flat';
}

/**
 * 'book', 'laptop' or 'flat'. `segments` is `window.viewport.segments`; only where that is missing are the two media
 * query answers used. `devicePosture` is `navigator.devicePosture.type`.
 */
export function postureOf({ segments, bookQuery, laptopQuery, devicePosture }) {
  // A screen opened flat can still report two segments.
  if (devicePosture === 'continuous') return 'flat';
  if (segments !== undefined && segments !== null) return postureOfSegments(segments);
  // Both at once is a screen in four parts, which nothing is laid out for.
  if (bookQuery === laptopQuery) return 'flat';
  return bookQuery ? 'book' : 'laptop';
}

/**
 * Where a book fold starts and ends, across a window `width` wide: between the two segments, else the middle (as the
 * `--cf-fold-*` tokens fall back).
 */
export function bookFoldSpan(segments, width) {
  if (postureOfSegments(segments) !== 'book') return { start: width / 2, end: width / 2 };
  const [left, right] = [...segments].sort((a, b) => a.x - b.x);
  return { start: left.x + left.width, end: right.x };
}
