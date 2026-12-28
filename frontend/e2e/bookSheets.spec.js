import {
  atSize,
  expect,
  fakeInsets,
  fold,
  label,
  open,
  pageNamed,
  resize,
  SIZES,
  test,
} from './helpers.js';

// What opens over a page on the Duo folded like a book (iphone-duo-plan.md, S2): dialogs, sheets and toasts lie in
// the right half, nothing to read or press within 16px of the fold, and folding or opening loses nothing.
const OPEN = SIZES.find((entry) => entry.name === 'open portrait');
const CLOSED = SIZES.find((entry) => entry.name === 'closed');
const { width: WIDTH, height: HEIGHT } = OPEN;
const GAPS = [0, 24];

/** Where the fold starts and ends when it is `gap` px wide across the middle, as `fold` puts it. */
const foldAt = (gap, width = WIDTH) => {
  const left = Math.floor((width - gap) / 2);
  return { left, right: left + gap };
};

const box = (locator) => locator.boundingBox();
const button = (page, name) => page.getByRole('button', { name }).first();
const dialog = (page) => page.getByRole('dialog');
const headerSearch = (page) => page.getByRole('link', { name: 'Search', exact: true });
const searchField = (page) => page.getByRole('combobox', { name: 'Search the library' });

/**
 * The text and controls of `scope` that reach nearer the fold than 16px or past the window's side, and the controls
 * under 44px tall. A file name and a search result's words are cut short on purpose, so only their boxes are looked at.
 */
const outOfHalf = (scope, from, to = WIDTH) =>
  scope.evaluate(
    (root, { from, to }) => {
      const found = [];
      const check = (rect, what) => {
        if (rect.width < 2 || rect.height < 2) return;
        if (rect.left < from - 0.5 || rect.right > to + 0.5) {
          found.push(`${what} [${Math.round(rect.left)}, ${Math.round(rect.right)}]`);
        }
      };
      const shown = (element) =>
        element.checkVisibility() && !element.closest('.sr-only, .ee__name-head, .ee__name-tail');
      for (const words of root.querySelectorAll('.search-row__text')) {
        check(words.getBoundingClientRect(), 'search result');
      }
      for (const control of root.querySelectorAll('button, a[href], input, select')) {
        if (!shown(control)) continue;
        const rect = control.getBoundingClientRect();
        const what = control.getAttribute('aria-label') || control.textContent.trim().slice(0, 30);
        check(rect, what);
        // A radio is pressed by its whole label.
        if (control.type !== 'radio' && rect.height > 1 && rect.height < 43.5) {
          found.push(`short: ${what} ${Math.round(rect.height)}`);
        }
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!node.textContent.trim() || !shown(parent) || parent.closest('.search-row__text'))
          continue;
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) check(rect, node.textContent.slice(0, 30));
      }
      for (const element of root.querySelectorAll('*')) {
        if (element.matches('input') || !/auto|scroll/.test(getComputedStyle(element).overflowX))
          continue;
        if (element.scrollWidth > element.clientWidth + 1)
          found.push(`scrolls: ${element.className}`);
      }
      return found;
    },
    { from, to },
  );

/** Whether the point (a place in the left half) is on `scope` or its backdrop, not on the page under it. */
const coversLeft = (scope) =>
  scope.evaluate((root) => {
    const layer = root.closest('.ee') ?? root;
    return [20, 200, 500].every((y) => layer.contains(document.elementFromPoint(20, y)));
  });

/** Longer than the fixtures' names, and with nowhere to break. */
const LONG = 'Supercalifragilisticexpialidocious.Extraordinarily.Long.Name.2160p.mkv';

