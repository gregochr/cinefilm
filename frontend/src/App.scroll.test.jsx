// Scroll positions over the app's real routes, with the browser's own history and strict mode, as in main.jsx.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { BrowserRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App.jsx';
import { SCROLL_STORE_KEY } from './components/useScrollMemory.js';
import { OWNER } from './state/identity.js';
import { fakeScroll, navigationType } from './test/fakeScroll.js';
import { installFetch, respond } from './test/mockApi.jsx';

let page;
let go;
let unstub;
let scrolledTo;

function Probe() {
  go = useNavigate();
  const { pathname, search } = useLocation();
  return <p data-testid="location">{`${pathname}${search}`}</p>;
}

function load(type = 'navigate', { route, identity = { name: 'owner', role: OWNER } } = {}) {
  unstub = navigationType(type);
  installFetch(route);
  return render(
    <StrictMode>
      <BrowserRouter>
        <App initialIdentity={identity} />
        <Probe />
      </BrowserRouter>
    </StrictMode>,
  );
}

/** An address typed, or a link from elsewhere: an entry of its own, with no state. */
function open(path) {
  window.history.pushState(null, '', path);
  return load();
}

const at = (address) =>
  waitFor(() => expect(screen.getByTestId('location').textContent).toBe(address));
const move = (to, options) => act(async () => go(to, options));
const back = () => act(async () => window.history.back());
const scroll = (to) => act(async () => page.scroll(to));
const loaded = () => screen.findAllByRole('link', { name: /Heat/ });

beforeEach(() => {
  window.sessionStorage.clear();
  page = fakeScroll();
  scrolledTo = [];
  window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {
    scrolledTo.push(this.id);
  };
});
afterEach(() => {
  page.restore();
  unstub();
  delete window.HTMLElement.prototype.scrollIntoView;
  vi.unstubAllGlobals();
});

describe('scroll', () => {
  it('Home, the search sheet, a film at the top, then back where it was', async () => {
    open('/');
    await screen.findAllByRole('link', { name: 'Details' });
    await scroll(600);
    await move('/?search=1', { state: { searchFrom: true } });
    expect(page.y).toBe(600);
    await move('/films/1', { replace: true });
    await at('/films/1');
    expect(page.y).toBe(0);
    await back();
    await at('/');
    expect(page.y).toBe(600);
  });

  it('a search from the sheet starts at the top', async () => {
    open('/library');
    await loaded();
    await scroll(600);
    await userEvent.click(screen.getByRole('link', { name: 'Search' }));
    await userEvent.type(
      await screen.findByRole('combobox', { name: 'Search the library' }),
      'zz{Enter}',
    );
    await at('/library?q=zz');
    expect(page.y).toBe(0);
  });

  it('the Library with a filter changed, a film, then back', async () => {
    open('/library');
    await loaded();
    await scroll(500);
    await userEvent.click(screen.getByRole('button', { name: 'Watched' }));
    await at('/library?show=watched');
    expect(page.y).toBe(500);
    await move('/films/1');
    expect(page.y).toBe(0);
    await back();
    await at('/library?show=watched');
    expect(page.y).toBe(500);
  });

  it('keeps the place under the player', async () => {
    open('/films/1');
    await screen.findByRole('heading', { level: 1 });
    await scroll(350);
    await move('/films/1/play');
    expect(page.y).toBe(0);
    await back();
    await at('/films/1');
    expect(page.y).toBe(350);
  });

  it('restores after a reload', async () => {
    const view = open('/library');
    await loaded();
    await move('/library?sort=year', { replace: true });
    await scroll(450);
    view.unmount();
    unstub();
    page.drift(0);

    load('reload');
    await loaded();
    expect(page.y).toBe(450);
  });

  it('does not give the next person the last one’s place, after a sign-out and a reload', async () => {
    const view = open('/library');
    await loaded();
    await scroll(450);
    view.unmount();
    unstub();
    page.drift(0);

    let signedIn = false;
    load('reload', {
      identity: null,
      route: (method, url) => {
        if (method === 'POST' && url === '/api/session') {
          signedIn = true;
          return respond({ authenticated: true, name: 'friend', role: 'VIEWER' });
        }
        return signedIn ? null : respond({ authenticated: false }, 401);
      },
    });
    const card = await screen.findByRole('dialog', { name: 'Signed out' });
    await userEvent.type(within(card).getByLabelText('Name'), 'friend');
    await userEvent.type(within(card).getByLabelText('Password'), 'words');
    await userEvent.click(within(card).getByRole('button', { name: 'Sign in' }));
    await loaded();
    expect(page.y).toBe(0);
    const stored = JSON.parse(window.sessionStorage.getItem(SCROLL_STORE_KEY));
    expect(stored.holder).toBe('VIEWER:friend');
    expect(stored.positions.map((p) => p.y)).not.toContain(450);
  });

  it('saves nothing for a page that was left by a click while it was still being restored', async () => {
    let height = 5000;
    page.restore();
    page = fakeScroll(() => height);
    open('/');
    await screen.findAllByRole('link', { name: 'Details' });
    await scroll(2000);
    await move('/library');
    height = 800;
    await back();
    await at('/');
    const [details] = await screen.findAllByRole('link', { name: 'Details' });
    await userEvent.click(details);
    await at('/films/1');
    height = 5000;
    await back();
    await at('/');
    await waitFor(() => expect(page.y).toBe(2000));
  });

  it('starts at the top when the same address is typed again', async () => {
    const view = open('/library');
    await loaded();
    await scroll(300);
    view.unmount();
    unstub();
    page.drift(0);

    open('/library');
    await loaded();
    expect(page.y).toBe(0);
  });

  it('opened directly, `#scan` scrolls to its card; coming back to it does not', async () => {
    open('/admin/library#scan');
    await waitFor(() => expect(scrolledTo).toContain('scan'));
    await scroll(120);
    await move('/films/1');
    scrolledTo.length = 0;
    await back();
    await screen.findByRole('button', { name: 'Scan library now' });
    expect(page.y).toBe(120);
    expect(scrolledTo).not.toContain('scan');
  });
});
