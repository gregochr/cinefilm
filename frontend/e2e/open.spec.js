import {
  SIZES,
  atSize,
  expect,
  label,
  open,
  outsideSides,
  pageNamed,
  resize,
  settle,
  sidewaysScroll,
  test,
} from './helpers.js';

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

    test('Resume and the start of the next row are on the first screen', async ({ page }) => {
      await open(page, pageNamed('Home'));
      const resume = page.getByRole('link', { name: 'Resume', exact: true });
      expect(await bottomOf(resume), 'Resume').toBeLessThanOrEqual(at.height);
      // Upright there is room for a whole card, which a taller hero would push off; on its side, for the heading.
      const next =
        at.height > at.width
          ? cards(page).first()
          : page.getByRole('heading', { name: 'Continue watching', exact: true });
      expect(await bottomOf(next), 'the next row').toBeLessThanOrEqual(at.height);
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

  test('turning the phone does not scroll back to a card the reader has left', async ({ page }) => {
    await open(page, pageNamed('Home'));
    // Safari has no scroll anchoring. Chromium's moves the scroll on some runs, as the row above loses a line.
    await page.addStyleTag({ content: '* { overflow-anchor: none !important }' });
    await cards(page).nth(3).focus();
    await page.evaluate(() => window.scrollTo(0, 1100));
    await settle(page);
    await resize(page, size('open landscape'));
    await expect(cards(page).nth(2)).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(1100);
  });

  test('posters’ titles break between words at the narrow end of Medium', async ({ page }) => {
    await page.setViewportSize({ width: 441, height: 800 });
    await open(page, pageNamed('Home'));
    const broken = await page.getByRole('main').evaluate((main) => {
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const found = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const word of node.textContent.matchAll(/[\p{L}\p{N}’']+/gu)) {
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          if (range.getClientRects().length > 1) found.push(word[0]);
        }
      }
      return found;
    });
    expect(broken).toEqual([]);
  });
});

test.describe(label(size('closed landscape')), () => {
  atSize(size('closed landscape'));

  test('the next row’s heading is whole on the first screen', async ({ page }) => {
    await open(page, pageNamed('Home'));
    const heading = page.getByRole('heading', { name: 'Continue watching', exact: true });
    expect(await bottomOf(heading)).toBeLessThanOrEqual(size('closed landscape').height);
    for (const name of ['Resume', 'Details']) {
      const box = await page.getByRole('link', { name, exact: true }).boundingBox();
      expect(box.height, name).toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe(label(size('open landscape')), () => {
  atSize(size('open landscape'));

  test('a short Wide window’s title is 46px', async ({ page }) => {
    await open(page, pageNamed('Home'));
    const hero = page.getByRole('region', { name: /^Resume / });
    await expect(hero.getByRole('heading', { level: 1 })).toHaveCSS('font-size', '46px');
  });
});

/**
 * Where the first picture or hero ends while loading and once it has arrived. The clock is held still so that the
 * fixtures' answer, which waits on a timer, does not come until it is let go.
 */
async function beforeAndAfter(page, entry, measure) {
  await page.clock.install({ time: new Date('2026-11-15T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-11-15T12:00:01Z'));
  await page.goto(entry.path);
  await expect(page.getByRole('status', { name: 'Loading' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const before = await measure.loading(page);
  await page.clock.resume();
  await expect(entry.ready(page)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return { before, after: await measure.loaded(page) };
}

const skeleton = (page, at) => page.getByTestId('skeleton').nth(at);
const HERO_ENDS = {
  loading: (page) => bottomOf(skeleton(page, 0)),
  loaded: (page) => bottomOf(page.getByTestId('hero-backdrop')),
};
/** The top of the row's first frame, under the hero and the heading. */
const FIRST_FRAME = {
  loading: async (page) => (await skeleton(page, 2).boundingBox()).y,
  loaded: async (page) => (await cards(page).first().boundingBox()).y,
};

// A wider phone on its side is Wide and very short, which none of the Duo's poses is.
const SIDEWAYS = { name: 'iPhone on its side', width: 844, height: 390, touch: true };

// Phones and desktops are as they were before the open Duo's layouts, so only their hero is compared.
for (const at of [...SIZES, SIDEWAYS]) {
  test.describe(label(at), () => {
    atSize(at);

    test('Home’s loading hero is as tall as the hero', async ({ page }) => {
      const { before, after } = await beforeAndAfter(page, pageNamed('Home'), HERO_ENDS);
      expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
    });
  });
}

for (const at of OPEN) {
  test.describe(label(at), () => {
    atSize(at);

    test('Home’s first frame does not move when the films arrive', async ({ page }) => {
      const { before, after } = await beforeAndAfter(page, pageNamed('Home'), FIRST_FRAME);
      expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
    });
  });
}

test.describe(label(size('open portrait')), () => {
  atSize(size('open portrait'));

  test('the film page’s loading picture is as tall as its hero', async ({ page }) => {
    const { before, after } = await beforeAndAfter(page, pageNamed('film'), HERO_ENDS);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  });
});

// A viewer has "Sign out" where the owner has the Admin icon: the widest the header gets, in the narrowest Medium.
test.describe('a viewer at 441px', () => {
  test.use({ viewport: { width: 441, height: 800 }, hasTouch: true });

  for (const name of ['Home', 'film']) {
    test(`the header of ${name} fits`, async ({ page }) => {
      await page.addInitScript(() => {
        globalThis.cineFilmFixtureRole = 'VIEWER';
      });
      await open(page, pageNamed(name));
      const signOut = page.getByRole('button', { name: 'Sign out' });
      const box = await signOut.boundingBox();
      // Inside the 20px gutter, not merely inside the window.
      expect(box.x + box.width).toBeLessThanOrEqual(441 - 20);
      expect(await sidewaysScroll(page)).toBe(0);
      expect(await outsideSides(page)).toEqual([]);
    });
  }
});
