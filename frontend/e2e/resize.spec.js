import { SIZES, expect, open, pageNamed, resize, settle, test, atSize } from './helpers.js';

// Closed, opened upright, turned, closed again: nothing the reader was doing may be lost on the way.
const size = (name) => SIZES.find((entry) => entry.name === name);
const CLOSED = size('closed');
const STEPS = [size('open portrait'), size('open landscape'), CLOSED];

atSize(CLOSED);

for (const name of ['Home', 'Library', 'film', 'Admin']) {
  test(`${name} keeps the scroll position across a fold and a turn`, async ({ page }) => {
    await open(page, pageNamed(name));
    await page.evaluate(() => window.scrollTo(0, 600));
    await settle(page);
    expect(await page.evaluate(() => window.scrollY)).toBe(600);
    for (const step of STEPS) {
      await resize(page, step);
      expect(await page.evaluate(() => window.scrollY), `at ${step.width}`).toBe(600);
    }
  });
}

test('the search sheet stays open with what was typed', async ({ page }) => {
  await open(page, pageNamed('Home'));
  await page
    .getByRole('navigation', { name: 'Tabs' })
    .getByRole('link', { name: 'Search' })
    .click();
  const sheet = page.getByRole('dialog', { name: 'Search' });
  await sheet.getByRole('combobox').fill('hea');
  for (const step of STEPS) {
    await resize(page, step);
    await expect(sheet, `at ${step.width}`).toBeVisible();
    await expect(sheet.getByRole('combobox'), `at ${step.width}`).toHaveValue('hea');
  }
});

test('an Admin dialog stays open with what was typed', async ({ page }) => {
  await open(page, pageNamed('Admin'));
  await page.getByRole('button', { name: 'Find the film…' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox').fill('Suspiria');
  for (const step of STEPS) {
    await resize(page, step);
    await expect(dialog, `at ${step.width}`).toBeVisible();
    await expect(dialog.getByRole('searchbox'), `at ${step.width}`).toHaveValue('Suspiria');
  }
});

test('the player keeps the same video element', async ({ page }) => {
  await open(page, pageNamed('player'));
  // A property of the element itself: a new <video> in its place would not have it.
  const video = page.getByTestId('player-video');
  await video.evaluate((element) => {
    element.layoutCheckTag = 'first';
  });
  for (const step of STEPS) {
    await resize(page, step);
    await expect(video).toHaveCount(1);
    expect(await video.evaluate((element) => element.layoutCheckTag), `at ${step.width}`).toBe(
      'first',
    );
  }
});
