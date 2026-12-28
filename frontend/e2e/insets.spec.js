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

// Safari's controls on the closed screen are a strip down the right; the left is the camera's side.
const SIDES = [
  { name: 'a 60px right inset', insets: { right: 60 }, keep: { right: 60 } },
  { name: 'a 24px left inset', insets: { left: 24 }, keep: { left: 24 } },
];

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
