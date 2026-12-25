import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_EXPIRED_EVENT } from '../api/client.js';
import { installFetch, respond } from '../test/mockApi.jsx';
import { OWNER, RoleContext, VIEWER } from '../state/identity.js';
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

  it('the wordmark link is one lockup: the 30px mark beside the CineFilm text', () => {
    renderHeader('/library');
    const home = screen.getByRole('link', { name: 'CineFilm — Home' });
    expect(home).toHaveTextContent('CineFilm');
    expect(within(home).getByTestId('logo-mark')).toHaveAttribute('width', '30');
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
