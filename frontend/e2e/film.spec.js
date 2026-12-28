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
// edition chooser, so its right column has a box whose top can be measured.
const FILM = {
  path: '/films/6',
  ready: (page) => page.getByRole('heading', { name: 'Cast', exact: true }),
};

const size = (name) => SIZES.find((entry) => entry.name === name);
const OPEN = size('open portrait');
// Medium's narrow end, where a column is 188px.
const NARROWEST = { name: 'narrowest two columns', width: 441, height: 800, touch: true };

const picture = (page) => page.getByTestId('hero-backdrop');
const edition = (page) => page.getByRole('group', { name: 'Edition' });
const play = (page) => page.getByRole('link', { name: 'Play The Final Cut' });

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
      expect((await play(page).boundingBox()).width).toBeCloseTo(column, 0);
      // The header is above the columns, not across them.
      const back = await page.getByRole('button', { name: /^Back to / }).boundingBox();
      expect(back.y + back.height).toBeLessThanOrEqual(left.y);
      // Three editions, a collection and long list values, in the narrow column.
      expect(await sidewaysScroll(page)).toBe(0);
      expect(await outsideSides(page)).toEqual([]);
    });

    test('has the loading picture where the film’s will be', async ({ page }) => {
      // Stopped before the fixtures answer.
      await page.clock.install();
      await page.goto(FILM.path);
      const loading = page.getByRole('status', { name: 'Loading' });
      await expect(loading).toBeVisible();
      const skeleton = await loading.getByTestId('skeleton').first().boundingBox();
      await page.clock.runFor(2000);
      await expect(FILM.ready(page)).toBeVisible();
      await settle(page);
      const film = await picture(page).boundingBox();
      for (const side of ['x', 'y', 'width', 'height']) {
        expect(skeleton[side], side).toBeCloseTo(film[side], 0);
      }
    });
  });
}

// A short Medium window keeps the words on the picture and one column (decision 5).
for (const window of SIZES.filter((entry) => entry !== OPEN)) {
  test.describe(label(window), () => {
    atSize(window);
    test('has one column: what is read starts under what plays', async ({ page }) => {
      await open(page, FILM);
      const button = await play(page).boundingBox();
      const chooser = await edition(page).boundingBox();
      expect(chooser.y).toBeGreaterThan(button.y + button.height);
      expect(chooser.x).toBeCloseTo(button.x, 0);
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