const DIALOGS = [
  {
    name: 'Edit editions',
    page: 'film',
    open: async (page) => {
      await button(page, 'Edit editions…').click();
      await page.getByRole('combobox', { name: 'Edition' }).first().selectOption('New edition…');
    },
  },
  {
    name: 'Fix subtitles',
    page: 'film',
    open: async (page) => {
      await button(page, 'Fix subtitles…').click();
      await button(page, /^Preview lines/).click();
      await button(page, 'Add my own file…').click();
      await expect(dialog(page).getByRole('group', { name: 'Subtitle file' })).toBeVisible();
    },
  },
  {
    name: 'Fix match',
    page: 'Admin',
    open: async (page) => {
      await button(page, 'Find the film…').click();
      await expect(dialog(page).getByRole('radio').first()).toBeVisible();
    },
  },
  {
    name: 'the subtitle picker',
    page: 'Admin',
    open: async (page) => {
      await button(page, 'Search for English subtitles…').click();
      await expect(button(page, /^Use this file/)).toBeVisible();
    },
  },
];

/** Where every control and line of text of the dialog stands, from the dialog's left side. */
const layoutOf = (page) =>
  dialog(page).evaluate((root) => {
    const from = root.getBoundingClientRect().left;
    const found = [];
    const add = (what, rect) =>
      found.push(
        `${what} ${[rect.left - from, rect.top, rect.width, rect.height].map(Math.round).join()}`,
      );
    const shown = (element) => element.checkVisibility() && !element.closest('.sr-only');
    for (const node of root.querySelectorAll('button, input, select, img')) {
      if (shown(node)) add(node.tagName, node.getBoundingClientRect());
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || !shown(node.parentElement)) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) add(node.textContent.slice(0, 20), rect);
    }
    return found;
  });

/** Puts the fold where it leaves a right half of `WIDTH - right` px, off the middle if need be. */
const moveFold = (page, left, right) =>
  page.evaluate(
    ([from, to]) => {
      document.documentElement.style.setProperty('--cf-fold-left', `${from}px`);
      document.documentElement.style.setProperty('--cf-fold-right', `${to}px`);
    },
    [left, right],
  );

test.describe('the dialogs’ phone layout', () => {
  atSize(OPEN);

  // A phone 390 wide keeps 16px at each side; the half keeps 16 from the fold and the Medium gutter, 20, from the
  // window's side. So a half 394 wide has the phone's room, and everything in it stands where the phone has it.
  for (const entry of DIALOGS) {
    test(`${entry.name} is laid out in the half as on a phone`, async ({ page }) => {
      await resize(page, { width: 390, height: HEIGHT });
      await open(page, pageNamed(entry.page));
      await entry.open(page);
      const phone = await layoutOf(page);
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toHaveCount(0);

      await resize(page, OPEN);
      await fold(page, 'book', 24);
      await moveFold(page, WIDTH - 394 - 24, WIDTH - 394);
      await open(page, pageNamed(entry.page));
      await fold(page, 'book', 24);
      await moveFold(page, WIDTH - 394 - 24, WIDTH - 394);
      await entry.open(page);
      expect(await layoutOf(page)).toEqual(phone);
    });
  }
});

