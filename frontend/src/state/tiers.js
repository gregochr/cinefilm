// The screen tiers and their edges: the one place that names them. Plain CSS cannot share a media query between files,
// so the stylesheets spell these out as literals and styles/tierGuard.test.js holds them to this list.

/** The widest window of each tier below Desktop, in px. */
export const EDGES = Object.freeze({ compact: 440, medium: 760, wide: 1199 });

const up = (edge) => `(min-width: ${edge + 1}px)`;
const down = (edge) => `(max-width: ${edge}px)`;

export const QUERIES = Object.freeze({
  compact: down(EDGES.compact),
  medium: `${up(EDGES.compact)} and ${down(EDGES.medium)}`,
  wide: `${up(EDGES.medium)} and ${down(EDGES.wide)}`,
  desktop: up(EDGES.wide),
  mediumUp: up(EDGES.compact),
  mediumDown: down(EDGES.medium),
  wideUp: up(EDGES.medium),
  wideDown: down(EDGES.wide),
  short: '(max-height: 620px)',
  veryShort: '(max-height: 500px)',
  // Not short: with Medium only, for the film page's two columns, which a short window does without.
  tall: '(min-height: 621px)',
  // A window taller than it is wide, up to Wide: what covers the lower half of one may cover its middle.
  upright: `${down(EDGES.wide)} and (orientation: portrait)`,
  // Not a tier: a zoomed or very old phone, where words would otherwise be cut.
  tiny: '(max-width: 360px)',
  // The closed screen: the closed Duo is 382 or 385 wide. From 376, because the phones whose window crosses 620px as
  // Safari's bars hide are 375 wide or narrower: they keep the ordinary layout, which does not move under the reader.
  closed: '(min-width: 376px) and (max-width: 440px) and (max-height: 620px)',
});

/** Every media query that mentions a width or a height and may be written in the app. */
export function allowedQueries() {
  const { short, veryShort, tall, upright, tiny, closed, ...widths } = QUERIES;
  const paired = Object.values(widths).flatMap((width) => [
    `${width} and ${short}`,
    `${width} and ${veryShort}`,
  ]);
  return [
    ...Object.values(widths),
    ...paired,
    `${widths.medium} and ${tall}`,
    short,
    veryShort,
    `${veryShort} and (orientation: landscape)`,
    upright,
    tiny,
    closed,
  ];
}

/** The tier of a window this wide: 'compact', 'medium', 'wide' or 'desktop'. */
export function tierOf(width) {
  if (width <= EDGES.compact) return 'compact';
  if (width <= EDGES.medium) return 'medium';
  if (width <= EDGES.wide) return 'wide';
  return 'desktop';
}
