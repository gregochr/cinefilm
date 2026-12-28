import { SIZES, atSize, expect, label, open, pageNamed, resize, test } from './helpers.js';

// The open Duo, upright (Medium) and on its side (Wide, and short): what fits the first screen, and how many across.
const size = (name) => SIZES.find((entry) => entry.name === name);
const OPEN = [
  { ...size('open portrait'), header: 64, stills: 2, posters: 4, collections: 2 },
  { ...size('open landscape'), header: 80, stills: 3, posters: 6, collections: 4 },
];

const region = (page, name) => page.getByRole('region', { name, exact: true });
/** A Continue watching card is named for its film and what is left of it; "See all" is not one. */
const cards = (page) => region(page, 'Continue watching').getByRole('link', { name: / left/ });
const posters = (scope) => scope.getByRole('link', { name: /^(?!See all)/ });
const COLLECTIONS = {
  name: 'collections',
  path: '/library/collections',
  ready: (page) => page.getByRole('tabpanel').getByRole('link').first(),
};
const COLLECTION = {
  name: 'collection',
  path: '/collections/1',
  ready: (page) => page.getByRole('heading', { level: 1 }),
};

/**
 * How many of `item` fit across `container`: the columns of its grid, however few items there are. The items are wider
 * than all the gaps together, so the division rounds down to the count.
 */
async function across(container, item) {
  const outer = await container.boundingBox();
  const inner = await item.first().boundingBox();
  return Math.floor(outer.width / inner.width);
}

const bottomOf = async (locator) => {
  const box = await locator.boundingBox();
  return box.y + box.height;
};

for (const at of OPEN) {
  test.describe(label(at), () => {
    atSize(at);

    test('Resume and the next row’s heading are on the first screen', async ({ page }) => {
      await open(page, pageNamed('Home'));
      const resume = page.getByRole('link', { name: 'Resume', exact: true });
      expect(await bottomOf(resume), 'Resume').toBeLessThanOrEqual(at.height);
      const heading = page.getByRole('heading', { name: 'Continue watching', exact: true });
      expect(await bottomOf(heading), 'the row’s heading').toBeLessThanOrEqual(at.height);
      expect((await page.getByRole('banner').boundingBox()).height).toBe(at.header);
    });

    test('Home’s rows are grids of an even number of posters', async ({ page }) => {
      await open(page, pageNamed('Home'));
      const row = region(page, 'Recently added');
      expect(await across(row, posters(row))).toBe(at.posters);
      expect(await across(region(page, 'Continue watching'), cards(page))).toBe(at.stills);
      await expect(cards(page)).toHaveCount(at.stills === 3 ? 3 : 4);
    });

    for (const [name, entry, count] of [
      ['the Library', pageNamed('Library'), at.posters],
      ['Collections', COLLECTIONS, at.collections],
    ]) {
      test(`${name} is ${count} across`, async ({ page }) => {
        await open(page, entry);
        const panel = page.getByRole('tabpanel');
        expect(await across(panel, panel.getByRole('link'))).toBe(count);
      });
    }

    test(`a person’s films and a collection are ${at.posters} across`, async ({ page }) => {
      await open(page, pageNamed('person'));
      const films = region(page, 'In your library');
      expect(await across(films, films.getByRole('link'))).toBe(at.posters);
      await open(page, COLLECTION);
      const main = page.getByRole('main');
      expect(await across(main, main.getByRole('link'))).toBe(at.posters);
    });

    test('Admin’s sections are tabs over the section', async ({ page }) => {
      await open(page, pageNamed('Admin'));
      const tabs = page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link');
      const [first, second] = [await tabs.nth(0).boundingBox(), await tabs.nth(1).boundingBox()];
      expect(second.y).toBe(first.y);
      expect(second.x).toBeGreaterThan(first.x + first.width);
    });
  });
}

test.describe(label(size('open portrait')), () => {
  atSize(size('open portrait'));

  test('the hero is 430px with a 46px title, as board 03', async ({ page }) => {
    await open(page, pageNamed('Home'));
    const hero = page.getByRole('region', { name: /^Resume / });
    expect((await hero.boundingBox()).height).toBe(430);
    await expect(hero.getByRole('heading', { level: 1 })).toHaveCSS('font-size', '46px');
  });

  test('turning the phone moves focus from the card that goes to the last one left', async ({
    page,
  }) => {
    await open(page, pageNamed('Home'));
    await cards(page).nth(3).focus();
    await resize(page, size('open landscape'));
    await expect(cards(page)).toHaveCount(3);
    await expect(cards(page).nth(2)).toBeFocused();
  });
});

test.describe(label(size('closed landscape')), () => {
  atSize(size('closed landscape'));

  // The loading skeleton takes this height: a hero that grew to its words would move the rows when it arrived.
  test('the shortest hero is as tall as it was asked to be', async ({ page }) => {
    await open(page, pageNamed('Home'));
    const hero = page.getByRole('region', { name: /^Resume / });
    expect((await hero.boundingBox()).height).toBe(320);
  });
});
