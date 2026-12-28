import {
  atSize,
  expect,
  fakeInsets,
  fold,
  label,
  open,
  outsideSides,
  pageNamed,
  SIZES,
  settle,
  test,
} from './helpers.js';

// The open Duo held upright and folded like a book (iphone-duo-plan.md, S2): the two halves are the two segments, and
// nothing to read or press is within 16px of the fold. The dialogs, toasts and the header's search field are S2b's.
const OPEN = SIZES.find((entry) => entry.name === 'open portrait');
const { width: WIDTH } = OPEN;
const GUTTER = 20;
const CLEAR = 16;

const admin = (path, name) => ({
  name: path,
  path,
  ready: (page) => page.getByRole('heading', { name, level: 1 }),
});
const still = (name) => ({ name, ready: (page) => page.getByRole('heading', { name }) });

const COLLECTIONS = {
  name: 'Collections',
  path: '/library/collections',
  ready: (page) => page.getByRole('link', { name: /^Harry Potter/ }),
};
const PAGES = [
  pageNamed('Home'),
  pageNamed('Library'),
  COLLECTIONS,
  pageNamed('film'),
  { ...pageNamed('film'), name: 'film with editions', path: '/films/6' },
  pageNamed('person'),
  { ...still('Alien'), path: '/collections/1' },
  pageNamed('Admin'),
  admin('/admin/subtitles', 'Subtitles'),
  admin('/admin/library', 'Library'),
  admin('/admin/playback', 'Playback'),
  admin('/admin/library/credits', 'End credits'),
  admin('/admin/settings', 'Settings'),
  { ...still('Nothing on the shelf'), name: 'no results', path: '/library?q=zzzz' },
  { ...still('Nothing here'), path: '/nothing' },
];

/** Where the halves' contents end and start: the fold `gap` wide from the middle, and 16px more on each side. */
const halves = (gap, width = WIDTH) => {
  const left = Math.floor((width - gap) / 2);
  return { end: left - CLEAR, start: left + gap + CLEAR };
};

/** The text, controls, posters and skeleton blocks that reach into the strip from `end` to `start`. */
const crossing = (page, { end, start }) =>
  page.evaluate(
    ({ end, start }) => {
      const shown = (element) =>
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      const inside = (rect) =>
        rect.width > 1 && rect.height > 1 && rect.left < start - 0.5 && rect.right > end + 0.5;
      const found = [];
      for (const element of document.querySelectorAll(
        'button, a[href], input, select, summary, [role="tab"], img, [data-testid="skeleton"]',
      )) {
        const rect = element.getBoundingClientRect();
        // Artwork behind the words and the header's full-width scrim are meant to run across.
        if (!shown(element) || !inside(rect) || rect.width >= window.innerWidth - 1) continue;
        found.push(element.getAttribute('aria-label') || element.textContent.trim().slice(0, 30));
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!node.textContent.trim() || !shown(parent) || parent.closest('.sr-only, option'))
          continue;
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some(inside)) found.push(node.textContent.trim());
      }
      return found;
    },
    { end, start },
  );

const box = async (locator) => {
  const { x, y, width, height } = await locator.boundingBox();
  return { left: x, right: x + width, top: y, bottom: y + height, width, height };
};

const picture = (page) => page.getByTestId('hero-backdrop');
const edition = (page) => page.getByRole('group', { name: 'Edition' });
const posters = (page, row) =>
  page.getByRole('region', { name: row }).getByRole('link', { name: /, \d{4}/ });

/** Four tiles of a row are two and two: each pair fills its half, clear of the fold. */
async function expectTwoAndTwo(tiles, gap, { left = GUTTER, right = GUTTER } = {}) {
  const [a, b, c, d] = await Promise.all([0, 1, 2, 3].map((at) => box(tiles.nth(at))));
  const { end, start } = halves(gap);
  expect(a.left).toBeCloseTo(left, 0);
  expect(b.right).toBeCloseTo(end, 0);
  expect(c.left).toBeCloseTo(start, 0);
  expect(d.right).toBeCloseTo(WIDTH - right, 0);
  expect(a.width).toBeCloseTo(b.width, 0);
  expect(c.width).toBeCloseTo(d.width, 0);
  for (const tile of [b, c, d]) expect(tile.top).toBeCloseTo(a.top, 0);
}