test.describe(`${label(OPEN)}, book`, () => {
  atSize(OPEN);

  for (const gap of GAPS) {
    const span = foldAt(gap);
    const clear = span.right + 16;

    for (const entry of DIALOGS) {
      test(`${entry.name} fills the right half, fold ${gap}`, async ({ page }) => {
        await open(page, pageNamed(entry.page));
        await fold(page, 'book', gap);
        await entry.open(page);
        const sheet = await box(dialog(page));
        expect([sheet.x, sheet.y, sheet.width, sheet.height]).toEqual([
          span.right,
          0,
          WIDTH - span.right,
          HEIGHT,
        ]);
        expect(await outOfHalf(dialog(page), clear)).toEqual([]);
        expect(await coversLeft(dialog(page))).toBe(true);
      });
    }

    test(`search is a sheet in the right half, fold ${gap}`, async ({ page }) => {
      await open(page, pageNamed('Home'));
      await fold(page, 'book', gap);
      // The field and its dropdown would lie across the fold.
      await expect(searchField(page)).toBeHidden();
      await headerSearch(page).click();
      await searchField(page).fill('a');
      await expect(page.getByRole('option').first()).toBeVisible();
      expect(await outOfHalf(dialog(page), clear)).toEqual([]);
      expect((await box(searchField(page))).x).toBeGreaterThanOrEqual(clear);
      expect(await coversLeft(dialog(page))).toBe(true);
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toHaveCount(0);
      await expect(headerSearch(page)).toBeFocused();
      // The back gesture closes it too.
      await headerSearch(page).click();
      await expect(dialog(page)).toBeVisible();
      await page.goBack();
      await expect(dialog(page)).toHaveCount(0);
    });

    test(`a card's sheet and the toast are in the right half, fold ${gap}`, async ({ page }) => {
      await open(page, pageNamed('Home'));
      await fold(page, 'book', gap);
      await button(page, /^More options for/).click();
      await expect(dialog(page)).toBeVisible();
      expect(await outOfHalf(dialog(page), clear)).toEqual([]);
      await page.getByRole('menuitem', { name: 'Mark as watched' }).click();
      const undo = page.getByRole('button', { name: 'Undo' });
      await expect(undo).toBeVisible();
      const toast = await box(page.getByText(/marked as watched/).locator('..'));
      expect(toast.x).toBeGreaterThanOrEqual(clear);
      expect(toast.x + toast.width).toBeLessThanOrEqual(WIDTH - 16);
    });

    test(`the sign-in card is in the right half, fold ${gap}`, async ({ page }) => {
      await open(page, pageNamed('Home'));
      await fold(page, 'book', gap);
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cinefilm:session-expired')));
      await expect(dialog(page)).toBeVisible();
      expect(await outOfHalf(dialog(page), clear)).toEqual([]);
      expect(await coversLeft(dialog(page))).toBe(true);
    });
  }

  const span = foldAt(24);
  const clear = span.right + 16;

  test('a dialog is square, and its fields and buttons keep their places', async ({ page }) => {
    await open(page, pageNamed('film'));
    await fold(page, 'book', 24);
    await button(page, 'Edit editions…').click();
    await expect(dialog(page)).toHaveCSS('border-radius', '0px');
    const part = await box(page.getByRole('combobox', { name: 'Part' }).first());
    const not = await box(button(page, 'Not this film'));
    expect(not.y - (part.y + part.height)).toBe(12);
  });

  test('Fix match puts the running time under the name in the half', async ({ page }) => {
    await open(page, pageNamed('Admin'));
    await fold(page, 'book', 24);
    await button(page, 'Find the film…').click();
    const name = await box(dialog(page).getByText(/^The Wicker Man \(1973\)/));
    const runtime = await box(dialog(page).getByText('1h 28m'));
    expect(runtime.x).toBe(name.x);
    expect(runtime.y).toBeGreaterThan(name.y + name.height);
    // The words have the rest of the row: 16px of padding and a 1px border after them.
    const words = dialog(page)
      .getByText(/^The Wicker Man \(1973\)/)
      .locator('..');
    const [text, row] = [await box(words), await box(words.locator('..'))];
    expect(row.x + row.width - (text.x + text.width)).toBe(17);
  });

  test('a new edition name of 32 wide letters wraps', async ({ page }) => {
    await open(page, pageNamed('film'));
    await fold(page, 'book', 24);
    await button(page, 'Edit editions…').click();
    await page.getByRole('combobox', { name: 'Edition' }).first().selectOption('New edition…');
    await page.getByRole('textbox', { name: 'New edition name' }).fill('W'.repeat(32));
    // In its group's heading and in the list of editions after saving.
    await expect(dialog(page).getByText('W'.repeat(32))).toHaveCount(2);
    expect(await outOfHalf(dialog(page), clear)).toEqual([]);
  });

  test('a long title wraps in a card’s sheet and in the toast', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await fold(page, 'book', 24);
    await button(page, /^More options for/).click();
    await dialog(page)
      .getByText('Arrival', { exact: true })
      .evaluate((node, text) => (node.textContent = text), LONG);
    expect(await outOfHalf(dialog(page), clear)).toEqual([]);
    await page.getByRole('menuitem', { name: 'Mark as watched' }).click();
    const words = page.getByText(/marked as watched/);
    await words.evaluate((node, text) => (node.textContent = text), LONG);
    const toast = page.getByRole('status', { name: 'Notification' });
    expect(await outOfHalf(toast, clear, WIDTH - 16)).toEqual([]);
  });

  test('the search sheet dims the half it leaves to the page', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await fold(page, 'book', 24);
    await headerSearch(page).click();
    await expect(dialog(page)).toHaveCSS(
      'background-image',
      `linear-gradient(90deg, rgba(0, 0, 0, 0.72) ${span.right}px, rgb(11, 11, 12) ${span.right}px)`,
    );
  });

  test('a toast keeps clear of a side inset', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await fold(page, 'book', 24);
    await fakeInsets(page, { left: 60, right: 60 });
    await button(page, /^More options for/).click();
    await page.getByRole('menuitem', { name: 'Mark as watched' }).click();
    const toast = page.getByRole('status', { name: 'Notification' });
    // Words long enough to fill what the half has.
    await page
      .getByText(/marked as watched/)
      .evaluate((node, text) => (node.textContent = text), LONG);
    expect(await outOfHalf(toast, clear, WIDTH - 60)).toEqual([]);
    // The left inset is the other half's: it takes nothing from this one.
    expect((await box(page.getByText(LONG).locator('..'))).x).toBe(clear);
  });

  test('Christmas films’ toast is in the right half', async ({ page }) => {
    await open(page, { path: '/admin/christmas', ready: (p) => button(p, /^Leave out/) });
    await fold(page, 'book', 24);
    // The fixtures save no choice, so the pill is put into the screen's own toast region.
    const toast = await page
      .getByRole('status', { name: 'Christmas notification' })
      .evaluate((region) => {
        region.innerHTML = '<div class="xmas-toast">Left out of Christmas week</div>';
        const { x, width } = region.firstChild.getBoundingClientRect();
        return { x, width };
      });
    expect(toast.x).toBeGreaterThanOrEqual(clear);
    expect(toast.x + toast.width).toBeLessThanOrEqual(WIDTH - 16);
  });

  test('the sign-in card sits in the middle of the half, closer set', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await fold(page, 'book', 24);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cinefilm:session-expired')));
    const card = await box(dialog(page).getByRole('heading').locator('..'));
    expect([card.x, card.width]).toEqual([clear, WIDTH - 20 - clear]);
    expect(Math.abs(card.y - (HEIGHT - card.y - card.height))).toBeLessThan(2);
    // 24px inside the card, and its clear 1px border.
    expect((await box(dialog(page).getByRole('textbox', { name: 'Name' }))).x).toBe(clear + 25);
  });

  test('a long name with no spaces wraps inside the half', async ({ page }) => {
    await open(page, pageNamed('Admin'));
    await fold(page, 'book', 24);
    await button(page, 'Find the film…').click();
    await expect(dialog(page).getByRole('radio').first()).toBeVisible();
    // The fixtures' names are short: the title and a result's name are lengthened where they stand.
    for (const locator of [
      dialog(page).getByRole('heading', { level: 2 }),
      dialog(page).getByText(/^The Wicker Man \(1973\)/),
    ]) {
      await locator.evaluate((node, text) => (node.textContent = text), LONG);
    }
    expect(await outOfHalf(dialog(page), clear)).toEqual([]);

    await page.keyboard.press('Escape');
    await button(page, 'Search for English subtitles…').click();
    await expect(button(page, /^Use this file/)).toBeVisible();
    // The picker's title is made of parts, which would not shrink under their longest word.
    await dialog(page)
      .getByRole('heading')
      .getByTestId('meta-part')
      .first()
      .evaluate((node, text) => (node.textContent = text), LONG);
    expect(await outOfHalf(dialog(page), clear)).toEqual([]);
  });

  // The fixtures make no password, so the field is put in a dialog of the same shell. The widest letter the
  // passwords are made of. Gives the field's box and how much of the value is cut off.
  const passwordIn = async (page) => {
    await button(page, 'Edit editions…').click();
    return dialog(page).evaluate((node) => {
      const input = document.createElement('input');
      input.className = 'people__password';
      input.value = 'mmmm-mmmm-mmmm-mmmm';
      node.querySelector('.ee__body').prepend(input);
      const { font, paddingLeft, paddingRight } = getComputedStyle(input);
      const context = document.createElement('canvas').getContext('2d');
      context.font = font;
      const room = input.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      const { left, right } = input.getBoundingClientRect();
      return { left, right, cut: context.measureText(input.value).width - room };
    });
  };

  for (const gap of [0, 24]) {
    test(`a new password is read whole beside a central fold of ${gap}px`, async ({ page }) => {
      await open(page, pageNamed('film'));
      await fold(page, 'book', gap);
      expect((await passwordIn(page)).cut).toBeLessThanOrEqual(0);
    });
  }

  // Not a pose the Duo has: the value may be cut, and can be scrolled and copied.
  test('a new password’s field stays inside a half narrower than the Duo’s', async ({ page }) => {
    await open(page, pageNamed('film'));
    await fold(page, 'book', 24);
    await moveFold(page, 380, 404);
    const field = await passwordIn(page);
    expect(field.left).toBeGreaterThanOrEqual(404);
    expect(field.right).toBeLessThanOrEqual(WIDTH);
  });

  test('the dialogs keep clear of a side inset', async ({ page }) => {
    await open(page, pageNamed('film'));
    await fold(page, 'book', 24);
    await fakeInsets(page, { right: 60 });
    await button(page, 'Edit editions…').click();
    await expect(page.getByRole('combobox', { name: 'Edition' }).first()).toBeVisible();
    expect(await outOfHalf(dialog(page), clear, WIDTH - 68)).toEqual([]);
    await page.keyboard.press('Escape');
    await button(page, 'Fix subtitles…').click();
    expect(await outOfHalf(dialog(page), clear, WIDTH - 68)).toEqual([]);
  });

  test('a long list scrolls under the title, with the buttons kept in view, in a short window', async ({
    page,
  }) => {
    await open(page, pageNamed('film'));
    await resize(page, { width: WIDTH, height: 450 });
    await fold(page, 'book', 24);
    await button(page, 'Edit editions…').click();
    const save = button(page, 'Save');
    await expect(page.getByRole('combobox', { name: 'Edition' }).first()).toBeVisible();
    await expect(save).toBeInViewport({ ratio: 1 });
    expect((await box(button(page, 'Close'))).y).toBe(12);
    // Room between the title and the buttons for a whole field and its label.
    const title = await box(dialog(page).getByRole('heading', { level: 2 }));
    const note = await box(dialog(page).getByText(/^Resume positions/));
    expect(note.y - (title.y + title.height)).toBeGreaterThan(200);
    expect(450 - ((await box(save)).y + (await box(save)).height)).toBe(10);
    await expect(dialog(page).getByRole('heading', { level: 2 })).toHaveCSS('font-size', '18px');
    expect((await box(save)).y - (note.y + note.height)).toBeCloseTo(6, 0);
    const last = page.getByRole('radio').last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await expect(save).toBeInViewport({ ratio: 1 });
    expect(await outOfHalf(dialog(page), clear)).toEqual([]);
  });

  test('a narrow half stacks the buttons', async ({ page }) => {
    await open(page, pageNamed('Admin'));
    await fold(page, 'book', 24);
    // A fold off the middle leaves a right half of 245px.
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--cf-fold-left', '400px');
      document.documentElement.style.setProperty('--cf-fold-right', '424px');
    });
    await button(page, 'Find the film…').click();
    await expect(dialog(page).getByRole('radio').first()).toBeVisible();
    expect(await outOfHalf(dialog(page), 440)).toEqual([]);
  });

  test('the sign-in card scrolls in a window too short for it', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await resize(page, { width: WIDTH, height: 380 });
    await fold(page, 'book', 24);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cinefilm:session-expired')));
    // The card starts inside the window: centring it would put its top out of reach.
    expect((await box(dialog(page).getByRole('heading').locator('..'))).y).toBeGreaterThanOrEqual(
      0,
    );
    const submit = dialog(page).getByRole('button', { name: 'Sign in' });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport({ ratio: 1 });
  });

  test('folding and opening keeps a dialog, its focus and what was typed', async ({ page }) => {
    await open(page, pageNamed('film'));
    await button(page, 'Edit editions…').click();
    await page.getByRole('combobox', { name: 'Edition' }).first().selectOption('New edition…');
    const name = page.getByRole('textbox', { name: 'New edition name' });
    await name.fill('Festival cut');
    await name.focus();
    const typed = await name.elementHandle();
    for (const posture of ['book', null]) {
      await fold(page, posture, 24);
      await expect(name).toBeFocused();
      await expect(name).toHaveValue('Festival cut');
      expect(await typed.evaluate((node) => node.isConnected)).toBe(true);
    }
  });

  test('folding and opening keeps the search sheet, its focus and words', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await fold(page, 'book', 24);
    await headerSearch(page).click();
    await searchField(page).fill('heat');
    const typed = await searchField(page).elementHandle();
    for (const posture of [null, 'book']) {
      await fold(page, posture, 24);
      // The header under the sheet changes: the field comes back and goes again.
      await expect(searchField(page).last()).toBeFocused();
      await expect(searchField(page).last()).toHaveValue('heat');
      expect(await typed.evaluate((node) => node.isConnected)).toBe(true);
    }
  });

  test('folding with the header field in use gives its button the focus', async ({ page }) => {
    await open(page, pageNamed('Home'));
    const field = searchField(page);
    await field.fill('heat');
    await expect(field).toBeFocused();
    await fold(page, 'book', 24);
    await expect(headerSearch(page)).toBeFocused();
    await expect(page.getByRole('listbox')).toBeHidden();
    await fold(page, null);
    await expect(field).toHaveValue('heat');
  });
});

