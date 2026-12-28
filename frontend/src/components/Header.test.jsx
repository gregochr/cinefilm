import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_EXPIRED_EVENT } from '../api/client.js';
import { applyMediaRules } from '../test/mediaRules.js';
import { BOOK, installFold, LAPTOP } from '../test/fakeFold.js';
import { installFetch, respond } from '../test/mockApi.jsx';
import { OWNER, RoleContext, VIEWER } from '../state/identity.js';
import { NavHistoryContext } from '../state/navContext.js';
import Header from './Header.jsx';

function Where() {
  const { pathname, search } = useLocation();
  return <output aria-label="Location">{`${pathname}${search}`}</output>;
}

const renderHeader = (path = '/', role = OWNER) =>
  render(
    <RoleContext.Provider value={role}>
      <MemoryRouter initialEntries={[path]}>
        <Header />
        <Where />
      </MemoryRouter>
    </RoleContext.Provider>,
  );

describe('Header', () => {
  afterEach(() => vi.unstubAllGlobals());

  const signOuts = (fetchMock) =>
    fetchMock.mock.calls.filter(([, init]) => init.method === 'DELETE');
  const signOutButton = () => screen.getByRole('button', { name: 'Sign out' });

  it('gives a viewer Sign out, which sends one request for a double click', async () => {
    let release;
    const fetchMock = installFetch((method) =>
      method === 'DELETE' ? new Promise((resolve) => (release = resolve)) : null,
    );
    const expired = vi.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, expired);
    renderHeader('/', VIEWER);
    await userEvent.dblClick(signOutButton());
    expect(signOuts(fetchMock)).toHaveLength(1);
    expect(signOutButton()).toHaveAttribute('aria-disabled', 'true');
    await act(async () => release(respond(null, 204)));
    expect(expired).toHaveBeenCalledTimes(1);
    expect(expired.mock.calls[0][0].detail).toEqual({ reason: 'signed-out' });
    window.removeEventListener(SESSION_EXPIRED_EVENT, expired);
  });

  it('says when signing out failed, and leaves the button to try again', async () => {
    installFetch((method) => (method === 'DELETE' ? respond(null, 500) : null));
    renderHeader('/', VIEWER);
    await userEvent.click(signOutButton());
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't sign out. Try again.");
    expect(signOutButton()).not.toHaveAttribute('aria-disabled');
  });

  it.each([
    ['the owner', OWNER],
    ['somebody not yet known', null],
  ])('offers %s no Sign out in the header', (_, role) => {
    renderHeader('/', role);
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it.each([
    ['a viewer', VIEWER],
    ['somebody not yet known', null],
  ])('offers %s no Admin link', (_, role) => {
    renderHeader('/', role);
    expect(screen.getByRole('link', { name: 'Library' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
  });

  it('has the wordmark, primary navigation and the settings icon', () => {
    renderHeader('/');
    expect(screen.getByRole('link', { name: 'CineFilm — Home' })).toHaveAttribute('href', '/');
    const nav = screen.getByRole('navigation', { name: 'Primary' });
    expect(nav).toHaveTextContent('Home');
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('href', '/library');
    expect(screen.getByRole('link', { name: 'Admin' })).toHaveAttribute('href', '/admin');
  });

  it('the wordmark link is one lockup: the 22px frame beside the CineFilm text', () => {
    renderHeader('/library');
    const home = screen.getByRole('link', { name: 'CineFilm — Home' });
    expect(home).toHaveTextContent('CineFilm');
    expect(within(home).getByTestId('frame-mark')).toHaveAttribute('width', '22');
  });

  it('marks Admin as current on the Admin pages', () => {
    renderHeader('/admin/subtitles');
    expect(screen.getByRole('link', { name: 'Admin' })).toHaveAttribute('aria-current', 'page');
  });

  it('has a press anywhere on the search field reach its input', async () => {
    renderHeader('/');
    await userEvent.click(screen.getByTestId('search-hint'));
    expect(screen.getByRole('combobox', { name: 'Search the library' })).toHaveFocus();
  });

  const searchBox = () => screen.getByRole('combobox', { name: 'Search the library' });

  it('closes the results when the focus is tabbed out of the search', async () => {
    renderHeader('/');
    await userEvent.type(searchBox(), 'heat');
    expect(searchBox()).toHaveAttribute('aria-expanded', 'true');
    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Admin' })).toHaveFocus();
    expect(searchBox()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('search-scrim')).not.toBeInTheDocument();
  });

  it('keeps the results, and the field open, when the focus is lost to nowhere', async () => {
    renderHeader('/');
    await userEvent.type(searchBox(), 'heat');
    act(() => searchBox().blur()); // as when a tablet's keyboard is put away
    expect(searchBox()).not.toHaveFocus();
    expect(searchBox()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('search')).toHaveAttribute('data-open', 'true');
    await userEvent.click(screen.getByTestId('search-scrim'));
    expect(searchBox()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('search')).not.toHaveAttribute('data-open');
  });

  it.each(['search-glass', 'search-hint'])(
    'keeps the focus in the field while its %s is pressed',
    async (part) => {
      renderHeader('/');
      await userEvent.type(searchBox(), 'heat');
      const blurred = vi.fn();
      searchBox().addEventListener('blur', blurred);
      await userEvent.click(screen.getByTestId(part));
      expect(blurred).not.toHaveBeenCalled();
      expect(searchBox()).toHaveFocus();
      expect(searchBox()).toHaveAttribute('aria-expanded', 'true');
    },
  );

  const onPhone = () =>
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })),
    );

  it.each([
    ['the owner', OWNER],
    ['a viewer', VIEWER],
  ])('gives %s on a phone a search button that opens the sheet', async (_, role) => {
    onPhone();
    renderHeader('/films/3', role);
    await userEvent.click(screen.getByRole('link', { name: 'Search' }));
    expect(screen.getByLabelText('Location')).toHaveTextContent('/films/3?search=1');
  });

  it('has no search button on a wide screen, where the field is', () => {
    renderHeader('/');
    expect(screen.queryByRole('link', { name: 'Search' })).not.toBeInTheDocument();
  });

  it('has no phone search button on the Library, which has its own field', () => {
    onPhone();
    renderHeader('/library');
    expect(screen.queryByRole('link', { name: 'Search' })).not.toBeInTheDocument();
  });

  it('gives every header control a 44px target and no outline (real stylesheet)', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/styles/base.css', 'utf8');
    document.head.appendChild(style);
    onPhone();
    try {
      const owner = renderHeader('/', OWNER);
      for (const name of ['Admin', 'Search']) {
        const button = getComputedStyle(screen.getByRole('link', { name }));
        expect(button.height).toBe('44px');
        expect(button.width).toBe('44px');
        expect(button.borderTopColor).toBe('rgba(0, 0, 0, 0)');
      }
      for (const name of ['Home', 'Library']) {
        expect(getComputedStyle(screen.getByRole('link', { name })).height).toBe('44px');
      }
      owner.unmount();
      renderHeader('/', VIEWER);
      const signOutStyle = getComputedStyle(signOutButton());
      expect(signOutStyle.height).toBe('44px');
      expect(signOutStyle.minWidth).toBe('44px');
      expect(signOutStyle.borderTopColor).toBe('rgba(0, 0, 0, 0)');
    } finally {
      style.remove();
    }
  });

  it('marks the current section with aria-current', () => {
    renderHeader('/library');
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
  });

  it('with no index yet, Enter searches the library for the typed text and clears the box', async () => {
    renderHeader('/');
    const box = screen.getByRole('combobox', { name: 'Search the library' });
    await userEvent.type(box, 'blade runner{Enter}');
    expect(screen.getByLabelText('Location')).toHaveTextContent('/library?q=blade%20runner');
    expect(box).toHaveValue('');
  });

  it('trims the query before searching', async () => {
    renderHeader('/');
    await userEvent.type(screen.getByRole('combobox'), '  heat  {Enter}');
    expect(screen.getByLabelText('Location')).toHaveTextContent('/library?q=heat');
  });

  it('an empty search just opens the library', async () => {
    renderHeader('/');
    await userEvent.type(screen.getByRole('combobox'), '   {Enter}');
    expect(screen.getByLabelText('Location')).toHaveTextContent(/^\/library$/);
  });

  it('hides its search on the Library tabs, which have their own', () => {
    renderHeader('/library/collections');
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
  });

  it('hides its search on the Library page, which has its own', () => {
    renderHeader('/library');
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});

describe('Header with a back button', () => {
  afterEach(() => vi.unstubAllGlobals());

  const film = {
    entries: [{ key: 'a', pathname: '/films/1', search: '' }],
    index: 0,
  };
  const renderOnFilm = () =>
    render(
      <RoleContext.Provider value={OWNER}>
        <NavHistoryContext.Provider value={{ history: film }}>
          <MemoryRouter initialEntries={['/films/1']}>
            <Header />
            <Where />
          </MemoryRouter>
        </NavHistoryContext.Provider>
      </RoleContext.Provider>,
    );
  const backButton = () => screen.getByRole('button', { name: 'Back to Library' });
  const wordmark = () => screen.queryByRole('link', { name: 'CineFilm — Home' });

  it('puts it first, before the wordmark', async () => {
    renderOnFilm();
    await userEvent.tab();
    expect(backButton()).toHaveFocus();
    await userEvent.tab();
    expect(wordmark()).toHaveFocus();
    await userEvent.tab({ shift: true });
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent('/library');
  });

  it('leaves no room for the wordmark below Desktop, by the stylesheet', () => {
    renderOnFilm();
    expect(wordmark()).toBeVisible();
    const remove = applyMediaRules('(max-width: 1199px)', 'base.css');
    expect(wordmark()).toBeNull();
    remove();
  });

  it('takes the wordmark’s place on a phone', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    renderOnFilm();
    expect(backButton()).toBeInTheDocument();
    expect(wordmark()).not.toBeInTheDocument();
  });
});

