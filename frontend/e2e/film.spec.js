import {
  atSize,
  expect,
  label,
  open,
  outsideSides,
  resize,
  settle,
  sidewaysScroll,
  SIZES,
  test,
} from './helpers.js';

// The film page is two equal columns at Medium, and as it was everywhere else (iphone-duo-plan.md, L4). Film 6 has an
// edition chooser, so its right column starts with that; film 1 has one edition, so its starts with the settings.
const ready = (page) => page.getByRole('heading', { name: 'Cast', exact: true });
const FILM = { path: '/films/6', ready };
const ONE_EDITION = { path: '/films/1', ready };

const size = (name) => SIZES.find((entry) => entry.name === name);
const OPEN = size('open portrait');
// Medium's narrow end, where a column is 188px.
const NARROWEST = { name: 'narrowest two columns', width: 441, height: 800, touch: true };

const picture = (page) => page.getByTestId('hero-backdrop');
const edition = (page) => page.getByRole('group', { name: 'Edition' });
const play = (page) => page.getByRole('link', { name: 'Play The Final Cut' });
const aside = (page) => page.getByRole('complementary');
/** The last thing before the aside in the page. */
const lastRead = (page) => page.getByRole('button', { name: 'Edit editions…' });

for (const window of [OPEN, NARROWEST]) {
  test.describe(label(window), () => {
    atSize(window);
    test('has two equal columns, 24px apart, with level tops', async ({ page }) => {
      await open(page, FILM);
      const left = await picture(page).boundingBox();
      const right = await edition(page).boundingBox();
      const column = (window.width - 2 * 20 - 24) / 2;
      expect(left.width).toBeCloseTo(column, 0);
      expect(right.width).toBeCloseTo(column, 0);
      expect(right.x - (left.x + left.width)).toBeCloseTo(24, 0);
      expect(right.y).toBeCloseTo(left.y, 0);
      // The words are under the picture, and the button fills the column.
      const title = await page.getByRole('heading', { level: 1 }).boundingBox();
      expect(title.y).toBeGreaterThanOrEqual(left.y + left.height);
      const button = await play(page).boundingBox();
      expect(button.width).toBeCloseTo(column, 0);
      // A right column taller than the left one must not push the buttons away from the words. The genre is the last
      // of them, on the second line where the column is narrow.
      const words = await page.getByText('Sci-fi', { exact: true }).first().boundingBox();
      expect(button.y - (words.y + words.height)).toBeLessThanOrEqual(32);
      // The details come after the rest, in the right column.
      const details = await aside(page).boundingBox();
      const before = await lastRead(page).boundingBox();
      expect(details.x).toBeCloseTo(right.x, 0);
      expect(details.y).toBeGreaterThanOrEqual(before.y + before.height);
      // The header is above the columns, not across them.
      const back = await page.getByRole('button', { name: /^Back to / }).boundingBox();
      expect(back.y + back.height).toBeLessThanOrEqual(left.y);
      // Three editions, a collection and long list values, in the narrow column.
      expect(await sidewaysScroll(page)).toBe(0);
      expect(await outsideSides(page)).toEqual([]);
    });

    test('starts the right column level with the picture for a film with one edition', async ({
      page,
    }) => {
      await open(page, ONE_EDITION);
      const left = await picture(page).boundingBox();
      const label = await page.getByText('Quality', { exact: true }).boundingBox();
      expect(label.x).toBeGreaterThan(left.x + left.width);
      expect(label.y).toBeCloseTo(left.y, 0);
    });

    test('has the loading picture where the film’s will be', async ({ page }) => {
      // Time stands still, so the fixtures do not answer while the skeleton is measured.
      await page.clock.install({ time: new Date('2026-11-15T12:00:00Z') });
      await page.clock.pauseAt(new Date('2026-11-15T12:00:01Z'));
      await page.goto(FILM.path);
      const loading = page.getByRole('status', { name: 'Loading' });
      await expect(loading).toBeVisible();
      const blocks = loading.getByTestId('skeleton');
      const skeleton = await blocks.first().boundingBox();
      // The last two blocks stand for what is read.
      const read = [await blocks.nth(-2).boundingBox(), await blocks.nth(-1).boundingBox()];
      await page.clock.runFor(2000);
      await page.clock.resume();
      await expect(FILM.ready(page)).toBeVisible();
      await settle(page);
      const film = await picture(page).boundingBox();
      for (const side of ['x', 'y', 'width', 'height']) {
        expect(skeleton[side], side).toBeCloseTo(film[side], 0);
      }
      const right = await edition(page).boundingBox();
      for (const block of read) expect(block.x).toBeCloseTo(right.x, 0);
      expect(read[0].y).toBeCloseTo(right.y, 0);
    });
  });
}

