import {
  SIZES,
  atSize,
  expect,
  fakeInsets,
  label,
  open,
  outsideSides,
  pageNamed,
  settle,
  sidewaysScroll,
  test,
} from './helpers.js';

// The closed screen (state/tiers.js; boards 01 and 02): a 16:8 strip with the words under it. A phone 375 wide or
// narrower keeps the ordinary layout at any height.
const size = (name) => SIZES.find((entry) => entry.name === name);
const CLOSED = [size('closed'), size('side by side')];
/** The narrowest window of the closed layout, and the widest short one without it (an iPhone SE's). */
const NARROWEST = { name: 'narrowest closed', width: 376, height: 580, touch: true };
const SE = { name: 'iPhone SE', width: 375, height: 553, touch: true };
/** A zoomed or very old phone. */
const TINY = { name: 'tiny', width: 320, height: 568, touch: true };

const ready = (page) => page.getByRole('heading', { name: 'Cast', exact: true });
/** Film 1 has something to resume; film 6 has three editions and nothing started. */
const RESUMING = { path: '/films/1', ready };
const EDITIONS = { path: '/films/6', ready };

const picture = (page) => page.getByTestId('hero-backdrop');
const title = (page) => page.getByRole('heading', { level: 1 });
const editions = (page) => page.getByRole('group', { name: 'Edition' }).getByRole('button');
const cast = (page) =>
  page
    .getByRole('list')
    .filter({ has: page.getByRole('link', { name: 'Harrison Ford' }) })
    .getByRole('listitem');
const bottomOf = (box) => box.y + box.height;
const pseudo = (locator, name) =>
  locator.evaluate((el, which) => getComputedStyle(el, which).content, name);

/** Two controls of one width, side by side, each `height` tall. */
async function expectPair(first, second, height) {
  const [a, b] = [await first.boundingBox(), await second.boundingBox()];
  expect(b.width).toBeCloseTo(a.width, 0);
  expect(b.y).toBeCloseTo(a.y, 0);
  expect(b.x).toBeCloseTo(a.x + a.width + 10, 0);
  for (const box of [a, b]) expect(box.height).toBeCloseTo(height, 0);
}

/** The picture is 16:8, inside the gutters, with its top where the 56px header ends. */
async function expectStrip(page, window) {
  expect((await page.getByRole('banner').boundingBox()).height).toBe(56);
  const box = await picture(page).boundingBox();
  expect(box.x).toBeCloseTo(16, 0);
  expect(box.y).toBeCloseTo(56, 0);
  expect(box.width).toBeCloseTo(window.width - 32, 0);
  expect(box.height).toBeCloseTo(box.width / 2, 0);
  return box;
}

