import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { HeroHeaderContext, useHeroHeader } from './heroHeader.js';
import Layout from './Layout.jsx';

vi.mock('./useSearchIndexLifecycle.js', () => ({ useSearchIndexLifecycle: () => {} }));

// A stand-in for a page with full-bleed artwork that may or may not have some to show.
function HeroPage() {
  const [hasHero, setHasHero] = useState(true);
  useHeroHeader(hasHero);
  return (
    <>
      <button type="button" onClick={() => setHasHero((now) => !now)}>
        toggle artwork
      </button>
      <Link to="/plain">plain page</Link>
    </>
  );
}

function PlainPage() {
  return <Link to="/hero">hero page</Link>;
}

const renderAt = (path) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/hero" element={<HeroPage />} />
          <Route path="/plain" element={<PlainPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
const app = () => screen.getByTestId('app');

describe('a page with a hero', () => {
  it('puts the header over the artwork, and leaving for a page without one makes it solid', async () => {
    renderAt('/hero');
    expect(app()).toHaveClass('app--hero');
    await userEvent.click(screen.getByRole('link', { name: 'plain page' }));
    expect(app()).not.toHaveClass('app--hero');
    await userEvent.click(screen.getByRole('link', { name: 'hero page' }));
    expect(app()).toHaveClass('app--hero');
  });

  it('a page that says nothing keeps the solid header', () => {
    renderAt('/plain');
    expect(app()).not.toHaveClass('app--hero');
  });

  it('follows the page when its artwork goes and comes back', async () => {
    renderAt('/hero');
    await userEvent.click(screen.getByRole('button', { name: 'toggle artwork' }));
    expect(app()).not.toHaveClass('app--hero');
    await userEvent.click(screen.getByRole('button', { name: 'toggle artwork' }));
    expect(app()).toHaveClass('app--hero');
  });
});

describe('useHeroHeader', () => {
  it('registers before the first paint, ahead of every passive effect', () => {
    const order = [];
    const register = vi.fn(() => {
      order.push('register');
      return () => order.push('undo');
    });
    function Page() {
      useEffect(() => {
        order.push('passive');
      }, []);
      useHeroHeader(true);
      return null;
    }
    const { unmount } = render(
      <HeroHeaderContext.Provider value={register}>
        <Page />
      </HeroHeaderContext.Provider>,
    );
    expect(order).toEqual(['register', 'passive']);
    unmount();
    expect(order).toEqual(['register', 'passive', 'undo']);
  });

  it('does nothing outside a layout', () => {
    function Page() {
      useHeroHeader(true);
      return <p>page</p>;
    }
    render(<Page />);
    expect(screen.getByText('page')).toBeInTheDocument();
  });
});
