// The ways from the player to its film's page: "Details", "Mark as watched" and the fade, one rule behind one latch.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { measureThroughput } from '../player/probe.js';
import { resetThroughputState } from '../player/throughput.js';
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

async function reachEnd(video) {
  video.currentTime = 9900;
  await act(async () => fireEvent.timeUpdate(video));
  return screen.findByRole('dialog', { name: 'Heat' });
}

describe('leaving the player for the film', () => {
  it('goes back to the film page the player was opened from', async () => {
    routes();
    renderApp('/films/1', { showLocation: true });
    await userEvent.click(await screen.findByRole('link', { name: /^Resume/ }));
    await ready();
    await userEvent.click(details());
    await filmHeading();
    expect(location()).toBe('/films/1');
  });

  it('goes back once however often Details is pressed while the report is being sent', async () => {
    const { fetchMock, release } = heldReport();
    renderApp('/films/1', { showLocation: true });
    await userEvent.click(await screen.findByRole('link', { name: /^Resume/ }));
    const video = await ready();
    video.currentTime = 4000;
    await act(async () => fireEvent.timeUpdate(video));
    await userEvent.click(details());
    await userEvent.click(details());
    expect(reportsSent(fetchMock)).toBe(1);
    await act(async () => release());
    await filmHeading();
    expect(location()).toBe('/films/1');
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

  it('does not open the film over wherever the viewer went while "Mark as watched" was sending', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    routes((method, url) =>
      url === '/api/editions/11/watched' ? gate.then(() => respond({})) : null,
    );
    renderApp('/films/1/play?edition=11', { showLocation: true });
    const dialog = await reachEnd(await ready());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as watched' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Back to library' }));
    await act(async () => release());
    expect(location()).toBe('/library');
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
});
