// The back button over the app's real routes, with the browser's own history and strict mode, as in main.jsx.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { BrowserRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { OWNER } from './state/identity.js';
import { installFetch } from './test/mockApi.jsx';

afterEach(() => vi.unstubAllGlobals());

let go;
function Probe() {
  go = useNavigate();
  const { pathname, search } = useLocation();
  return <p data-testid="location">{`${pathname}${search}`}</p>;
}

function load() {
  installFetch();
  return render(
    <StrictMode>
      <BrowserRouter>
        <App initialIdentity={{ name: 'owner', role: OWNER }} />
        <Probe />
      </BrowserRouter>
    </StrictMode>,
  );
}

/** Opens the app as an address typed or a link from elsewhere does: an entry of its own, with no state. */
function open(path) {
  window.history.pushState(null, '', path);
  return load();
}

const at = (address) =>
  waitFor(() => expect(screen.getByTestId('location').textContent).toBe(address));
const move = async (to) => act(async () => go(to));
const browser = (direction) => act(async () => window.history[direction]());
const back = (label) =>
  screen.findByRole('button', { name: label === 'Back' ? 'Back' : `Back to ${label}` });
const noBack = () =>
  expect(screen.queryByRole('button', { name: /^Back/ })).not.toBeInTheDocument();
const pressBack = async (label) => userEvent.click(await back(label));
const heading = (name) => screen.findByRole('heading', { level: 1, name });

async function player() {
  const video = await screen.findByTestId('player-video');
  await waitFor(() => expect(video).toHaveAttribute('src'));
  await act(async () => fireEvent.loadedMetadata(video));
  await act(async () => fireEvent.timeUpdate(video));
  return video;
}

/** Home, the film, the player: the player open. */
async function playFromHome() {
  const view = open('/');
  noBack();
  const [details] = await screen.findAllByRole('link', { name: 'Details' });
  await userEvent.click(details);
  await back('Home');
  await userEvent.click(await screen.findByRole('link', { name: /^Resume/ }));
  return { view, video: await player() };
}

async function end(video) {
  video.currentTime = 9900;
  await act(async () => fireEvent.timeUpdate(video));
  return screen.findByRole('dialog', { name: 'Heat' });
}

describe('leaving the player, then back', () => {
  const thenHome = async () => {
    await at('/films/1');
    await pressBack('Home');
    await at('/');
    noBack();
  };

  it('after Details', async () => {
    await playFromHome();
    await pressBack('Details');
    await thenHome();
  });

  it('after "Mark as watched"', async () => {
    const { video } = await playFromHome();
    const dialog = await end(video);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as watched' }));
    await thenHome();
  });

  it('after the fade at the end of the film', async () => {
    vi.stubGlobal('matchMedia', (query) => ({
      matches: query.includes('reduce'),
      addEventListener() {},
      removeEventListener() {},
    }));
    const { video } = await playFromHome();
    const dialog = await end(video);
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Keep watching the credits' }),
    );
    await act(async () => fireEvent.ended(video));
    await thenHome();
  });
});

describe('the label and the screen it opens', () => {
  it('a film opened from a film reads "Back"', async () => {
    open('/films/1');
    await heading('Heat');
    await move('/films/6');
    await pressBack('Back');
    await at('/films/1');
  });

  it('a person from a film, and the film from the person', async () => {
    open('/films/1');
    await userEvent.click(await screen.findByRole('link', { name: 'Robert De Niro' }));
    await heading('Robert De Niro');
    await back('Back');
    await userEvent.click(screen.getByRole('link', { name: /^Heat/ }));
    await pressBack('De Niro');
    await at('/people/11');
    await pressBack('Back');
    await at('/films/1');
  });

  it('a collection by its name', async () => {
    open('/collections/1');
    await heading('Alien');
    await move('/films/1');
    await pressBack('Alien');
    await at('/collections/1');
  });

  it('Library, the search sheet, Enter, then back to the Library', async () => {
    open('/library');
    const tabs = await screen.findByRole('navigation', { name: 'Tabs' });
    await userEvent.click(within(tabs).getByRole('link', { name: 'Search' }));
    const sheet = await screen.findByRole('dialog', { name: 'Search' });
    await userEvent.type(within(sheet).getByRole('combobox'), 'heat{Enter}');
    await at('/library?q=heat');
    await pressBack('Library');
    await at('/library');
    noBack();
  });

  it('a filtered Library is one entry, gone back to with its filter', async () => {
    open('/');
    await move('/library');
    await move('/library?genre=Crime');
    await move({ search: '?genre=Crime&decade=1990' }, { replace: true });
    await act(async () => go('/library?genre=Drama', { replace: true }));
    await move('/films/1');
    await pressBack('Library');
    await at('/library?genre=Drama');
  });
});

describe('without a history', () => {
  it('an address opened directly goes to the Library in its place', async () => {
    open('/films/1');
    const before = window.history.length;
    await pressBack('Library');
    await at('/library');
    expect(window.history.length).toBe(before);
  });

  it('after a reload the label falls back, and never leads to the player', async () => {
    const { view } = await playFromHome();
    view.unmount();
    load();
    await player();
    await pressBack('Details');
    await at('/films/1');
    await pressBack('Library');
    await at('/library');
  });

  it('after a reload on the film page it falls back too', async () => {
    const view = open('/');
    await move('/films/1');
    await back('Home');
    view.unmount();
    load();
    await pressBack('Library');
    await at('/library');
  });
});

describe('the browser’s own buttons', () => {
  it('Back then Forward keep the label', async () => {
    open('/');
    await move('/films/1');
    await back('Home');
    await browser('back');
    await at('/');
    noBack();
    await browser('forward');
    await at('/films/1');
    await back('Home');
  });

  it('Back from the film page still reaches what was before it', async () => {
    await playFromHome();
    await pressBack('Details');
    await at('/films/1');
    await browser('back');
    await at('/');
  });
});

describe('Admin’s sub-pages', () => {
  it('go back to their section when it is behind', async () => {
    open('/admin/library');
    await move('/admin/library/credits');
    const before = window.history.length;
    await pressBack('Library');
    await at('/admin/library');
    noBack();
    expect(window.history.length).toBe(before);
  });

  it('open their section in their place when it is not', async () => {
    open('/admin/playback/journeys');
    await pressBack('Playback');
    await at('/admin/playback');
    noBack();
  });
});
