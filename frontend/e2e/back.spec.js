import { SIZES, expect, label, open, pageNamed, test, atSize } from './helpers.js';

/** Where the back button is. Its width follows the name of where it goes, so that is not compared. */
async function backPosition(page, name) {
  await open(page, pageNamed(name));
  const box = await page.getByRole('button', { name: /^Back to / }).boundingBox();
  return { x: Math.round(box.x), y: Math.round(box.y), height: Math.round(box.height) };
}

for (const size of SIZES) {
  test.describe(label(size), () => {
    atSize(size);
    test('the back button is in the same place on the film, person and player', async ({
      page,
    }) => {
      const film = await backPosition(page, 'film');
      expect(await backPosition(page, 'person'), 'person').toEqual(film);
      expect(await backPosition(page, 'player'), 'player').toEqual(film);
    });
  });
}