for (const window of CLOSED) {
  test.describe(label(window), () => {
    atSize(window);

    test('Home has the strip, the words under it and the next row on the first screen', async ({
      page,
    }) => {
      await open(page, pageNamed('Home'));
      const strip = await expectStrip(page, window);
      expect((await title(page).boundingBox()).y).toBeGreaterThan(bottomOf(strip));
      await expect(title(page)).toHaveCSS('font-size', '30px');
      const resume = page.getByRole('link', { name: 'Resume', exact: true });
      await expectPair(resume, page.getByRole('link', { name: 'Details', exact: true }), 48);
      const tabs = await page.getByRole('navigation', { name: 'Tabs' }).boundingBox();
      const next = page.getByRole('heading', { name: 'Continue watching', exact: true });
      expect(bottomOf(await resume.boundingBox()), 'Resume').toBeLessThanOrEqual(tabs.y);
      expect(bottomOf(await next.boundingBox()), 'the next row').toBeLessThanOrEqual(tabs.y);
    });

    test('Home’s header is clear of the picture, the time is under its bar, the cards are 200px', async ({
      page,
    }) => {
      await open(page, pageNamed('Home'));
      // No shade behind the header, and none of the hero's darkening over the picture or behind the words.
      expect(await pseudo(page.getByRole('banner'), '::before')).toBe('none');
      await expect(page.getByTestId('hero-scrim')).toBeHidden();
      expect(await pseudo(page.getByTestId('hero-words'), '::before')).toBe('none');
      const bar = await page.getByTestId('hero-progress').boundingBox();
      const left = await page
        .getByText(/ left$/)
        .first()
        .boundingBox();
      expect(left.y).toBeGreaterThanOrEqual(bottomOf(bar));
      const card = page
        .getByRole('region', { name: 'Continue watching', exact: true })
        .getByRole('link', { name: / left/ })
        .first();
      expect((await card.boundingBox()).width).toBeCloseTo(200, 0);
    });

    test('the film page’s tint runs from the very top, under a header with no shade', async ({
      page,
    }) => {
      await open(page, RESUMING);
      // The page starts 100px above where the header ends, its padding putting the picture back there.
      expect((await page.getByTestId('film').boundingBox()).y).toBeCloseTo(-44, 0);
      expect(await pseudo(page.getByRole('banner'), '::before')).toBe('none');
      await expect(page.getByTestId('hero-scrim')).toBeHidden();
      expect(await pseudo(page.getByTestId('hero-words'), '::before')).toBe('none');
    });

    test('the film page shows two short words and keeps the full ones as the names', async ({
      page,
    }) => {
      await open(page, RESUMING);
      const strip = await expectStrip(page, window);
      expect((await title(page).boundingBox()).y).toBeGreaterThan(bottomOf(strip));
      await expect(title(page)).toHaveCSS('font-size', '28px');
      const resume = page.getByRole('link', { name: /^Resume from \d/ });
      const restart = page.getByRole('link', { name: 'Play from the start', exact: true });
      await expectPair(resume, restart, 48);
      for (const [link, words] of [
        [resume, 'Resume'],
        [restart, 'From the start'],
      ]) {
        await expect(link.getByText(words, { exact: true })).toBeVisible();
        // The full words take no room.
        const full = await link.getByText(/from/).last().boundingBox();
        expect(full.width).toBeLessThanOrEqual(1);
      }
      const bar = await page.getByTestId('film-progress').boundingBox();
      expect(bottomOf(bar)).toBeLessThanOrEqual((await resume.boundingBox()).y);
    });

    test('a film has two edition tiles side by side and its cast in two columns', async ({
      page,
    }) => {
      await open(page, EDITIONS);
      // One button, nothing being started: it takes both places.
      const play = page.getByRole('link', { name: 'Play The Final Cut' });
      expect((await play.boundingBox()).width).toBeCloseTo(window.width - 32, 0);
      await expect(play.getByText('Play', { exact: true })).toBeVisible();
      const tiles = [
        await editions(page).nth(0).boundingBox(),
        await editions(page).nth(1).boundingBox(),
        await editions(page).nth(2).boundingBox(),
      ];
      expect(tiles[1].y).toBeCloseTo(tiles[0].y, 0);
      expect(tiles[1].width).toBeCloseTo(tiles[0].width, 0);
      expect(tiles[2].x).toBeCloseTo(tiles[0].x, 0);
      expect(tiles[2].width).toBeCloseTo(tiles[0].width, 0);
      const people = [
        await cast(page).nth(0).boundingBox(),
        await cast(page).nth(1).boundingBox(),
        await cast(page).nth(2).boundingBox(),
      ];
      expect(people[1].y).toBeCloseTo(people[0].y, 0);
      expect(people[1].x).toBeGreaterThanOrEqual(people[0].x + people[0].width);
      expect(people[2].x).toBeCloseTo(people[0].x, 0);
      expect(people[2].y).toBeGreaterThan(people[0].y);
    });

    test('a film with editions keeps clear of a 60px right inset', async ({ page }) => {
      await open(page, EDITIONS);
      await fakeInsets(page, { right: 60 });
      expect(await outsideSides(page, { right: 60, words: { left: 0, right: 68 } })).toEqual([]);
      expect(await sidewaysScroll(page)).toBe(0);
    });

    /** What `measure` finds while the page is loading (the clock held, so the fixtures do not answer) and after. */
    async function beforeAndAfter(page, entry, loaded, measure) {
      await page.clock.install({ time: new Date('2026-11-15T12:00:00Z') });
      await page.clock.pauseAt(new Date('2026-11-15T12:00:01Z'));
      await page.goto(entry.path);
      const loading = page.getByRole('status', { name: 'Loading' });
      await expect(loading).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const before = await measure(loading.getByTestId('skeleton'));
      await page.clock.runFor(2000);
      await page.clock.resume();
      await expect(entry.ready(page)).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await settle(page);
      return { before, after: await loaded() };
    }

    test('Home’s loading strip and first frame are where the film’s will be', async ({ page }) => {
      const frame = page
        .getByRole('region', { name: 'Continue watching', exact: true })
        .getByRole('link', { name: / left/ })
        .first();
      const { before, after } = await beforeAndAfter(
        page,
        pageNamed('Home'),
        async () => [await picture(page).boundingBox(), await frame.boundingBox()],
        // The hero, the row's heading, then its first frame.
        async (blocks) => [await blocks.nth(0).boundingBox(), await blocks.nth(2).boundingBox()],
      );
      for (const side of ['x', 'y', 'width', 'height']) {
        expect(before[0][side], `strip ${side}`).toBeCloseTo(after[0][side], 0);
      }
      expect(before[1].y, 'first frame').toBeCloseTo(after[1].y, 0);
      expect(before[1].width).toBeCloseTo(after[1].width, 0);
    });

    test('the film page’s loading shapes are the film’s', async ({ page }) => {
      const resume = page.getByRole('link', { name: /^Resume from/ });
      const { before, after } = await beforeAndAfter(
        page,
        RESUMING,
        async () => [await picture(page).boundingBox(), await resume.boundingBox()],
        // The strip, the title, the progress line, then the two buttons.
        async (blocks) => [await blocks.nth(0).boundingBox(), await blocks.nth(3).boundingBox()],
      );
      for (const side of ['x', 'y', 'width', 'height']) {
        expect(before[0][side], `strip ${side}`).toBeCloseTo(after[0][side], 0);
      }
      expect(Math.abs(before[1].y - after[1].y), 'the buttons').toBeLessThanOrEqual(2);
      expect(before[1].height).toBeCloseTo(after[1].height, 0);
      expect(before[1].width).toBeCloseTo(window.width - 32, 0);
    });
  });
}