test.describe(`${label(OPEN)}, the header’s keys`, () => {
  atSize(OPEN);

  test('folding with the dropdown’s "See all" focused gives the button the focus', async ({
    page,
  }) => {
    await open(page, pageNamed('Home'));
    await searchField(page).fill('a');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: /^See all \d/ })).toBeFocused();
    await fold(page, 'book', 24);
    await expect(headerSearch(page)).toBeFocused();
    await fold(page, null);
    await expect(page.getByRole('listbox')).toHaveCount(0);
  });

  test('"/" opens the sheet in a book fold', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await fold(page, 'book', 24);
    await page.keyboard.press('/');
    await expect(searchField(page)).toBeFocused();
    await expect(searchField(page)).toHaveValue('');
  });
});

test.describe(`${label(OPEN)}, book, with a pointer`, () => {
  atSize({ ...OPEN, touch: false });

  for (const gap of GAPS) {
    const span = foldAt(gap);

    test(`a card's popover stays in its card's half, fold ${gap}`, async ({ page }) => {
      await open(page, pageNamed('Library'));
      await fold(page, 'book', gap);
      const more = page.getByRole('button', { name: /^More options for/ });
      const menu = page.getByRole('menu');
      const sides = new Set();
      for (let i = 0; i < (await more.count()); i += 1) {
        await more.nth(i).click();
        const anchor = await box(more.nth(i));
        const found = await box(menu);
        if (anchor.x < span.left) {
          sides.add('left');
          expect(found.x + found.width).toBeLessThanOrEqual(span.left - 16);
        } else {
          sides.add('right');
          expect(found.x).toBeGreaterThanOrEqual(span.right + 16);
        }
        await page.keyboard.press('Escape');
      }
      expect([...sides].sort()).toEqual(['left', 'right']);
    });
  }

  // Or the search sheet would open under the menu, and Escape would leave the menu up.
  test('"/" does nothing while a card’s popover is open', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await fold(page, 'book', 24);
    await page
      .getByRole('button', { name: /^More options for/ })
      .first()
      .click();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('/');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
    await expect(page).not.toHaveURL(/search=1/);
  });

  test('a popover fits a narrow half', async ({ page }) => {
    await open(page, pageNamed('Library'));
    // A fold 200px wide leaves halves narrower than the menu's usual 280px.
    await fold(page, 'book', 200);
    const span = foldAt(200);
    const more = page.getByRole('button', { name: /^More options for/ });
    for (let i = 0; i < (await more.count()); i += 1) {
      await more.nth(i).click();
      const anchor = await box(more.nth(i));
      const found = await box(page.getByRole('menu'));
      if (anchor.x < span.left) {
        expect(found.x + found.width).toBeLessThanOrEqual(span.left - 16);
        expect(found.x).toBeGreaterThanOrEqual(0);
      } else {
        expect(found.x).toBeGreaterThanOrEqual(span.right + 16);
        expect(found.x + found.width).toBeLessThanOrEqual(WIDTH);
      }
      await page.keyboard.press('Escape');
    }
  });

  test('a popover open while the screen folds moves into its half', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await page
      .getByRole('button', { name: /^More options for/ })
      .nth(1)
      .click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await fold(page, 'book', 24);
    await expect
      .poll(async () => (await box(menu))?.x)
      .toBeGreaterThanOrEqual(foldAt(24).right + 16);
    await expect(page.getByRole('menuitem').first()).toBeFocused();
  });
});

