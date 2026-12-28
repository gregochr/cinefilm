// Shared by the layout checks: the sizes, the pages, how a page is opened and what is measured.
import { expect, test as base } from '@playwright/test';

/** The Duo's poses (docs/design/iphone-duo/PROMPT.md), then two sizes that must not change. */
export const SIZES = [
  { name: 'closed', width: 382, height: 580, touch: true },
  { name: 'closed landscape', width: 594, height: 368, touch: true },
  { name: 'open portrait', width: 669, height: 867, touch: true },
  { name: 'side by side', width: 385, height: 571, touch: true },
  { name: 'open landscape', width: 951, height: 585, touch: true },
  { name: 'iPhone', width: 390, height: 844, touch: true },
  { name: 'desktop', width: 1440, height: 900, touch: false },
];

/** The first and last width of the tiers (state/tiers.js), checked for overflow only. */
export const EDGE_SIZES = [441, 760, 761, 1199].map((width) => ({
  name: 'tier edge',
  width,
  height: 800,
  touch: true,
}));

const heading = (page, name) => page.getByRole('heading', { name, exact: true });

/** Each page and what shows that everything it loads has arrived. */
export const PAGES = [
  { name: 'Home', path: '/', ready: (page) => heading(page, 'Recently added') },
  {
    name: 'Library',
    path: '/library',
    ready: (page) => page.getByRole('button', { name: 'More options for Heat' }),
  },
  { name: 'film', path: '/films/1', ready: (page) => heading(page, 'Cast') },
  { name: 'person', path: '/people/1', ready: (page) => heading(page, 'In your library') },
  {
    name: 'Admin',
    path: '/admin',
    ready: (page) => page.getByRole('button', { name: 'Find forced subtitles…' }),
  },
  {
    name: 'player',
    path: '/films/1/play',
    ready: (page) => heading(page, 'Where are you watching?'),
  },
  {
    name: 'player, bars',
    path: '/films/1/play',
    ready: (page) => heading(page, 'Where are you watching?'),
    // The question lies over the bars: put it away so that they are what is measured.
    then: async (page) => {
      await page.getByRole('button', { name: 'Not now' }).click();
      await expect(heading(page, 'Where are you watching?')).toHaveCount(0);
    },
  },
];

export const pageNamed = (name) => PAGES.find((entry) => entry.name === name);

/**
 * `test` with a page that is the same on every run and machine: nothing is fetched from outside (so artwork is its
 * placeholder) or from /api (the player's stream and stills; a backend that happens to run here must not answer
 * them), and the date is fixed, because the app dresses differently at Christmas.
 */
export const test = base.extend({
  page: async ({ page }, provide) => {
    await page.route(
      (url) => url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/'),
      (route) => route.abort(),
    );
    await page.clock.setFixedTime(new Date('2026-11-15T12:00:00Z'));
    await provide(page);
  },
});
export { expect };

/** Tests declared after this run in a window of `size`, with touch where that device has it. */
export function atSize(size) {
  test.use({
    viewport: { width: size.width, height: size.height },
    hasTouch: size.touch,
  });
}

export const label = (size) => `${size.name} ${size.width} x ${size.height}`;

/** Two painted frames: layout, and anything that follows a resize or a scroll, has happened. */
export const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

export async function open(page, entry) {
  await page.goto(entry.path);
  await expect(entry.ready(page)).toBeVisible();
  await expect(page.getByRole('status', { name: 'Loading' })).toHaveCount(0);
  await entry.then?.(page);
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}

export async function resize(page, { width, height }) {
  await page.setViewportSize({ width, height });
  await page.waitForFunction(
    ([w, h]) => window.innerWidth === w && window.innerHeight === h,
    [width, height],
  );
  await settle(page);
}

/** How far the document scrolls sideways; 0 when it does not. */
export const sidewaysScroll = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/**
 * The boxes that are meant to scroll sideways: the poster and still rows, the filter strips, Admin's section tabs and
 * playback chart. Any other box that does is reported: a box that scrolls downwards computes `overflow-x: auto` too,
 * so what is too wide for a dialog or a panel would otherwise hide in one.
 */
const SCROLLERS = [
  '.row__grid--posters',
  '.row__grid--stills',
  '.filters .field',
  '.filters .segmented',
  '.libfilters__strip',
  '.admin__nav',
  '.pchart__scroll',
  '.desk__list',
].join(', ');

/**
 * The visible text and controls that reach past `left` px from the window's left side or `right` px from its right,
 * each as a short description. With both 0 it finds what is cut off by the window, which the document's scroll width
 * cannot show: `.app` clips sideways. Two things are let through: a control as big as the window (the player's tap
 * surface), and what is inside one of the SCROLLERS, which can be scrolled into view (on the left, only once it has
 * been scrolled; at its start it has to begin clear of the side). Each of those is also scrolled to its end, where its
 * last item has to be clear of the right side.
 *
 * `words` is the margin for text and for a row's far end, where it differs from the controls'. A control's box may
 * reach into the 8px past an inset (the tab bar's tabs start at it, "See all" hangs 8px over the edge to line its words
 * up); what is read may not.
 */