// All three cues, at the narrowest closed width too.
for (const window of [...CLOSED, NARROWEST]) {
  test.describe(label(window), () => {
    atSize(window);

    for (const top of [0, 24]) {
      test(`the player’s quality line stays in the bar with a ${top}px top inset`, async ({
        page,
      }) => {
        await open(page, pageNamed('player, bars'));
        await fakeInsets(page, { top });
        const line = page.getByRole('status').filter({ hasText: 'Quality' });
        // The fixtures play at home at full quality; the two cues are written in as the player would show them.
        await line.evaluate((status) => {
          const [quality] = status.querySelectorAll('[data-testid="meta-part"]');
          quality.parentNode.replaceChildren(
            ...['Quality Auto (480p)', 'Remote', 'Slow'].map((words) => {
              const part = quality.cloneNode();
              part.textContent = words;
              return part;
            }),
          );
        });
        await settle(page);
        const parts = [];
        for (const words of ['Quality Auto (480p)', 'Remote', 'Slow']) {
          parts.push(await line.getByText(words, { exact: true }).boundingBox());
        }
        // One line, inside the window.
        for (const part of parts) expect(part.y).toBeCloseTo(parts[0].y, 0);
        expect(bottomOf(parts[2])).toBeLessThanOrEqual(top + 56);
        expect(parts[2].x + parts[2].width).toBeLessThanOrEqual(window.width - 16);
        const name = await page.getByText('Heat', { exact: true }).boundingBox();
        expect(name.y).toBeGreaterThanOrEqual(top);

        // With Safari's strip as well there is no room for one line: two, still inside the bar.
        await fakeInsets(page, { top, right: 60 });
        const wrapped = await line.boundingBox();
        expect(bottomOf(wrapped)).toBeLessThanOrEqual(top + 56);
        const title = await page.getByText('Heat', { exact: true }).boundingBox();
        expect(title.y).toBeGreaterThanOrEqual(top);
      });
    }
  });
}

