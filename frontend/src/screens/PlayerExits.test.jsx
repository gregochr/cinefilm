// The ways from the player to its film's page: "Details", "Mark as watched" and the fade, one rule behind one latch.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { BrowserRouter, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_TIMEOUT_MS } from '../api/timeout.js';
import App from '../App.jsx';
import { measureThroughput } from '../player/probe.js';
import { LEAVE_REPORT_CAP_MS } from './Player.jsx';
import { resetThroughputState } from '../player/throughput.js';
import { OWNER } from '../state/identity.js';
import { FakeHls } from '../test/fakeHls.js';
import { fixtures, installFetch, renderApp, respond } from '../test/mockApi.jsx';

vi.mock('hls.js/light', async () => ({ default: (await import('../test/fakeHls.js')).FakeHls }));
vi.mock('../player/probe.js', () => ({ measureThroughput: vi.fn() }));

beforeEach(() => {
  FakeHls.reset();
  window.MediaSource = class {};
  measureThroughput.mockReset().mockResolvedValue(null);
  sessionStorage.clear();
  resetThroughputState();
});
afterEach(() => {
  vi.useRealTimers();
  delete window.MediaSource;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const location = () => screen.getByTestId('location').textContent;
const details = () => screen.getByRole('button', { name: 'Back to Details' });
const filmHeading = () => screen.findByRole('heading', { level: 1, name: 'Heat' });

function routes(extra) {
  return installFetch((method, url, init) => {
    if (method === 'POST' && url === '/api/editions/11/sessions') {
      return respond(fixtures.session, 201);
    }
    return extra?.(method, url, init) ?? null;
  });
}

async function ready() {
  const video = await screen.findByTestId('player-video');
  await vi.waitFor(() => expect(FakeHls.instances).toHaveLength(1));
  await act(async () => fireEvent.loadedMetadata(video));
  await act(async () => fireEvent.timeUpdate(video));
  return video;
}

/** A report that lands only when `release` is called. */
function heldReport() {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const fetchMock = routes((method, url) =>
    url === '/api/editions/11/progress' ? gate.then(() => respond({})) : null,
  );
  return { fetchMock, release };
}

const reportsSent = (fetchMock) =>
  fetchMock.mock.calls.filter((c) => c[0] === '/api/editions/11/progress').length;

let go;
function Probe() {
  go = useNavigate();
  const { pathname, search } = useLocation();
  return (
    <>
      <p data-testid="location">{`${pathname}${search}`}</p>
      <p data-testid="navigation-type">{useNavigationType()}</p>
    </>
  );
}

/** Home, the film, the player, each a real browser entry, as in main.jsx. */
async function playInBrowser() {
  window.history.pushState(null, '', '/');
  render(
    <StrictMode>
      <BrowserRouter>
        <App initialIdentity={{ name: 'owner', role: OWNER }} />
        <Probe />
      </BrowserRouter>
    </StrictMode>,
  );
  await act(async () => go('/films/1'));
  await userEvent.click(await screen.findByRole('link', { name: /^Resume/ }));
  return ready();
}

async function reachEnd(video) {
  video.currentTime = 9900;
  await act(async () => fireEvent.timeUpdate(video));
  return screen.findByRole('dialog', { name: 'Heat' });
}

describe('leaving the player for the film', () => {
  it('goes back to the film page the player was opened from', async () => {
    routes();
    await playInBrowser();
    await userEvent.click(details());
    await waitFor(() => expect(location()).toBe('/films/1'));
    expect(screen.getByTestId('navigation-type')).toHaveTextContent('POP');
    await act(async () => window.history.back());
    await waitFor(() => expect(location()).toBe('/'));
  });

  it('goes back once however often Details is pressed while the report is being sent', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { fetchMock, release } = heldReport();
    const video = await playInBrowser();
    video.currentTime = 4000;
    await act(async () => fireEvent.timeUpdate(video));
    await userEvent.click(details());
    await userEvent.click(details());
    expect(reportsSent(fetchMock)).toBe(1);
    const steps = vi.spyOn(window.history, 'go');
    await act(async () => release());
    await waitFor(() => expect(location()).toBe('/films/1'));
    // Two steps asked for in one turn can land as one here, so the asking is counted.
    expect(steps.mock.calls).toEqual([[-1]]);
  });

  it('does not step back from where the browser has already gone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { release } = heldReport();
    const video = await playInBrowser();
    video.currentTime = 4000;
    await act(async () => fireEvent.timeUpdate(video));
    await userEvent.click(details());
    // The browser moves first; the router's render, which takes the player down, has not happened yet.
    window.history.pushState({ idx: 9, key: 'elsewhere' }, '', '/library');
    const back = vi.spyOn(window.history, 'go');
    await act(async () => release());
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(back).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/library');
  });

  it('"Back to library" drops a "Mark as watched" still being sent', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    routes((method, url) =>
      url === '/api/editions/11/watched' ? gate.then(() => respond({})) : null,
    );
    const dialog = await reachEnd(await playInBrowser());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as watched' }));
    const library = within(dialog).getByRole('button', { name: 'Back to library' });
    const back = vi.spyOn(window.history, 'go');
    // The answer lands in the same act as the press, so before React has taken the player down.
    await act(async () => {
      library.click();
      release();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(back).not.toHaveBeenCalled();
    expect(location()).toBe('/library');
  });

  it('asks for one step only when Details is pressed as "Mark as watched" leaves', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes();
    const dialog = await reachEnd(await playInBrowser());
    const button = details();
    // Held back, so the browser has been asked to move and has not: the player is still up.
    const steps = vi.spyOn(window.history, 'go').mockImplementation(() => {});
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as watched' }));
    await waitFor(() => expect(steps).toHaveBeenCalledTimes(1));
    await userEvent.click(button);
    await act(async () => vi.advanceTimersByTimeAsync(LEAVE_REPORT_CAP_MS + 100));
    expect(steps.mock.calls).toEqual([[-1]]);
  });

  it('lets Details leave while "Mark as watched" gets no answer, and drops the late one', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const fetchMock = routes((method, url) =>
      url === '/api/editions/11/watched' ? gate.then(() => respond({})) : null,
    );
    renderApp('/films/1/play?edition=11', { showLocation: true });
    const dialog = await reachEnd(await ready());
    const watched = within(dialog).getByRole('button', { name: 'Mark as watched' });
    await userEvent.click(watched);
    await userEvent.click(watched);
    expect(fetchMock.mock.calls.filter((c) => c[0] === '/api/editions/11/watched')).toHaveLength(1);
    await userEvent.click(details());
    await filmHeading();
    await act(async () => release());
    expect(location()).toBe('/films/1');
  });

  it('gives up on a "Mark as watched" with no answer, so it can be pressed again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = routes((method, url) =>
      url === '/api/editions/11/watched' ? new Promise(() => {}) : null,
    );
    renderApp('/films/1/play?edition=11', { showLocation: true });
    const dialog = await reachEnd(await ready());
    const watched = () => within(dialog).getByRole('button', { name: 'Mark as watched' });
    const sent = () => fetchMock.mock.calls.filter((c) => c[0] === '/api/editions/11/watched');
    await userEvent.click(watched());
    await act(async () => vi.advanceTimersByTimeAsync(ADMIN_TIMEOUT_MS + 100));
    await userEvent.click(watched());
    expect(sent()).toHaveLength(2);
    expect(location()).toBe('/films/1/play?edition=11');
  });

  it('stays after a failed "Mark as watched", and Details still leaves', async () => {
    routes((method, url) =>
      url === '/api/editions/11/watched' ? respond({ error: 'no' }, 500) : null,
    );
    renderApp('/films/1/play?edition=11', { showLocation: true });
    const video = await ready();
    const dialog = await reachEnd(video);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as watched' }));
    expect(location()).toBe('/films/1/play?edition=11');
    await userEvent.click(details());
    await filmHeading();
    expect(location()).toBe('/films/1');
  });

  it('"Play again" lets go of a leave still under way', async () => {
    const { release } = heldReport();
    renderApp('/films/1/play?edition=11', { showLocation: true });
    const video = await ready();
    video.currentTime = 4000;
    await act(async () => fireEvent.timeUpdate(video));
    await userEvent.click(details());
    await act(async () =>
      FakeHls.last.error({ fatal: true, type: 'networkError', response: { code: 410 } }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Play again' }));
    await act(async () => release());
    expect(location()).toBe('/films/1/play?edition=11');
    await userEvent.click(details());
    await waitFor(() => expect(location()).toBe('/films/1'));
  });

  describe('before there is a player', () => {
    const failing = () =>
      routes((method, url) => (url === '/api/films/1' ? respond(null, 500) : null));

    it('has Details while the film loads', async () => {
      routes((method, url) => (url === '/api/films/1' ? new Promise(() => {}) : null));
      renderApp('/films/1/play', { showLocation: true });
      expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
      await userEvent.click(details());
      expect(location()).toBe('/films/1');
      expect(screen.queryByTestId('player-video')).not.toBeInTheDocument();
    });

    it('has Details when the film does not load, taking the player’s place', async () => {
      failing();
      renderApp('/films/1/play', { showLocation: true });
      await screen.findByRole('button', { name: 'Try again' });
      await userEvent.click(details());
      expect(location()).toBe('/films/1');
    });

    it('goes back to the film page when the player came from it', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      failing();
      window.history.pushState(null, '', '/');
      render(
        <BrowserRouter>
          <App initialIdentity={{ name: 'owner', role: OWNER }} />
          <Probe />
        </BrowserRouter>,
      );
      await act(async () => go('/films/1'));
      await act(async () => go('/films/1/play'));
      await screen.findByRole('button', { name: 'Back to Details' });
      const steps = vi.spyOn(window.history, 'go');
      // Two presses before the screen can change. A double click would not do: the button itself drops the second.
      const button = details();
      await act(async () => {
        button.click();
        button.click();
      });
      await waitFor(() => expect(location()).toBe('/films/1'));
      expect(steps.mock.calls).toEqual([[-1]]);
    });
  });
});