describe('Header on a screen folded like a book', () => {
  let fold;
  afterEach(() => fold.restore());

  const folds = (segments) =>
    act(() => {
      fold.segments = segments;
      fold.resize();
    });
  const button = () => screen.queryByRole('link', { name: 'Search' });
  const field = () => screen.getByRole('combobox', { name: 'Search the library' });

  it('has the button that opens the search sheet, for as long as it is folded', async () => {
    fold = installFold();
    renderHeader('/films/1');
    expect(button()).not.toBeInTheDocument();
    folds(BOOK);
    await userEvent.click(button());
    expect(screen.getByLabelText('Location')).toHaveTextContent('/films/1?search=1');
    folds(LAPTOP);
    expect(button()).not.toBeInTheDocument();
  });

  it('has none on the Library, whose page has its own field', () => {
    fold = installFold({ segments: BOOK });
    renderHeader('/library');
    expect(button()).not.toBeInTheDocument();
  });

  it('gives the button the focus the field had, keeping what was typed', async () => {
    fold = installFold();
    renderHeader('/');
    await userEvent.type(field(), 'heat');
    folds(BOOK);
    expect(button()).toHaveFocus();
    expect(field()).toHaveValue('heat');
  });

  it('leaves the focus anywhere else where it is', async () => {
    fold = installFold();
    renderHeader('/');
    const home = screen.getByRole('link', { name: 'CineFilm — Home' });
    await userEvent.tab();
    expect(home).toHaveFocus();
    folds(BOOK);
    expect(home).toHaveFocus();
  });
});
