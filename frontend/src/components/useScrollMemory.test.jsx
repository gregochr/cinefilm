import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeScroll, navigationType } from '../test/fakeScroll.js';
import { useRestoredArrival } from '../state/scrollContext.js';
import ScrollMemory from './ScrollMemory.jsx';
import { RESTORE_LIMIT_MS, SCROLL_STORE_KEY, WRITE_DELAY_MS } from './useScrollMemory.js';

let page;
let unstub;
let nav;
let restored;
let heights;

function Probe() {
  nav = useNavigate();
  restored = useRestoredArrival();
  const { pathname, search } = useLocation();
  return (
    <p data-testid="page" data-height={heights[pathname] ?? 5000}>
      {pathname}
      {search}
    </p>
  );
}

const app = (name = 'owner', role = 'OWNER') => (
  <StrictMode>
    <MemoryRouter initialEntries={['/']}>
      <ScrollMemory session={{ name, role }}>
        <Probe />
      </ScrollMemory>
    </MemoryRouter>
  </StrictMode>
);

const go = (to, options) => act(async () => nav(to, options));
const height = () => Number(screen.queryByTestId('page')?.dataset.height ?? 100_000);
const stored = () =>
  JSON.parse(window.sessionStorage.getItem(SCROLL_STORE_KEY) ?? '{"positions":[]}').positions;
const storedAt = (pathname) => stored().find((p) => p.pathname === pathname)?.y;
const keepStored = (holder, y) =>
  window.sessionStorage.setItem(
    SCROLL_STORE_KEY,
    JSON.stringify({ holder, positions: [{ key: 'default', pathname: '/', y }] }),
  );
