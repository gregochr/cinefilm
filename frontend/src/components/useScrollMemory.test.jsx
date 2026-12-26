import { act, fireEvent, render, screen } from '@testing-library/react';
import { Component, StrictMode } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeScroll, navigationType } from '../test/fakeScroll.js';
import { RESTORE_LIMIT_MS, SCROLL_STORE_KEY, useScrollMemory } from './useScrollMemory.js';

let page;
let unstub;
let nav;
let api;
let heights;

/** Calls `beforeLeave` as `ScrollMemory` does. */
class Before extends Component {
  getSnapshotBeforeUpdate(previous) {
    if (previous.entry !== this.props.entry) this.props.onLeave();
    return null;
  }
  componentDidUpdate() {}
  render() {
    return null;
  }
}

function Harness({ person = 0 }) {
  const memory = useScrollMemory(person);
  api = memory;
  nav = useNavigate();
  const { pathname, search } = useLocation();
  return (
    <>
      <Before entry={memory.entry} onLeave={memory.beforeLeave} />
      <p data-testid="page" data-height={heights[pathname] ?? 5000}>
        {pathname}
        {search}
      </p>
    </>
  );
}

const app = (person) => (
  <StrictMode>
    <MemoryRouter initialEntries={['/']}>
      <Harness person={person} />
    </MemoryRouter>
  </StrictMode>
);

const go = (to, options) => act(async () => nav(to, options));
const height = () => Number(screen.queryByTestId('page')?.dataset.height ?? 100_000);
const stored = () => JSON.parse(window.sessionStorage.getItem(SCROLL_STORE_KEY) ?? '[]');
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

  it('saves while the viewer scrolls, and when the page is put away', async () => {
    render(app());
    act(() => page.scroll(120));
    expect(stored()).toEqual([{ key: 'default', pathname: '/', y: 120 }]);
    page.drift(130);
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(stored()[0].y).toBe(130);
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
    expect(stored().find((p) => p.key === 'default').y).toBe(2000);
    await frames(100);
    screen.getByTestId('page').dataset.height = '5000';
    await frames(50);
    expect(page.y).toBe(2000);
    act(() => page.scroll(2100));
    expect(stored().find((p) => p.key === 'default').y).toBe(2100);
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
    expect(api.restored()).toBe(true);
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
    act(() => page.scroll(450));
    expect(stored().find((p) => p.key === 'default').y).toBe(450);
    await ends();
    expect(anchoring()).toBe('');
  });

  it('says whether this entry’s position is being restored', async () => {
    render(app());
    expect(api.restored()).toBe(false);
    await go('/other');
    await go(-1);
    expect(api.restored()).toBe(true);
    await go('/?search=1');
    expect(api.restored()).toBe(false);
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
    const view = render(app(0));
    act(() => page.scroll(400));
    await go('/other');
    view.rerender(app(1));
    expect(stored()).toEqual([]);
    await go(-1);
    expect(page.y).toBe(0);
  });

  it('restores a reload from what was stored', () => {
    window.sessionStorage.setItem(
      SCROLL_STORE_KEY,
      JSON.stringify([{ key: 'default', pathname: '/', y: 700 }]),
    );
    unstub = navigationType('reload');
    render(app());
    expect(page.y).toBe(700);
  });

  it('starts at the top when the address was opened, and drops its position', () => {
    window.sessionStorage.setItem(
      SCROLL_STORE_KEY,
      JSON.stringify([{ key: 'default', pathname: '/', y: 700 }]),
    );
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

  it('stops listening when it goes', () => {
    const view = render(app());
    view.unmount();
    act(() => page.scroll(400));
    expect(stored()).toEqual([]);
  });
});