export const outsideSides = (page, { left = 0, right = 0, words = { left, right } } = {}) =>
  page.evaluate(
    ({ left, right, words, scrollers }) => {
      const width = document.documentElement.clientWidth;
      const height = window.innerHeight;
      const controls =
        'button, a[href], input, select, textarea, summary, [role="button"], [role="slider"], [role="tab"]';

      // The part of `rect` that is not cut away by an ancestor, and the sideways scroller it is in, if any. An
      // ancestor as wide as the window is not counted as cutting: what it hides is exactly what is looked for.
      // `clipper` is the first element that may cut: a text's own parent, or a control's.
      const shown = (clipper, rect) => {
        let { left: from, right: to } = rect;
        let scroller = null;
        for (let node = clipper; node; node = node.parentElement) {
          const { overflowX } = getComputedStyle(node);
          if (overflowX === 'visible' || node === document.documentElement) continue;
          if (/auto|scroll/.test(overflowX)) {
            // An unintended one cuts nothing here, so that what is too wide for it is reported.
            if (!node.matches(scrollers)) continue;
            if (node.scrollWidth > node.clientWidth) scroller ??= node;
          }
          const box = node.getBoundingClientRect();
          if (box.left <= 0 && box.right >= width) continue;
          from = Math.max(from, box.left);
          to = Math.min(to, box.right);
        }
        return { from, to, scroller };
      };

      const found = [];
      const check = (element, clipper, rect, what, margin) => {
        if (rect.width < 2 || rect.height < 2) return;
        if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return;
        const { from, to, scroller } = shown(clipper, rect);
        if (to - from < 2) return;
        const pastLeft = from < margin.left - 0.5 && !(scroller && scroller.scrollLeft > 0);
        const pastRight = to > width - margin.right + 0.5 && !scroller;
        if (pastLeft || pastRight) found.push(`${what} [${Math.round(from)}, ${Math.round(to)}]`);
      };

      for (const element of document.body.querySelectorAll('*')) {
        if (element.matches('input, textarea, select') || !element.checkVisibility()) continue;
        if (!/auto|scroll/.test(getComputedStyle(element).overflowX)) continue;
        if (element.scrollWidth <= element.clientWidth + 1) continue;
        if (!element.matches(scrollers)) {
          found.push(
            `unintended sideways scroll: ${element.tagName.toLowerCase()}.${element.className}`,
          );
          continue;
        }
        const start = element.scrollLeft;
        element.scrollLeft = element.scrollWidth;
        const last = [...element.children].findLast(
          (child) => child.getBoundingClientRect().width > 1,
        );
        const end = last?.getBoundingClientRect().right ?? 0;
        if (end > width - words.right + 0.5) {
          found.push(`far end of .${element.className} [${Math.round(end)}]`);
        }
        element.scrollLeft = start;
      }
      for (const element of document.querySelectorAll(controls)) {
        const rect = element.getBoundingClientRect();
        const covers =
          rect.left <= 0 && rect.right >= width && rect.top <= 0 && rect.bottom >= height;
        if (covers) continue;
        const name = element.getAttribute('aria-label') || element.textContent.trim().slice(0, 30);
        check(element, element.parentElement, rect, `${element.tagName.toLowerCase()} "${name}"`, {
          left,
          right,
        });
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent.trim();
        if (!text) continue;
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          check(node.parentElement, node.parentElement, rect, `text "${text.slice(0, 30)}"`, words);
        }
      }
      return found;
    },
    { left, right, words, scrollers: SCROLLERS },
  );

/** Fakes what is cut out of the window's sides, as `env(safe-area-inset-*)` reports it. Chromium only. */
export async function fakeInsets(page, insets) {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets });
  await settle(page);
  // Read back through env(): an override that did nothing would otherwise pass every check.
  const seen = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.paddingLeft = 'env(safe-area-inset-left)';
    probe.style.paddingRight = 'env(safe-area-inset-right)';
    document.body.append(probe);
    const { paddingLeft, paddingRight } = getComputedStyle(probe);
    probe.remove();
    return { left: parseFloat(paddingLeft), right: parseFloat(paddingRight) };
  });
  expect(seen, 'the faked safe-area inset is not what env() reports').toEqual({
    left: insets.left ?? 0,
    right: insets.right ?? 0,
  });
}

const foldSessions = new WeakMap();

/**
 * Folds the window for real (the segments, the media queries and `env()` together), with the fold `gap` px wide
 * across the middle ('laptop') or down it ('book'); `null` opens it flat again. The window keeps its size.
 */
export async function fold(page, posture, gap = 0) {
  // One session per page: an override is only cleared by the session that set it.
  if (!foldSessions.has(page)) {
    foldSessions.set(page, await page.context().newCDPSession(page));
  }
  const session = foldSessions.get(page);
  const { width, height } = page.viewportSize();
  const metrics = { width, height, deviceScaleFactor: 0, mobile: false };
  if (posture) {
    const across = posture === 'book' ? width : height;
    metrics.displayFeature = {
      orientation: posture === 'book' ? 'vertical' : 'horizontal',
      offset: Math.floor((across - gap) / 2),
      maskLength: gap,
    };
    metrics.devicePosture = { type: 'folded' };
  }
  await session.send('Emulation.setDeviceMetricsOverride', metrics);
  if (posture) {
    await session.send('Emulation.setDevicePostureOverride', { posture: { type: 'folded' } });
  } else {
    await session.send('Emulation.clearDevicePostureOverride');
  }
  // Read back: an override that did nothing would otherwise pass every check of the folded layout.
  const attribute = () => page.evaluate(() => document.documentElement.dataset.segments ?? null);
  await expect.poll(attribute).toBe(posture);
  await settle(page);
}
