/** The colour behind a film's artwork when the server has none that can be used. */
export const DEFAULT_TINT = '#141416';

const HEX = /^#[0-9a-f]{6}$/i;

/** The film's tint as the API sends it: `#RRGGBB` and nothing else reaches a style. */
export function tintOf(tint) {
  return typeof tint === 'string' && HEX.test(tint) ? tint : DEFAULT_TINT;
}