// The fixtures have no such names, so they are written into the page.
const LONG_TITLE = 'The Lord of the Rings: The Return of the King, Zwischenkriegsfassung';
const LONG_EDITION = 'Außergewöhnlichkeitsfassung, restauriert und neu abgemischt';

for (const window of [size('closed'), NARROWEST, TINY]) {
  test.describe(label(window), () => {
    atSize(window);
    const header = window === TINY ? 64 : 56;

    for (const [name, entry] of [
      ['Home', pageNamed('Home')],
      ['the film page', EDITIONS],
    ]) {
      test(`long names on ${name} stay inside the window`, async ({ page }) => {
        await open(page, entry);
        expect((await page.getByRole('banner').boundingBox()).height).toBe(header);
        await title(page).evaluate((heading, text) => {
          heading.textContent = text;
        }, LONG_TITLE);
        if (entry === EDITIONS) {
          await editions(page)
            .nth(1)
            .getByText('Director', { exact: false })
            .evaluate((words, text) => {
              words.textContent = text;
            }, LONG_EDITION);
        }
        await settle(page);
        expect(await outsideSides(page)).toEqual([]);
        expect(await sidewaysScroll(page)).toBe(0);
        const words = await title(page).evaluate((heading) => ({
          shown: heading.clientWidth,
          needed: heading.scrollWidth,
        }));
        expect(words.needed).toBeLessThanOrEqual(words.shown);
      });
    }
  });
}

// Safari's bars hiding take an iPhone SE's window across 620px. Its layout is the same on both sides, and its hero is a
// share of the window's height as before, so what is under it moves only as the hero does.
for (const height of [553, 628]) {
  test.describe(`${SE.name} 375 x ${height}`, () => {
    atSize({ ...SE, height });

    for (const [name, entry, hero, below, gap] of [
      ['Home', pageNamed('Home'), Math.min(540, height * 0.8), 'Continue watching', 36],
      ['the film page', RESUMING, Math.min(520, height * 0.7), 'Story', 536.8],
    ]) {
      test(`${name} has the ordinary phone layout`, async ({ page }) => {
        await open(page, entry);
        expect((await page.getByRole('banner').boundingBox()).height).toBe(64);
        const backdrop = await picture(page).boundingBox();
        expect(backdrop.width).toBe(375);
        expect(backdrop.height).toBeCloseTo(hero, 0);
        // The words are on the picture.
        const words = await title(page).boundingBox();
        expect(bottomOf(words)).toBeLessThan(bottomOf(backdrop));
        const under = await page.getByRole('heading', { name: below, exact: true }).boundingBox();
        expect(under.y - bottomOf(backdrop)).toBeCloseTo(gap, 0);
      });
    }
  });
}

// The camera takes the top and Safari's strip the right: the narrower card wraps and grows up towards the bar. The bar
// is the inset and 56px on the closed screen, 64px on any other phone.
for (const [window, bar] of [
  [size('closed'), 56],
  [{ ...NARROWEST, height: 553 }, 56],
  [SE, 64],
  [TINY, 64],
]) {
  test.describe(`${label(window)} with a top and a right inset`, () => {
    atSize(window);

    test('the player’s card stays under the top bar, its buttons whole', async ({ page }) => {
      await open(page, pageNamed('player'));
      await fakeInsets(page, { top: 24, right: 60 });
      const back = await page.getByRole('button', { name: /^Back to / }).boundingBox();
      const card = page.getByRole('group', { name: 'Where are you watching?' });
      const box = await card.boundingBox();
      expect(box.y).toBeGreaterThanOrEqual(24 + bar);
      expect(box.y).toBeGreaterThanOrEqual(bottomOf(back));
      for (const button of await card.getByRole('button').all()) {
        await button.scrollIntoViewIfNeeded();
        expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
      }
    });
  });
}
