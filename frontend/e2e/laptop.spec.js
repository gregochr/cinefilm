import {
  atSize,
  expect,
  fakeInsets,
  fold,
  open,
  outsideSides,
  pageNamed,
  SIZES,
  test,
} from './helpers.js';

// The player folded like a laptop: the film above the fold, everything else below it, and a fold that never touches
// what is playing. The fixtures build reaches no card but the question, the end card and the sign-in card: the
// stopped, unavailable and slow-connection cards and the step-down message need a server or a failing stream, so
// styles/playerFold.test.js and screens/PlayerFold.test.jsx hold their places.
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

/** What can be seen or pressed above `edge` (where the lower half starts), the film and its tap surface apart. */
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
      expect(await overTheFilm(page, halves(page, gap).bottom)).toEqual([]);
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
      expect(await overTheFilm(page, halves(page, gap).bottom)).toEqual([]);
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

// SESSION_EXPIRED_EVENT (api/client.js), which a 401 from a server would raise.
const expire = (page) =>
  page.evaluate(() => window.dispatchEvent(new CustomEvent('cinefilm:session-expired')));

test('a message ends above where the card starts', async ({ page }) => {
  await open(page, pageNamed('player'));
  await fold(page, 'laptop', 24);
  await page.keyboard.press('c');
  const toast = page.getByRole('status').filter({ hasText: 'Subtitles:' });
  await expectBelow(page, toast, 24);
  const card = page.getByRole('group', { name: 'Where are you watching?' });
  expect((await box(toast)).bottom).toBeLessThanOrEqual((await box(card)).top);
});

for (const side of ['left', 'right']) {
  test(`nothing is under a 60px ${side} side inset`, async ({ page }) => {
    await open(page, pageNamed('player'));
    await fold(page, 'laptop', 24);
    await fakeInsets(page, { [side]: 60 });
    // The tap surface is the film's own box, edge to edge; nothing else reaches the inset or the 8px past it.
    const { width } = page.viewportSize();
    expect(await outsideSides(page, { [side]: 68 })).toEqual([`button "Play" [0, ${width}]`]);
  });
}

test('the sign-in card lies below the fold, its scrim over the whole window', async ({ page }) => {
  await open(page, pageNamed('player, bars'));
  await fold(page, 'laptop', 24);
  await expire(page);
  const dialog = page.getByRole('dialog', { name: 'Signed out' });
  const { width, height } = page.viewportSize();
  expect(await box(dialog)).toEqual({ top: 0, bottom: height, left: 0, right: width });
  for (const control of [
    dialog.getByRole('heading'),
    dialog.getByLabel('Password'),
    dialog.getByRole('button', { name: 'Sign in' }),
  ]) {
    await control.scrollIntoViewIfNeeded();
    await expectBelow(page, control, 24);
  }
});

test('focus stays on the end card, and Tab from it never reaches the desk', async ({ page }) => {
  await open(page, pageNamed('player, bars'));
  await page.getByRole('slider', { name: 'Seek' }).press('End');
  const watched = page.getByRole('button', { name: 'Mark as watched' });
  await watched.focus();
  await fold(page, 'laptop', 24);
  await expect(watched).toBeFocused();
  const desk = page.getByTestId('player-desk');
  for (const key of ['q', 'a', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
    await page.keyboard.press(key);
    expect(await desk.evaluate((element) => element.contains(document.activeElement))).toBe(false);
  }
});