test.describe(label(NARROWEST), () => {
  atSize(NARROWEST);

  test('puts an edition’s tag and state, and each detail, under what they belong to', async ({
    page,
  }) => {
    await open(page, FILM);
    const chosen = edition(page).getByRole('button', { name: /^The Final Cut/ });
    const name = await chosen.getByText('The Final Cut').boundingBox();
    for (const words of ['Default', 'Not started']) {
      const box = await chosen.getByText(words).boundingBox();
      expect(box.x, words).toBeCloseTo(name.x, 0);
      expect(box.y, words).toBeGreaterThanOrEqual(name.y + name.height);
    }
    const term = await aside(page).getByText('Director', { exact: true }).boundingBox();
    const value = await aside(page).getByRole('link', { name: 'Ridley Scott' }).boundingBox();
    expect(value.x).toBeCloseTo(term.x, 0);
    expect(value.y).toBeGreaterThanOrEqual(term.y + term.height);
  });

  test('keeps a button with a long edition name in its column', async ({ page }) => {
    await open(page, FILM);
    // The fixtures have no such name; the label is the link's one text.
    await play(page).evaluate((link) => {
      link.lastChild.textContent = 'Play Zwischenkriegsfassung';
    });
    await settle(page);
    const left = await picture(page).boundingBox();
    const button = await page.getByRole('link', { name: /Zwischenkriegs/ }).boundingBox();
    expect(button.x + button.width).toBeLessThanOrEqual(left.x + left.width + 0.5);
  });

  test('keeps a button’s icon whole when its label wraps', async ({ page }) => {
    await open(page, FILM);
    await edition(page)
      .getByRole('button', { name: /^Director's Cut/ })
      .click();
    const resume = page.getByRole('link', { name: "Resume Director's Cut from 20:00" });
    await expect(resume).toBeVisible();
    await settle(page);
    // Taller than a one-line button: the label has wrapped, which is when the icon would give way.
    expect((await resume.boundingBox()).height).toBeGreaterThan(52);
    expect((await resume.locator('svg').boundingBox()).width).toBeCloseTo(16, 0);
  });
});

// A short Medium window keeps the words on the picture and one column (decision 5).
for (const window of SIZES.filter((entry) => entry !== OPEN)) {
  test.describe(label(window), () => {
    atSize(window);
    const beside = window.name === 'desktop';
    test(`has what is read under what plays, the details ${beside ? 'beside' : 'after'} them`, async ({
      page,
    }) => {
      await open(page, FILM);
      const button = await play(page).boundingBox();
      const chooser = await edition(page).boundingBox();
      expect(chooser.y).toBeGreaterThan(button.y + button.height);
      expect(chooser.x).toBeCloseTo(button.x, 0);
      const details = await aside(page).boundingBox();
      if (beside) {
        // The play button is the top of its block: this film has no progress line.
        expect(details.y).toBeCloseTo(button.y, 0);
        expect(details.x).toBeGreaterThan(chooser.x + chooser.width);
      } else {
        const before = await lastRead(page).boundingBox();
        expect(details.x).toBeCloseTo(chooser.x, 0);
        expect(details.y).toBeGreaterThanOrEqual(before.y + before.height);
      }
    });
  });
}

test.describe('a tall aside on a desktop', () => {
  atSize(size('desktop'));
  test('does not stretch the play block', async ({ page }) => {
    await open(page, FILM);
    const gap = async () => {
      const button = await play(page).boundingBox();
      return (await edition(page).boundingBox()).y - (button.y + button.height);
    };
    const before = await gap();
    await page.getByRole('complementary').evaluate((aside) => {
      aside.style.minHeight = '3000px';
    });
    await settle(page);
    expect(await gap()).toBeCloseTo(before, 0);
  });
});

test.describe('across the tiers', () => {
  atSize(OPEN);

  /** What Tab reaches from the Play button on, by name. */
  async function tabOrder(page) {
    await play(page).focus();
    const names = [];
    for (let at = 0; at < 12; at += 1) {
      names.push(
        await page.evaluate(() => {
          const element = document.activeElement;
          return (
            element.getAttribute('aria-label') ||
            element.labels?.[0]?.textContent ||
            element.textContent
          ).trim();
        }),
      );
      await page.keyboard.press('Tab');
    }
    return names;
  }

  test('Tab goes the same way in two columns as in one', async ({ page }) => {
    await open(page, FILM);
    const two = await tabOrder(page);
    await resize(page, size('desktop'));
    expect(await tabOrder(page)).toEqual(two);
  });

  test('a list keeps the focus and what was chosen across a turn and a fold', async ({ page }) => {
    await open(page, FILM);
    const audio = page.getByLabel('Audio', { exact: true });
    const second = await audio.getByRole('option').nth(1).getAttribute('value');
    await audio.selectOption(second);
    await audio.focus();
    for (const step of [size('open landscape'), size('closed'), OPEN]) {
      await resize(page, step);
      await expect(audio, `at ${step.width}`).toBeFocused();
      await expect(audio, `at ${step.width}`).toHaveValue(second);
    }
  });
});
