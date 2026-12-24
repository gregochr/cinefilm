import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { announceSignedOut } from './api/client.js';
import { fixtures, installFetch, owner, renderApp, respond } from './test/mockApi.jsx';
import { installStorage } from './test/storage.js';

afterEach(() => vi.unstubAllGlobals());

const friend = { authenticated: true, name: 'friend', role: 'VIEWER' };
const VIEWING = { name: 'friend', role: 'VIEWER' };

const serveViewer = (route = () => null) =>
  installFetch((method, url, init) => {
    if (url === '/api/session' && method === 'GET') return respond(friend);
    return route(method, url, init);
  });

const adminCalls = (fetchMock) =>
  fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/admin'));

describe('a viewer and Admin', () => {
  it.each([
    '/admin',
    '/admin/subtitles',
    '/admin/library',
    '/admin/library/credits',
    '/admin/christmas',
    '/admin/playback',
    '/admin/playback/journeys',
    '/admin/settings',
  ])('finds nothing at %s and asks Admin nothing', async (path) => {
    const fetchMock = serveViewer();
    renderApp(path, { identity: null });
    expect(await screen.findByRole('heading', { name: 'Nothing here' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
    // The header and tab bar stay, on a phone too: Admin's bare layout is the owner's.
    expect(screen.getByTestId('app')).not.toHaveClass('app--bare-phone');
    expect(adminCalls(fetchMock)).toEqual([]);
  });

  it('waits to be told who it is before showing or asking anything of Admin', async () => {
    let answer;
    const fetchMock = installFetch((method, url) =>
      url === '/api/session' ? new Promise((resolve) => (answer = resolve)) : null,
    );
    renderApp('/admin', { identity: null });
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Nothing here' })).not.toBeInTheDocument();
    expect(adminCalls(fetchMock)).toEqual([]);
    await act(async () => answer(respond(owner)));
    expect(await screen.findByRole('heading', { level: 1, name: 'To do' })).toBeInTheDocument();
  });

  it('is offered nothing on a film page that calls Admin', async () => {
    const fetchMock = serveViewer();
    renderApp('/films/1', { identity: null });
    await screen.findByRole('heading', { level: 1, name: 'Heat' });
    expect(screen.queryByRole('button', { name: 'Edit editions…' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /subtitle/i })).not.toBeInTheDocument();
    expect(adminCalls(fetchMock)).toEqual([]);
  });

  it('has no way into Admin from a film with no subtitles', async () => {
    const film = structuredClone(fixtures.heat);
    film.editions.forEach((edition) => (edition.subtitleStreams = []));
    serveViewer((method, url) => (url === '/api/films/1' ? respond(film) : null));
    renderApp('/films/1', { identity: VIEWING });
    expect(await screen.findByText('None for this film')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Find subtitles in Admin' })).not.toBeInTheDocument();
  });

  it('leaves the owner all of it', async () => {
    installFetch();
    renderApp('/films/1');
    await screen.findByRole('heading', { level: 1, name: 'Heat' });
    expect(screen.getByRole('button', { name: 'Edit editions…' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /subtitle/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Admin' })).toBeInTheDocument();
  });
});

describe('someone else signing in in the same tab', () => {
  async function signInOnCard(name) {
    const card = await screen.findByRole('dialog', { name: 'Signed out' });
    await userEvent.type(within(card).getByLabelText('Name'), name);
    await userEvent.type(within(card).getByLabelText('Password'), 'words');
    await userEvent.click(within(card).getByRole('button', { name: 'Sign in' }));
  }

  it('starts from Home, with none of the person before left on screen', async () => {
    installStorage();
    const fetchMock = installFetch((method) => (method === 'POST' ? respond(friend) : null));
    renderApp('/films/1', { showLocation: true });
    await screen.findByRole('heading', { level: 1, name: 'Heat' });
    act(() => announceSignedOut());
    await signInOnCard('friend');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/));
    await screen.findByRole('region', { name: 'Resume Heat' });
    expect(screen.queryByRole('switch', { name: 'Dim the lights' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
    // Home was read again for them.
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/home')).toHaveLength(1);
  });

  it('writes no position of the person before when their film was playing', async () => {
    installStorage();
    const fetchMock = installFetch((method, url) =>
      method === 'POST' && url === '/api/session' ? respond(friend) : null,
    );
    renderApp('/films/1/play?edition=11', { showLocation: true });
    const video = await screen.findByTestId('player-video');
    await waitFor(() => expect(video).toHaveAttribute('src'));
    fireEvent.loadedMetadata(video);
    video.currentTime = 900;
    fireEvent.timeUpdate(video);
    act(() => announceSignedOut());
    const before = fetchMock.mock.calls.length;
    await signInOnCard('friend');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/));
    await screen.findByRole('region', { name: 'Resume Heat' });
    const after = fetchMock.mock.calls.slice(before);
    expect(after.filter(([url]) => /\/progress$|playback-health/.test(url))).toEqual([]);
  });
});