atSize(OPEN);

for (const gap of [0, 24]) {
  test.describe(`${label(OPEN)}, a fold ${gap}px wide`, () => {
    for (const entry of PAGES) {
      test(`${entry.name}: nothing is near the fold or past the window`, async ({ page }) => {
        await open(page, entry);
        await fold(page, 'book', gap);
        expect(await crossing(page, halves(gap))).toEqual([]);
        expect(await outsideSides(page)).toEqual([]);
      });
    }

    test('Home: the words are in the left half and the rows are two and two', async ({ page }) => {
      await open(page, pageNamed('Home'));
      const recent = page.getByRole('region', { name: 'Recently added' });
      const offset = async () =>
        (await box(recent.getByRole('link', { name: 'See all: Recently added' }))).top -
        (await box(recent.getByRole('heading'))).top;
      const flatOffset = await offset();
      await fold(page, 'book', gap);
      const { end, start } = halves(gap);
      const hero = page.getByRole('region', { name: /^Resume / });
      expect((await box(hero.getByText(/ left$/))).right).toBeLessThanOrEqual(end);
      const cards = page
        .getByRole('region', { name: 'Continue watching' })
        .getByRole('link', { name: / left$/ });
      const [first, second] = [await box(cards.nth(0)), await box(cards.nth(1))];
      expect([first.left, first.right, second.left, second.right]).toEqual(
        [GUTTER, end, start, WIDTH - GUTTER].map((at) => expect.closeTo(at, 0)),
      );
      expect(second.top).toBeCloseTo(first.top, 0);
      await expectTwoAndTwo(posters(page, 'Recently added'), gap);
      // The fifth poster starts the next line, under the first.
      const [top, next] = [
        await box(posters(page, 'Recently added').nth(0)),
        await box(posters(page, 'Recently added').nth(4)),
      ];
      expect(next.left).toBeCloseTo(top.left, 0);
      expect(next.top).toBeGreaterThan(top.bottom);
      // "See all" stays at the far end, as level with the heading as it is flat.
      const row = page.getByRole('region', { name: 'Recently added' });
      const title = await box(row.getByRole('heading'));
      const all = await box(row.getByRole('link', { name: 'See all: Recently added' }));
      expect(all.right).toBeCloseTo(WIDTH - GUTTER + 8, 0);
      expect(all.top - title.top).toBeCloseTo(flatOffset, 0);
    });

    test('the Library’s tabs stay as far down its heading as they are flat', async ({ page }) => {
      await open(page, pageNamed('Library'));
      const offset = async () =>
        (await box(page.getByRole('tablist', { name: 'Library' }))).top -
        (await box(page.getByRole('heading', { level: 1 }))).top;
      const flat = await offset();
      await fold(page, 'book', gap);
      expect(await offset()).toBeCloseTo(flat, 0);
    });

    test('Library: four posters are two and two, and each half has its filters', async ({
      page,
    }) => {
      await open(page, pageNamed('Library'));
      await fold(page, 'book', gap);
      const { end, start } = halves(gap);
      await expectTwoAndTwo(page.getByRole('link', { name: /, \d{4}/ }), gap);
      expect((await box(page.getByRole('status').filter({ hasText: 'films' }))).right).toBeLessThan(
        end,
      );
      const tabs = await box(page.getByRole('tablist', { name: 'Library' }));
      expect(tabs.left).toBeGreaterThanOrEqual(start);
      expect(tabs.right).toBeCloseTo(WIDTH - GUTTER, 0);
      expect((await box(page.getByRole('searchbox'))).right).toBeLessThanOrEqual(end);
      expect((await box(page.getByRole('switch', { name: 'Group collections' }))).left).toBeCloseTo(
        start,
        -1,
      );
      expect(
        (await box(page.getByRole('button', { name: 'Unwatched' }))).right,
      ).toBeLessThanOrEqual(end);
    });

    test('Collections: a tile in each half', async ({ page }) => {
      await open(page, COLLECTIONS);
      await fold(page, 'book', gap);
      const { end, start } = halves(gap);
      const a = await box(page.getByRole('link', { name: /^Alien,/ }));
      const b = await box(page.getByRole('link', { name: /^Harry Potter/ }));
      expect([a.left, a.right, b.left, b.right]).toEqual(
        [GUTTER, end, start, WIDTH - GUTTER].map((at) => expect.closeTo(at, 0)),
      );
      const sort = await box(page.getByRole('button', { name: 'Name', exact: true }));
      expect(sort.left).toBeCloseTo(start, 0);
      // The two halves' labels start level.
      const search = await box(page.getByRole('tabpanel').getByText('Search', { exact: true }));
      expect((await box(page.getByText('Sort', { exact: true }))).top).toBeCloseTo(search.top, 0);
    });

    test('the film page: only the gap moves, and the right column tops out with the picture', async ({
      page,
    }) => {
      await open(page, { ...pageNamed('film'), path: '/films/6' });
      const flat = await box(picture(page));
      await fold(page, 'book', gap);
      const { end, start } = halves(gap);
      const left = await box(picture(page));
      const right = await box(edition(page));
      expect([left.left, left.right, right.left, right.right]).toEqual(
        [GUTTER, end, start, WIDTH - GUTTER].map((at) => expect.closeTo(at, 0)),
      );
      expect(left.top).toBeCloseTo(flat.top, 0);
      expect(right.top).toBeCloseTo(left.top, 0);
      for (const name of ['Play The Final Cut', 'Mark as watched']) {
        const control = await box(
          page.getByRole(name.startsWith('Play') ? 'link' : 'button', { name }),
        );
        expect(control.right).toBeLessThanOrEqual(end);
      }
    });

    test('Admin: the sections are a rail in the left half, the section in the right', async ({
      page,
    }) => {
      await open(page, pageNamed('Admin'));
      await fold(page, 'book', gap);
      const { end, start } = halves(gap);
      const links = page.getByRole('navigation', { name: 'Admin sections' }).getByRole('link');
      const boxes = await Promise.all((await links.all()).map(box));
      for (const [at, link] of boxes.entries()) {
        expect(link.left).toBeCloseTo(GUTTER, 0);
        expect(link.right).toBeCloseTo(end, 0);
        expect(link.height).toBeGreaterThanOrEqual(44);
        if (at > 0) expect(link.top).toBeGreaterThanOrEqual(boxes[at - 1].bottom);
      }
      // The status cards are one over another: the half is too narrow for them side by side.
      const cards = ['Library', 'Playback', 'See stream'].map((name) =>
        page.getByRole('list', { name: 'Status' }).getByRole('link', { name, exact: true }),
      );
      const tops = await Promise.all(cards.map(async (card) => (await box(card)).top));
      expect(tops[1]).toBeGreaterThan(tops[0] + 44);
      expect(tops[2]).toBeGreaterThan(tops[1] + 44);
      const title = await box(page.getByRole('heading', { level: 1, name: /^To do/ }));
      expect(title.left).toBeCloseTo(start, 0);
      // The rail and the section start level.
      expect(title.top).toBeLessThan(boxes[0].top);
      // The rail stays while the section scrolls.
      await page.evaluate(() => window.scrollTo(0, 600));
      await settle(page);
      expect((await box(links.first())).top).toBeGreaterThan(0);
    });

    test('a person: photo and name in the left half', async ({ page }) => {
      await open(page, pageNamed('person'));
      await fold(page, 'book', gap);
      const { end } = halves(gap);
      const name = await box(page.getByRole('heading', { level: 1 }));
      expect(name.right).toBeLessThanOrEqual(end);
      // The photo is the phone's size, so that the name has room in the half.
      const photo = page.getByText('RD', { exact: true });
      expect(await box(photo)).toMatchObject({ width: 96, height: 96 });
      await expect(photo).toHaveCSS('font-size', '32px');
    });

    test('the header: wordmark and nav before the fold, buttons after it', async ({ page }) => {
      await open(page, pageNamed('Home'));
      await fold(page, 'book', gap);
      const { end, start } = halves(gap);
      const nav = await box(page.getByRole('navigation', { name: 'Primary' }));
      expect(nav.right).toBeLessThanOrEqual(end);
      expect((await box(page.getByRole('link', { name: 'Admin' }))).left).toBeGreaterThanOrEqual(
        start,
      );
      for (const name of ['Home', 'Library']) {
        const link = await box(
          page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name }),
        );
        expect(link.width).toBeGreaterThanOrEqual(44);
      }
    });

    test('a long row title stays left of the fold', async ({ page }) => {
      await open(page, pageNamed('Home'));
      await fold(page, 'book', gap);
      const title = page.getByRole('heading', { name: 'Recently added' });
      await title.evaluate((node) => (node.textContent = 'Recently added '.repeat(4)));
      await settle(page);
      expect(await crossing(page, halves(gap))).toEqual([]);
    });

    // A viewer's failed sign-out, which the fixtures cannot make happen: the line is put where the header has it.
    for (const at of ['/', '/library']) {
      test(`a header problem on ${at} is right of the fold`, async ({ page }) => {
        await open(page, pageNamed(at === '/' ? 'Home' : 'Library'));
        await fold(page, 'book', gap);
        await page.getByRole('banner').evaluate((header) => {
          const line = document.createElement('p');
          line.className = 'header__problem';
          line.textContent = 'Could not sign out. Check the connection and try again. '.repeat(2);
          header.append(line);
        });
        await settle(page);
        const line = await box(page.getByText(/^Could not sign out/));
        expect(line.left).toBeGreaterThanOrEqual(halves(gap).start);
        expect(line.right).toBeCloseTo(at === '/' ? WIDTH - GUTTER : WIDTH, 0);
        expect(await crossing(page, halves(gap))).toEqual([]);
      });
    }

    test('a long name on the back button is cut short so the nav stays left of the fold', async ({
      page,
    }) => {
      await open(page, pageNamed('film'));
      await page.getByRole('link', { name: 'Robert De Niro' }).first().click();
      await expect(page.getByRole('heading', { name: 'In your library' })).toBeVisible();
      await fold(page, 'book', gap);
      const back = page.getByRole('banner').getByRole('button', { name: /^Back/ });
      // As wide a name as is ever written there (state/backTarget.js), which no film in the fixtures has.
      await back.getByText(/./).evaluate((node) => (node.textContent = 'W'.repeat(18)));
      await settle(page);
      const nav = await box(page.getByRole('navigation', { name: 'Primary' }));
      expect((await box(back)).right).toBeLessThan(nav.left);
      expect(nav.right).toBeLessThanOrEqual(halves(gap).end);
    });
  });
}