test.describe(`${label(CLOSED)}, then opened`, () => {
  atSize(CLOSED);

  // What opened it: the header's button or the tab bar's tab, neither of which is there once the screen is open.
  for (const [how, path, opener, target] of [
    ['the header', 'Home', (page) => headerSearch(page).first(), searchField],
    [
      'the tab bar',
      'Home',
      (page) => page.getByRole('link', { name: 'Search' }).last(),
      searchField,
    ],
    [
      'the tab bar',
      'Library',
      (page) => page.getByRole('link', { name: 'Search' }).last(),
      (page) => page.getByRole('searchbox'),
    ],
  ]) {
    test(`the sheet opened closed from ${how} on ${path} gives the search field focus`, async ({
      page,
    }) => {
      await open(page, pageNamed(path));
      await opener(page).click();
      await expect(dialog(page)).toBeVisible();
      await resize(page, OPEN);
      await dialog(page).getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(target(page)).toBeFocused();
    });
  }

  // A focused field would open itself, and on a phone the keyboard, over the page gone to.
  for (const [how, go] of [
    ['a result is pressed', (page) => page.getByRole('option').first().click()],
    ['Enter opens the first result', (page) => page.keyboard.press('Enter')],
    ['"See all" is pressed', (page) => page.getByRole('link', { name: /^See all \d/ }).click()],
  ]) {
    test(`opened flat, the header field is not focused when ${how}`, async ({ page }) => {
      await open(page, pageNamed('Home'));
      await headerSearch(page).first().click();
      await searchField(page).fill('a');
      await resize(page, OPEN);
      await go(page);
      await expect(dialog(page)).toHaveCount(0);
      await expect(page).not.toHaveURL(/search=1/);
      await expect(page.locator(':focus')).toHaveCount(0);
    });
  }

  test('closing it after folding puts focus on the header’s button', async ({ page }) => {
    await open(page, pageNamed('Home'));
    await page.getByRole('link', { name: 'Search', exact: true }).last().click();
    await resize(page, OPEN);
    await fold(page, 'book', 24);
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(headerSearch(page)).toBeFocused();
  });
});
