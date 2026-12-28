import {
  PAGES,
  SIZES,
  expect,
  fakeInsets,
  label,
  open,
  outsideSides,
  sidewaysScroll,
  test,
  atSize,
} from './helpers.js';

// Safari's controls on the closed screen are a strip down the right; the left is the camera's side. 60px is more than
// any gutter, so it shows on every size; 24px is the small one. No control goes under an inset, and what is read, and
// the end of a sideways row, keep 8px past it (iphone-duo-plan.md decision 4; `outsideSides` says why not controls).
const SIDES = [
  { side: 'right', inset: 60 },
  { side: 'left', inset: 60 },
  { side: 'left', inset: 24 },
].map(({ side, inset }) => ({
  name: `a ${inset}px ${side} inset`,
  insets: { [side]: inset },
  keep: { [side]: inset, words: { left: 0, right: 0, [side]: inset + 8 } },
}));

for (const size of SIZES) {
  test.describe(label(size), () => {
    atSize(size);
    for (const entry of PAGES) {
      for (const side of SIDES) {
        test(`${entry.name} keeps clear of ${side.name}`, async ({ page }) => {
          await open(page, entry);
          await fakeInsets(page, side.insets);
          expect(await outsideSides(page, side.keep), `under ${side.name}`).toEqual([]);
          expect(await sidewaysScroll(page), 'the document scrolls sideways').toBe(0);
        });
      }
    }
  });
}