test.describe(`${label(OPEN)}, side insets and a fold off the middle`, () => {
  test('the halves keep their own margins', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await fold(page, 'book', 24);
    await fakeInsets(page, { left: 24, right: 60 });
    await expectTwoAndTwo(posters(page, 'Recently added'), 24, { left: 32, right: 68 });
    expect(await crossing(page, halves(24))).toEqual([]);
    expect(await outsideSides(page, { left: 24, right: 60 })).toEqual([]);
  });

  test('the columns follow the fold, not the middle of the window', async ({ page }) => {
    await open(page, { ...pageNamed('film'), path: '/films/6' });
    await fold(page, 'book', 0);
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--cf-fold-left', '290px');
      document.documentElement.style.setProperty('--cf-fold-right', '310px');
    });
    await settle(page);
    const left = await box(picture(page));
    const right = await box(edition(page));
    expect([left.right, right.left, right.right]).toEqual(
      [274, 326, WIDTH - GUTTER].map((at) => expect.closeTo(at, 0)),
    );
  });
});

/**
 * A folded page held while loading: the clock stands still, so the fixtures do not answer, then is let go. Folding
 * waits for painted frames, so it is done first, on another page of the app; it stays over the navigation.
 */
async function loadingThenLoaded(page, path, gap, ready, measure) {
  await page.goto('/nothing');
  await fold(page, 'book', gap);
  await page.clock.install({ time: new Date('2026-11-15T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-11-15T12:00:01Z'));
  await page.goto(path);
  const loading = page.getByRole('status', { name: 'Loading' });
  await expect(loading).toBeVisible();
  const before = await measure.loading(loading.getByTestId('skeleton'));
  await page.clock.runFor(2000);
  await page.clock.resume();
  await expect(ready(page)).toBeVisible();
  await settle(page);
  return { before, after: await measure.loaded() };
}

// The widest a Medium window is: there a row's title and sub-line would fit on one line of the half, and the loading
// heading is the two-line one.
test.describe('a book fold 760px wide', () => {
  test.use({ viewport: { width: 760, height: 900 } });

  test('a row’s sub-line goes under its title', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await fold(page, 'book', 0);
    const row = page.getByRole('region', { name: 'Recently added' });
    const title = await box(row.getByRole('heading'));
    expect((await box(row.getByText('Last 30 days'))).top).toBeGreaterThanOrEqual(title.bottom);
  });
});

