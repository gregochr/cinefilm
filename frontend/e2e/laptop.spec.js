import { atSize, expect, fold, open, pageNamed, SIZES, test } from './helpers.js';

// The player folded like a laptop: the film above the fold, everything else below it, and a fold that never touches
// what is playing.
atSize(SIZES.find((entry) => entry.name === 'open landscape'));

const GAPS = [0, 24];
const box = async (locator) => {
  const { x, y, width, height } = await locator.boundingBox();
  return { top: y, bottom: y + height, left: x, right: x + width };
};

/** Where the top half ends and the lower one starts, for a fold `gap` wide across the middle. */
const halves = (page, gap) => {
  const top = Math.floor((page.viewportSize().height - gap) / 2);
  return { top, bottom: top + gap };
};

/** What can be seen or pressed in the top half, the film and its tap surface apart. */
const overTheFilm = (page, edge) =>
  page.evaluate((edge) => {
    const film = '.player__video, .player__surface, .player__still';
    return [...document.body.querySelectorAll('*')]
      .filter((element) => !element.matches(film) && !element.querySelector(film))
      .filter((element) =>
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      )
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 1 && rect.height > 1 && rect.top < edge - 0.5;
      })
      .map((element) => `${element.tagName.toLowerCase()}.${element.getAttribute('class')}`);
  }, edge);

/** Whether `locator` is what is painted at its own middle, a message that lets taps through included. */
const onTop = (locator) =>
  locator.evaluate((element) => {
    element.style.pointerEvents = 'auto';
    const { x, y, width, height } = element.getBoundingClientRect();
    const found = element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    element.style.pointerEvents = '';
    return found;
  });

async function expectBelow(page, locator, gap) {
  const { bottom } = halves(page, gap);
  const { height } = page.viewportSize();
  await expect(locator).toBeVisible();
  const rect = await box(locator);
  expect(rect.top).toBeGreaterThanOrEqual(bottom - 0.5);
  expect(rect.bottom).toBeLessThanOrEqual(height + 0.5);
  expect(await onTop(locator)).toBe(true);
}

for (const gap of GAPS) {
  test.describe(`with a fold ${gap}px wide`, () => {
    test('the film has the top half to itself and the controls the lower one', async ({ page }) => {
      await open(page, pageNamed('player, bars'));
      await fold(page, 'laptop', gap);
      const { top } = halves(page, gap);
      const { width } = page.viewportSize();
      const whole = { top: 0, bottom: top, left: 0, right: width };
      expect(await box(page.getByTestId('player-video'))).toEqual(whole);
      // The tap surface comes first; the desk's button has the same name.
      expect(await box(page.getByRole('button', { name: 'Play', exact: true }).first())).toEqual(
        whole,
      );
      expect(await overTheFilm(page, top)).toEqual([]);
      for (const control of [
        page.getByRole('button', { name: 'Back to Details' }),
        page.getByText('Heat', { exact: true }),
        page.getByTestId('player-clock'),
        page.getByRole('slider', { name: 'Seek' }),
        page.getByRole('button', { name: 'Back 10 seconds' }),
        page.getByRole('button', { name: 'Play', exact: true }).last(),
        page.getByRole('button', { name: 'Forward 10 seconds' }),
        page.getByRole('group', { name: 'Quality' }),
      ]) {
        await expectBelow(page, control, gap);
      }
    });

    test('the question, a message and the end card lie below the fold', async ({ page }) => {
      await open(page, pageNamed('player'));
      await fold(page, 'laptop', gap);
      const question = page.getByRole('group', { name: 'Where are you watching?' });
      await expectBelow(page, question, gap);
      await page.getByRole('button', { name: 'Not now' }).click();
      await page.keyboard.press('c');
      await expectBelow(page, page.getByRole('status').filter({ hasText: 'Subtitles:' }), gap);
      await page.getByRole('slider', { name: 'Seek' }).press('End');
      await expectBelow(page, page.getByRole('dialog', { name: 'Heat' }), gap);
      expect(await overTheFilm(page, halves(page, gap).top)).toEqual([]);
    });

    test('folding and opening keeps the same video where it was', async ({ page }) => {
      await open(page, pageNamed('player, bars'));
      const video = page.getByTestId('player-video');
      const before = await video.evaluate((element) => {
        element.layoutCheckTag = 'first';
        element.currentTime = 42;
        element.layoutCheckEvents = [];
        for (const type of ['emptied', 'seeking', 'loadstart']) {
          element.addEventListener(type, () => element.layoutCheckEvents.push(type));
        }
        return { time: element.currentTime, source: element.currentSrc };
      });
      expect(before.time).toBe(42);
      for (const posture of ['laptop', null, 'laptop', null]) {
        await fold(page, posture, gap);
        await expect(video).toHaveCount(1);
        expect(
          await video.evaluate((element) => ({
            tag: element.layoutCheckTag,
            events: element.layoutCheckEvents,
            time: element.currentTime,
            source: element.currentSrc,
          })),
        ).toEqual({ tag: 'first', events: [], ...before });
      }
    });
  });
}
