import {
  EDGE_SIZES,
  PAGES,
  SIZES,
  expect,
  label,
  open,
  outsideSides,
  sidewaysScroll,
  test,
  atSize,
} from './helpers.js';

for (const size of [...SIZES, ...EDGE_SIZES]) {
  test.describe(label(size), () => {
    atSize(size);
    for (const entry of PAGES) {
      test(`${entry.name} fits the width`, async ({ page }) => {
        await open(page, entry);
        expect(await sidewaysScroll(page), 'the document scrolls sideways').toBe(0);
        expect(await outsideSides(page), 'cut off by the side of the window').toEqual([]);
      });
    }
  });
}