test.describe(`${label(OPEN)}, loading`, () => {
  test('the film’s skeleton has the film’s columns', async ({ page }) => {
    const { before, after } = await loadingThenLoaded(
      page,
      '/films/6',
      24,
      (p) => p.getByRole('heading', { name: 'Cast' }),
      {
        loading: async (blocks) => [await box(blocks.first()), await box(blocks.nth(-2))],
        loaded: async () => [await box(picture(page)), await box(edition(page))],
      },
    );
    for (const side of ['left', 'top', 'width', 'height']) {
      expect(before[0][side], side).toBeCloseTo(after[0][side], 0);
    }
    expect(before[1].left).toBeCloseTo(after[1].left, 0);
    expect(before[1].top).toBeCloseTo(after[1].top, 0);
  });

  test('Home’s skeleton has its frames and posters where they arrive', async ({ page }) => {
    const { before, after } = await loadingThenLoaded(
      page,
      '/',
      24,
      (p) => p.getByRole('heading', { name: 'Recently added' }),
      {
        // The hero's block, then Continue watching's heading and frames: the first two, then the first poster.
        loading: async (blocks) => [
          await box(blocks.nth(2)),
          await box(blocks.nth(3)),
          await box(blocks.nth(7)),
        ],
        loaded: async () => {
          const frames = page.getByRole('region', { name: 'Continue watching' }).getByTestId('art');
          const poster = page.getByRole('region', { name: /^This week/ }).getByTestId('art');
          return [await box(frames.nth(0)), await box(frames.nth(1)), await box(poster.first())];
        },
      },
    );
    for (const at of [0, 1, 2]) {
      for (const side of ['left', 'top', 'width']) {
        // Within a pixel: a line of words has a fraction of one that a block has not (as in open.spec.js).
        expect(Math.abs(before[at][side] - after[at][side]), `${at} ${side}`).toBeLessThanOrEqual(
          1,
        );
      }
    }
  });

  test('the Library’s skeleton tiles are where its posters arrive', async ({ page }) => {
    const four = [0, 1, 2, 3];
    const { before, after } = await loadingThenLoaded(
      page,
      '/library',
      24,
      (p) => p.getByRole('button', { name: 'More options for Heat' }),
      {
        loading: (blocks) => Promise.all(four.map((at) => box(blocks.nth(at)))),
        loaded: () =>
          Promise.all(four.map((at) => box(page.getByRole('link', { name: /, \d{4}/ }).nth(at)))),
      },
    );
    for (const at of four) {
      expect(before[at].left).toBeCloseTo(after[at].left, 0);
      expect(before[at].width).toBeCloseTo(after[at].width, 0);
    }
  });
});

test.describe(`${label(OPEN)}, folding and opening`, () => {
  test('keeps the typed words, the focus, the place on the page and the elements', async ({
    page,
  }) => {
    await open(page, pageNamed('Library'));
    const search = page.getByRole('searchbox');
    await search.fill('a');
    await expect(search).toBeFocused();
    await page.evaluate(() => window.scrollTo(0, 120));
    await settle(page);
    const typed = await search.elementHandle();
    const heat = await page.getByRole('link', { name: /^Heat,/ }).elementHandle();
    const inPage = async () => {
      const { left, top, width } = await box(page.getByRole('link', { name: /^Heat,/ }));
      return [left, top + (await page.evaluate(() => window.scrollY)), width];
    };
    const flat = await inPage();
    for (const posture of ['book', null]) {
      await fold(page, posture, 24);
      await expect(search).toBeFocused();
      await expect(search).toHaveValue('a');
      // Not back at the top: the browser keeps what was in view where it was, as the lines above it change.
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      await expect(search).toBeInViewport();
      expect(await typed.evaluate((node) => node.isConnected)).toBe(true);
      expect(await heat.evaluate((node) => node.isConnected)).toBe(true);
    }
    expect(await inPage()).toEqual(flat);
  });
});