const pageHeight = (h) => {
  screen.getByTestId('page').dataset.height = String(h);
};
const putAway = () => act(() => window.dispatchEvent(new Event('pagehide')));
const frames = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  heights = {};
  window.sessionStorage.clear();
  page = fakeScroll(height);
});
afterEach(() => {
  page.restore();
  unstub?.();
  unstub = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useScrollMemory', () => {
  it('switches the browser’s own restoring off', () => {
    window.history.scrollRestoration = 'auto';
    render(app());
    expect(window.history.scrollRestoration).toBe('manual');
  });

  it('writes a little after a scroll, not at each one', async () => {
    vi.useFakeTimers();
    render(app());
    const write = vi.spyOn(Object.getPrototypeOf(window.sessionStorage), 'setItem');
    act(() => page.scroll(100));
    act(() => page.scroll(120));
    expect(write).not.toHaveBeenCalled();
    await frames(WRITE_DELAY_MS);
    expect(write).toHaveBeenCalledTimes(1);
    expect(storedAt('/')).toBe(120);
  });

  it.each([
    ['put away', () => window.dispatchEvent(new Event('pagehide'))],
    [
      'hidden',
      () => {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      },
    ],
  ])('writes at once when the page is %s', (_, leave) => {
    render(app());
    page.drift(130);
    act(leave);
    expect(storedAt('/')).toBe(130);
  });

  it('writes nothing when the page comes into view', () => {
    render(app());
    page.drift(130);
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(storedAt('/')).toBeUndefined();
  });

  it('saves the old page’s position before a shorter one can pull it back', async () => {
    heights['/short'] = 900;
    render(app());
    page.drift(600);
    await go('/short');
    expect(stored().find((p) => p.key === 'default').y).toBe(600);
    expect(page.y).toBe(0);
    await go(-1);
    expect(page.y).toBe(600);
    expect(page.scrollTo).toHaveBeenLastCalledWith({ top: 600, left: 0, behavior: 'instant' });
  });

  it('waits for the page to grow, saving nothing meanwhile', async () => {
    vi.useFakeTimers();
    render(app());
    act(() => page.scroll(2000));
    await go('/other');
    heights['/'] = 800;
    await go(-1);
    expect(page.y).toBe(0);
    // The browser reports the clamped position of the short page: it is not the viewer's.
    act(() => window.dispatchEvent(new Event('scroll')));
    putAway();
    expect(storedAt('/')).toBe(2000);
    await frames(100);
    screen.getByTestId('page').dataset.height = '5000';
    await frames(50);
    expect(page.y).toBe(2000);
    act(() => page.scroll(2100));
    putAway();
    expect(storedAt('/')).toBe(2100);
  });

  /** Back to '/', which is still too short to hold the position; `grow` then makes it tall enough. */
  async function waiting() {
    vi.useFakeTimers();
    render(app());
    act(() => page.scroll(2000));
    await go('/other');
    heights['/'] = 800;
    await go(-1);
    return async () => {
      screen.getByTestId('page').dataset.height = '5000';
      await frames(100);
    };
  }

  it(`gives up after ${RESTORE_LIMIT_MS} ms`, async () => {
    const grow = await waiting();
    await frames(RESTORE_LIMIT_MS);
    await grow();
    expect(page.y).toBe(0);
  });

  it.each([
    ['wheels', () => fireEvent.wheel(window, { deltaY: 40 })],
    ['touches', () => fireEvent.touchStart(window)],
    ['presses the pointer', () => fireEvent.pointerDown(window)],
    ['presses a key', () => fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' })],
  ])('gives up when the viewer %s', async (_, act_) => {
    const grow = await waiting();
    act_();
    await grow();
    expect(page.y).toBe(0);
  });

  it.each([
    ['the time limit', () => frames(RESTORE_LIMIT_MS)],
    ['a key', async () => fireEvent.keyDown(document.activeElement, { key: 'Shift' })],
  ])('saves nothing after %s ends the wait, until the window scrolls', async (_, giveUp) => {
    await waiting();
    await giveUp();
    // The event of the short page's own position is not the viewer's.
    act(() => window.dispatchEvent(new Event('scroll')));
    putAway();
    await go('/third');
    expect(storedAt('/')).toBe(2000);
  });

  it.each([
    ['the time limit', () => frames(RESTORE_LIMIT_MS)],
    [
      'a filter tapped during the wait',
      async () => {
        fireEvent.pointerDown(window);
        await go('/?show=watched', { replace: true });
      },
    ],
  ])(
    'saves where the viewer is once the page has grown, after %s, though they never scrolled',
    async (_, giveUp) => {
      const grow = await waiting();
      await giveUp();
      await grow();
      await go('/third');
      // The newest: a replaced entry's record stays behind under its old key.
      expect(stored().findLast((p) => p.pathname === '/').y).toBe(0);
      // Tall from the start this time, so a position kept from before would be put back.
      heights['/'] = 5000;
      await go(-1);
      expect(page.y).toBe(0);
    },
  );

  it('saves again once the window scrolls after a wait was given up', async () => {
    const grow = await waiting();
    await frames(RESTORE_LIMIT_MS);
    await grow();
    act(() => page.scroll(40));
    putAway();
    expect(storedAt('/')).toBe(40);
  });

  it.each([
    ['says so', () => act(() => window.dispatchEvent(new Event('scroll')))],
    ['says nothing', () => undefined],
  ])('waits again when a shorter page pulls a reached position back and %s', async (_, event) => {
    vi.useFakeTimers();
    render(app());
    act(() => page.scroll(2000));
    await go('/other');
    await go(-1);
    expect(page.y).toBe(2000);
    pageHeight(1500);
    expect(page.y).toBe(700);
    event();
    await frames(100);
    putAway();
    expect(storedAt('/')).toBe(2000);
    pageHeight(1200);
    event();
    putAway();
    expect(storedAt('/')).toBe(2000);
    pageHeight(5000);
    await frames(100);
    expect(page.y).toBe(2000);
  });

  it('takes a scroll it did not make, with no other event, to be the viewer’s', async () => {
    const grow = await waiting();
    pageHeight(1500);
    act(() => page.scroll(300));
    await grow();
    expect(page.y).toBe(300);
    putAway();
    expect(storedAt('/')).toBe(300);
    expect(anchoring()).toBe('');
  });

  it('lets a reached position go when the viewer scrolls from it with no other event', async () => {
    vi.useFakeTimers();
    render(app());
    act(() => page.scroll(2000));
    await go('/other');
    await go(-1);
    act(() => page.scroll(500));
    expect(anchoring()).toBe('');
    pageHeight(900);
    expect(page.y).toBe(100);
    await frames(100);
    pageHeight(5000);
    await frames(100);
    expect(page.y).toBe(100);
  });

  it('no longer says a page is restored when the time ran out before it got there', async () => {
    await waiting();
    expect(restored()).toBe(true);
    await frames(RESTORE_LIMIT_MS);
    expect(restored()).toBe(false);
  });

  it('still says so when it was the viewer who ended the wait', async () => {
    await waiting();
    fireEvent.pointerDown(window);
    await frames(RESTORE_LIMIT_MS);
    expect(restored()).toBe(true);
  });

  it('keeps waiting through a sideways wheel', async () => {
    const grow = await waiting();
    fireEvent.wheel(window, { deltaX: 40, deltaY: 2 });
    await grow();
    expect(page.y).toBe(2000);
  });

  it('gives up when the viewer moves on', async () => {
    const grow = await waiting();
    await go('/third');
    await grow();
    expect(page.y).toBe(0);
    expect(stored().find((p) => p.key === 'default').y).toBe(2000);
  });

  it('keeps waiting when the move leaves the page alone', async () => {
    const grow = await waiting();
    await go('/?sort=year', { replace: true });
    expect(restored()).toBe(true);
    await grow();
    expect(page.y).toBe(2000);
  });

  const anchoring = () => document.documentElement.style.overflowAnchor;

  it.each([
    [`${RESTORE_LIMIT_MS} ms`, () => frames(RESTORE_LIMIT_MS)],
    ['the viewer scrolling', () => fireEvent.wheel(window, { deltaY: 40 })],
    ['the next page', () => go('/third')],
  ])('keeps scroll anchoring off after a restore, until %s', async (_, ends) => {
    vi.useFakeTimers();
    render(app());
    act(() => page.scroll(400));
    await go('/other');
    expect(anchoring()).toBe('');
    await go(-1);
    // Reached at once, and still held: the page may be a skeleton that the films have yet to fill.
    expect(page.y).toBe(400);
    expect(anchoring()).toBe('none');
    await ends();
    expect(anchoring()).toBe('');
  });

  it('says whether this entry’s position is being restored', async () => {
    render(app());
    expect(restored()).toBe(false);
    await go('/other');
    await go(-1);
    expect(restored()).toBe(true);
    await go('/?search=1');
    expect(restored()).toBe(false);
  });

  it('copies the position across a replace that keeps the page', async () => {
    render(app());
    act(() => page.scroll(400));
    await go('/?sort=year', { replace: true });
    expect(page.y).toBe(400);
    await go('/other');
    await go(-1);
    expect(page.y).toBe(400);
  });

  it('forgets every position when another person signs in', async () => {
    const view = render(app());
    act(() => page.scroll(400));
    await go('/other');
    view.rerender(app('friend', 'VIEWER'));
    expect(stored()).toEqual([]);
    await go(-1);
    expect(page.y).toBe(0);
  });

  it('keeps them while the same person is signed in, or not yet known', async () => {
    const view = render(app('owner', null));
    act(() => page.scroll(400));
    await go('/other');
    view.rerender(app('owner', 'OWNER'));
    view.rerender(app('owner', null));
    await go(-1);
    expect(page.y).toBe(400);
  });

  it.each([
    ['their own holder', 'VIEWER:friend', 700],
    ['another holder', 'OWNER:owner', 0],
    ['no holder, which means the owner', null, 0],
  ])('restores for a viewer after a reload only with %s', (_, holder, y) => {
    keepStored(holder, 700);
    unstub = navigationType('reload');
    render(app('friend', 'VIEWER'));
    expect(page.y).toBe(y);
  });

  it('ends a restore that is somebody else’s once the person is known', async () => {
    vi.useFakeTimers();
    keepStored('VIEWER:friend', 700);
    unstub = navigationType('reload');
    heights['/'] = 800;
    const view = render(app('owner', null));
    view.rerender(app('owner', 'OWNER'));
    pageHeight(5000);
    await frames(100);
    expect(page.y).toBe(0);
    expect(restored()).toBe(false);
  });

  it('drops another’s positions without moving a viewer who scrolled before being known', () => {
    keepStored(null, 700);
    const view = render(app('friend', null));
    act(() => page.scroll(400));
    view.rerender(app('friend', 'VIEWER'));
    expect(page.y).toBe(400);
    expect(stored()).toEqual([]);
  });

  it.each([
    ['scrolled on', () => act(() => page.scroll(900))],
    ['scrolled back', () => act(() => page.scroll(100))],
    [
      'moved to another page',
      async () => {
        await go('/other');
        act(() => page.scroll(900));
      },
    ],
  ])(
    'leaves the window alone when the viewer has %s from a restored position',
    async (_, leave) => {
      keepStored('OWNER:owner', 700);
      unstub = navigationType('reload');
      const view = render(app('owner', null));
      await leave();
      const y = page.y;
      view.rerender(app('friend', 'VIEWER'));
      expect(page.y).toBe(y);
    },
  );

  it('takes a restored position back though a shorter page has pulled it up since', async () => {
    vi.useFakeTimers();
    keepStored('OWNER:owner', 2000);
    unstub = navigationType('reload');
    const view = render(app('owner', null));
    await frames(RESTORE_LIMIT_MS);
    pageHeight(1500);
    act(() => window.dispatchEvent(new Event('scroll')));
    expect(page.y).toBe(700);
    view.rerender(app('friend', 'VIEWER'));
    expect(page.y).toBe(0);
  });

  it('restores a reload from what was stored, before anyone is known', () => {
    keepStored(null, 700);
    unstub = navigationType('reload');
    render(app('owner', null));
    expect(page.y).toBe(700);
  });

  it('starts at the top when the address was opened, and drops its position', () => {
    keepStored(null, 700);
    unstub = navigationType('navigate');
    render(app());
    expect(page.y).toBe(0);
    expect(stored()).toEqual([]);
  });

  it.each(['getItem', 'setItem'])('works in memory when storage’s %s throws', async (method) => {
    vi.spyOn(Object.getPrototypeOf(window.sessionStorage), method).mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    render(app());
    act(() => page.scroll(400));
    await go('/other');
    await go(-1);
    expect(page.y).toBe(400);
  });

  it('writes what it has when it goes, and stops listening', () => {
    const view = render(app());
    page.drift(300);
    act(() => page.scroll(300));
    view.unmount();
    expect(storedAt('/')).toBe(300);
    act(() => page.scroll(400));
    putAway();
    expect(storedAt('/')).toBe(300);
  });
});
