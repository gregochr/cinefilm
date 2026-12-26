// The real component and hook: the order in which it saves, and what a page is told.
import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useRestoredArrival } from '../state/scrollContext.js';
import { fakeScroll } from '../test/fakeScroll.js';
import ScrollMemory from './ScrollMemory.jsx';
import { SCROLL_STORE_KEY } from './useScrollMemory.js';

let nav;
let page;
const told = [];

function Page() {
  nav = useNavigate();
  const { pathname } = useLocation();
  const restored = useRestoredArrival();
  useEffect(() => {
    told.push(`${pathname} ${restored()}`);
  }, [pathname, restored]);
  // The next page is shorter than the window: drawing it pulls the position back to the top.
  return <p data-testid="page" data-height={pathname === '/' ? 5000 : 600} />;
}

const height = () => Number(screen.queryByTestId('page')?.dataset.height ?? 100_000);
const savedFor = (pathname) =>
  JSON.parse(window.sessionStorage.getItem(SCROLL_STORE_KEY)).positions.find(
    (p) => p.pathname === pathname,
  )?.y;

beforeEach(() => {
  window.sessionStorage.clear();
  told.length = 0;
  page = fakeScroll(height);
});
afterEach(() => page.restore());

describe('ScrollMemory', () => {
  it('saves the position while the old page is still drawn, and tells a page it is restored', async () => {
    render(
      <MemoryRouter>
        <ScrollMemory session={{ name: 'owner', role: 'OWNER' }}>
          <Page />
        </ScrollMemory>
      </MemoryRouter>,
    );
    // No scroll event: only the look taken before the page changes can have this.
    page.drift(600);
    await act(async () => nav('/short'));
    expect(page.y).toBe(0);
    expect(savedFor('/')).toBe(600);
    await act(async () => nav(-1));
    expect(page.y).toBe(600);
    expect(told).toEqual(['/ false', '/short false', '/ true']);
  });
});
