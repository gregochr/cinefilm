import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOOK, installFold } from './test/fakeFold.js';
import { installFetch, renderApp, respond } from './test/mockApi.jsx';

afterEach(() => vi.unstubAllGlobals());

describe('App routes', () => {
  it('shows "Nothing here" for an unknown address, inside the normal page chrome', async () => {
    installFetch();
    renderApp('/no/such/page');
    expect(await screen.findByRole('heading', { level: 1, name: 'Nothing here' })).toBeVisible();
    expect(screen.getByText('That page isn’t in the library.')).toBeInTheDocument();
    // The header wordmark's 22px frame plus the 48px one above the message.
    const widths = screen.getAllByTestId('frame-mark').map((m) => m.getAttribute('width'));
    expect(widths).toEqual(['22', '48']);
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
  });

  it('the Admin route opens on To do, with the groups of things to do', async () => {
    installFetch();
    renderApp('/admin');
    expect(screen.getByRole('heading', { level: 1, name: 'To do' })).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Pick the right film' }),
    ).toBeInTheDocument();
  });

  it('the player route has no header or tab bar', async () => {
    installFetch();
    renderApp('/films/1/play');
    expect(await screen.findByRole('region', { name: 'Video player' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Primary' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).not.toBeInTheDocument();
  });

  it.each(['/', '/films/1/play'])('writes a folded screen on the page at %s', async (path) => {
    const fold = installFold({ segments: BOOK });
    try {
      installFetch();
      renderApp(path);
      expect(document.documentElement).toHaveAttribute('data-segments', 'book');
      await screen.findAllByRole('region');
    } finally {
      cleanup();
      fold.restore();
    }
  });

  it('every other page has the header and the tab bar', async () => {
    installFetch();
    renderApp('/');
    await screen.findByRole('region', { name: 'Resume Heat' });
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Tabs' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toBeInTheDocument();
  });

  it('the gear opens Admin', async () => {
    installFetch();
    renderApp('/');
    await userEvent.click(await screen.findByRole('link', { name: 'Admin' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'To do' })).toBeInTheDocument();
  });

  it('searching from the header lands in the library with the search applied', async () => {
    const fetchMock = installFetch();
    renderApp('/');
    await userEvent.type(
      await screen.findByRole('combobox', { name: 'Search the library' }),
      'heat{Enter}',
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: /Search/ })).toHaveValue('heat');
    expect(
      fetchMock.mock.calls
        .map((c) => c[0])
        .filter((u) => u.startsWith('/api/films?'))
        .at(-1),
    ).toContain('q=heat');
  });
});

describe('App session expiry', () => {
  it('does not show the sign-in card while signed in', async () => {
    installFetch();
    renderApp('/');
    await screen.findByRole('region', { name: 'Resume Heat' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a wrong password keeps the card open with the handover error', async () => {
    installFetch((method, url) => {
      if (method === 'POST' && url === '/api/session') return respond(null, 401);
      if (url === '/api/home') return respond(null, 401);
      return null;
    });
    renderApp('/');
    const card = await screen.findByRole('dialog', { name: 'Signed out' });
    await userEvent.type(within(card).getByLabelText('Password'), 'nope');
    await userEvent.click(within(card).getByRole('button', { name: 'Sign in' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent(
      "That name and password didn't work. Try again.",
    );
    expect(screen.getByRole('dialog', { name: 'Signed out' })).toBeInTheDocument();
    expect(within(card).getByLabelText('Password')).toHaveValue('nope');
  });

  it('shows the signed-out copy after signing out from Admin, and keeps it through later 401s', async () => {
    let signedOut = false;
    installFetch((method, url) => {
      if (method === 'DELETE' && url === '/api/session') {
        signedOut = true;
        return respond(null, 204);
      }
      if (signedOut && url !== '/api/session') return respond(null, 401);
      return null;
    });
    renderApp('/admin/settings');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    const card = await screen.findByRole('dialog', { name: 'Signed out' });
    expect(card).toHaveTextContent('You’ve signed out of CineFilm. Sign in to come back.');
    await act(async () => {
      window.dispatchEvent(new CustomEvent('cinefilm:session-expired'));
    });
    expect(screen.getByRole('dialog', { name: 'Signed out' })).toHaveTextContent(
      'You’ve signed out of CineFilm.',
    );
  });

  it('shows the expired copy for a plain 401', async () => {
    installFetch((method, url) => (url === '/api/home' ? respond(null, 401) : null));
    renderApp('/');
    const card = await screen.findByRole('dialog', { name: 'Signed out' });
    expect(card).toHaveTextContent('while you were away');
  });
});
