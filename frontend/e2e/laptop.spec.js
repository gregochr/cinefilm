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
// what is playing. The fixtures build reaches no card but the question and the end card: the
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

test('Tab under the question reaches the desk’s buttons but not its covered rows', async ({
  page,
}) => {
  await open(page, pageNamed('player'));
  await fold(page, 'laptop', 24);
  const choices = page.getByTestId('desk-choices');
  const reached = new Set();
  for (let i = 0; i < 16; i += 1) {
    await page.keyboard.press('Tab');
    expect(await choices.evaluate((element) => element.contains(document.activeElement))).toBe(
      false,
    );
    reached.add(await page.evaluate(() => document.activeElement.getAttribute('aria-label')));
  }
  expect([...reached]).toEqual(expect.arrayContaining(['Back to Details', 'Seek', 'Play']));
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

// What the server says after a wrong password; the fixtures build takes any, so it is put in the card by hand.
const showError = (page) =>
  page.getByRole('button', { name: 'Sign in' }).evaluate((button) => {
    const error = document.createElement('p');
    error.className = 'signin__error';
    error.textContent = 'That name and password didn’t work. Try again.';
    button.before(error);
  });

async function signedOut(page, gap) {
  await open(page, pageNamed('player'));
  await fold(page, 'laptop', gap);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cinefilm:session-expired')));
  await showError(page);
  return page.getByRole('dialog', { name: 'Signed out' });
}

for (const gap of GAPS) {
  test(`the sign-in card fits below a ${gap}px fold without scrolling`, async ({ page }) => {
    const dialog = await signedOut(page, gap);
    for (const part of [
      dialog.getByText('CineFilm'),
      dialog.getByLabel('Name'),
      dialog.getByLabel('Password'),
      dialog.getByText('That name and password'),
      dialog.getByRole('button', { name: 'Sign in' }),
    ]) {
      await expectBelow(page, part, gap);
    }
    // The card is the form: nothing in it is out of sight.
    expect(
      await dialog.locator('form').evaluate((form) => form.scrollHeight - form.clientHeight),
    ).toBe(0);
  });
}

test('in a shorter window the sign-in card scrolls, its top and button both in reach', async ({
  page,
}) => {
  await page.setViewportSize({ width: page.viewportSize().width, height: 420 });
  const dialog = await signedOut(page, 24);
  await dialog.locator('form').evaluate((form) => (form.scrollTop = 0));
  await expectBelow(page, dialog.getByText('CineFilm'), 24);
  const button = dialog.getByRole('button', { name: 'Sign in' });
  await button.evaluate((element) => element.scrollIntoView({ block: 'nearest' }));
  await expectBelow(page, button, 24);
});

test('a muted film has a 44px Unmute on the desk', async ({ page }) => {
  await open(page, pageNamed('player, bars'));
  await page.getByRole('button', { name: 'Mute' }).click();
  await fold(page, 'laptop', 24);
  const unmute = page.getByRole('button', { name: 'Unmute' });
  await expectBelow(page, unmute, 24);
  const rect = await box(unmute);
  expect(rect.bottom - rect.top).toBeGreaterThanOrEqual(44);
  expect(rect.right - rect.left).toBeGreaterThanOrEqual(44);
});
