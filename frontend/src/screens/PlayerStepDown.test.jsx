// The step-down message in the player: when it shows, what "Keep" does, and everything that takes it away.
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { measureThroughput } from '../player/probe.js';
import { resetThroughputState } from '../player/throughput.js';
import { FakeHls } from '../test/fakeHls.js';
import { fixtures, installFetch, renderApp, respond } from '../test/mockApi.jsx';
import { checkedQuality } from '../test/playerPanel.js';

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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const LEVELS = [
  { height: 240, bitrate: 250000 },
  { height: 360, bitrate: 600000 },
  { height: 480, bitrate: 1000000 },
  { height: 720, bitrate: 2500000 },
  { height: 1080, bitrate: 24000000 },
];
const [, , P480, P720, ORIGINAL] = [0, 1, 2, 3, 4];

// Heat with every rung on offer but those in `without`.
function heat(without = []) {
  const film = structuredClone(fixtures.heat);
  film.preferences.quality = 'auto';
  for (const q of film.editions[0].qualities) q.available = !without.includes(q.id);
  return film;
}

// `hold` keeps every session request after the first unanswered until the returned `release` is called.
async function open({ film = heat(), startLevel = ORIGINAL, progress, hold = false, next } = {}) {
  let release;
  const released = new Promise((resolve) => {
    release = resolve;
  });
  const log = { qualities: [], preferences: [] };
  installFetch((method, url, init = {}) => {
    if (url === '/api/films/1') return respond(film);
    if (method === 'PUT' && url === '/api/films/1/preferences') {
      log.preferences.push(JSON.parse(init.body));
    }
    if (method === 'PUT' && url === '/api/editions/11/progress' && progress) return progress();
    if (method === 'POST' && url === '/api/editions/11/sessions') {
      log.qualities.push(JSON.parse(init.body).quality);
      const n = log.qualities.length;
      const answer = respond(
        {
          ...fixtures.session,
          sessionId: `s${n}`,
          masterUrl: `/api/sessions/s${n}/master.m3u8`,
          ...(n > 1 ? next : {}),
        },
        201,
      );
      return hold && n > 1 ? released.then(() => answer) : answer;
    }
    if (method === 'DELETE' && url.startsWith('/api/sessions/')) return respond(null, 204);
    return null;
  });
  renderApp('/films/1/play?edition=11');
  const video = await screen.findByTestId('player-video');
  await vi.waitFor(() => expect(FakeHls.instances).toHaveLength(1));
  await act(async () => FakeHls.last.manifest(LEVELS, startLevel));
  await act(async () => FakeHls.last.switchTo(startLevel));
  return { log, video, release };
}

const hlsEvent = (fn) => act(async () => fn());
const switchTo = (level) => hlsEvent(() => FakeHls.last.switchTo(level));
const message = () => screen.queryByTestId('step-down');
const keep = (name = 'Keep Original') => screen.getByRole('button', { name });
const player = () => screen.getByRole('region', { name: 'Video player' });
const announcement = () => screen.getByTestId('player-announcement');
const DROPPED_720 = 'The connection is slow, so the picture dropped to 720p to keep playing.';
// From here the 8 s are the test's to run.
const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
const advance = (ms) => act(() => vi.advanceTimersByTime(ms));

describe('an automatic step down', () => {
  it('shows the message and announces it from the region that was already there, without taking focus', async () => {
    await open();
    const region = announcement();
    expect(region).toBeEmptyDOMElement();
    expect(message()).not.toBeInTheDocument();

    await switchTo(P720);

    expect(message()).toHaveTextContent(DROPPED_720);
    expect(announcement()).toBe(region);
    expect(region).toHaveTextContent(DROPPED_720);
    expect(player()).toHaveFocus();
  });

  it('keeps the first rung left and names the latest after a second step down', async () => {
    await open();
    await switchTo(P720);
    await switchTo(P480);
    expect(message()).toHaveTextContent('dropped to 480p');
    expect(keep()).toBeInTheDocument();
  });

  it('goes after 8 s, with its announcement', async () => {
    await open();
    fakeClock();
    await switchTo(P720);
    advance(7999);
    expect(message()).toBeInTheDocument();
    advance(1);
    expect(message()).not.toBeInTheDocument();
    expect(announcement()).toBeEmptyDOMElement();
  });

  it('a step down after one has expired starts afresh from the rung just left', async () => {
    await open();
    fakeClock();
    await switchTo(P720);
    advance(8000);
    await switchTo(P480);
    expect(keep('Keep 720p')).toBeInTheDocument();
  });

  it('has no button when the rung left is not on offer', async () => {
    await open({ film: heat(['720p']), startLevel: P720 });
    await switchTo(P480);
    expect(message()).toHaveTextContent('dropped to 480p');
    expect(within(message()).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Keep', () => {
  it('does what choosing the quality in the panel does: a new session, remembered, focus on the player', async () => {
    const { log } = await open();
    await switchTo(P720);
    await userEvent.click(keep());

    expect(message()).not.toBeInTheDocument();
    expect(player()).toHaveFocus();
    await vi.waitFor(() => expect(log.qualities).toEqual(['auto', 'original']));
    expect(log.preferences).toEqual([{ quality: 'original' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Audio and subtitles' }));
    expect(await checkedQuality()).toMatch(/^Original/);
  });

  it('is reached by Tab and pressed with Enter, and the shortcuts work at once', async () => {
    const { video, log } = await open();
    await switchTo(P720);
    await userEvent.tab();
    expect(keep()).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(player()).toHaveFocus();
    await vi.waitFor(() => expect(log.qualities).toEqual(['auto', 'original']));
    const paused = video.paused;
    await userEvent.keyboard(' ');
    expect(video.paused).toBe(!paused);
  });
});

describe('what takes the message away', () => {
  async function shown(options) {
    const opened = await open(options);
    await switchTo(P720);
    expect(message()).toBeInTheDocument();
    return opened;
  }

  it('a step up, which keeps its toast; the focus inside returns to the player', async () => {
    await shown();
    act(() => keep().focus());
    await switchTo(ORIGINAL);
    expect(message()).not.toBeInTheDocument();
    expect(screen.getByText('Back to Original')).toBeInTheDocument();
    expect(player()).toHaveFocus();
  });

  it('a step down takes a step up’s toast away', async () => {
    await open({ startLevel: P480 });
    await switchTo(P720);
    await switchTo(P480);
    expect(screen.queryByText('Back to 720p')).not.toBeInTheDocument();
    expect(message()).toHaveTextContent('dropped to 480p');
  });

  it('a subtitle choice', async () => {
    await shown();
    await userEvent.keyboard('c');
    expect(message()).not.toBeInTheDocument();
  });

  it('opening the panel, and a step down while it is open shows nothing later', async () => {
    await shown();
    await userEvent.keyboard('q');
    expect(message()).not.toBeInTheDocument();
    await switchTo(P480);
    expect(message()).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(message()).not.toBeInTheDocument();
  });

  it('a lost connection', async () => {
    await shown();
    await hlsEvent(() =>
      FakeHls.last.error({ fatal: true, type: 'networkError', response: { code: 0 } }),
    );
    expect(screen.getByText('Reconnecting…')).toBeInTheDocument();
    expect(message()).not.toBeInTheDocument();
  });

  it('Admin’s stop', async () => {
    await shown();
    await hlsEvent(() =>
      FakeHls.last.error({ fatal: true, type: 'networkError', response: { code: 410 } }),
    );
    expect(screen.getByText('Playback was stopped from Admin.')).toBeInTheDocument();
    expect(message()).not.toBeInTheDocument();
  });

  it('a new source, as a restarted session brings', async () => {
    const { video } = await shown();
    await hlsEvent(() => fireEvent.emptied(video));
    expect(message()).not.toBeInTheDocument();
  });

  it('the end of the film', async () => {
    const { video } = await shown();
    await hlsEvent(() => fireEvent.ended(video));
    expect(screen.getByRole('dialog', { name: 'Heat' })).toBeInTheDocument();
    expect(message()).not.toBeInTheDocument();
  });

  it('leaving, before the last progress report has been answered', async () => {
    const { video } = await shown({ progress: () => new Promise(() => {}) });
    await hlsEvent(() => fireEvent.loadedMetadata(video));
    video.currentTime = 4000;
    await hlsEvent(() => fireEvent.timeUpdate(video));
    await switchTo(P480);
    expect(message()).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to Details' }));
    expect(message()).not.toBeInTheDocument();
  });

  it('the slow-connection card for the same step down: the card shows and the message doesn’t', async () => {
    await open();
    await hlsEvent(() =>
      FakeHls.last.fragLoaded({ loaded: 250_000, loading: { start: 0, first: 0, end: 1000 } }),
    );
    await switchTo(P480);
    const card = await screen.findByRole('dialog', { name: 'You’re on a slow connection' });
    expect(message()).not.toBeInTheDocument();
    expect(announcement()).toBeEmptyDOMElement();
    await userEvent.click(within(card).getByRole('button', { name: 'OK' }));
    expect(message()).not.toBeInTheDocument();
  });
});

describe('the words under the buffering mark after a new quality is chosen', () => {
  // A stall, on a film that has played: the mark shows after 400 ms.
  async function stalled(options) {
    const opened = await open({ ...options, hold: true });
    await hlsEvent(() => fireEvent.playing(opened.video));
    await hlsEvent(() => fireEvent.waiting(opened.video));
    return opened;
  }

  it('does not name the old rung: Original to 480p while the new session is awaited', async () => {
    const film = heat();
    film.preferences.quality = 'original';
    const { log } = await stalled({ film });
    expect(await screen.findByText('Loading at Original')).toBeInTheDocument();
    await userEvent.keyboard('q');
    await userEvent.click(screen.getByRole('menuitemradio', { name: /^480p/ }));
    await vi.waitFor(() => expect(log.qualities).toEqual(['original', '480p']));
    expect(screen.getByText('Loading')).toBeInTheDocument();
    expect(screen.queryByText(/Loading at/)).not.toBeInTheDocument();
  });

  it('does not name the old rung on the way to Auto, and names the new session’s once it arrives', async () => {
    const film = heat();
    film.preferences.quality = 'original';
    const { log, release } = await stalled({ film, next: { startRung: '720p' } });
    expect(await screen.findByText('Loading at Original')).toBeInTheDocument();
    await userEvent.keyboard('q');
    await userEvent.click(screen.getByRole('menuitemradio', { name: /^Auto/ }));
    await vi.waitFor(() => expect(log.qualities).toEqual(['original', 'auto']));
    expect(screen.getByText('Loading')).toBeInTheDocument();
    expect(screen.queryByText(/Loading at/)).not.toBeInTheDocument();
    await hlsEvent(() => release());
    expect(await screen.findByText('Loading at 720p')).toBeInTheDocument();
  });

  it('names Original when a pinned 720p falls back to direct play', async () => {
    const film = heat();
    film.preferences.quality = '720p';
    installFetch((method, url) => {
      if (url === '/api/films/1') return respond(film);
      if (method === 'POST' && url === '/api/editions/11/sessions') {
        return respond({ error: 'No encoder' }, 409);
      }
      return null;
    });
    renderApp('/films/1/play?edition=11');
    const video = await screen.findByTestId('player-video');
    await vi.waitFor(() => expect(video).toHaveAttribute('src', '/api/editions/11/stream'));
    await hlsEvent(() => fireEvent.playing(video));
    await hlsEvent(() => fireEvent.waiting(video));
    expect(await screen.findByText('Loading at Original')).toBeInTheDocument();
  });

  it('does not name 480p once "Keep Original" is pressed there', async () => {
    const { log } = await stalled();
    await switchTo(P480);
    expect(await screen.findByText('Loading at 480p')).toBeInTheDocument();
    await userEvent.click(keep());
    await vi.waitFor(() => expect(log.qualities).toEqual(['auto', 'original']));
    expect(screen.getByText('Loading')).toBeInTheDocument();
    expect(screen.queryByText(/Loading at/)).not.toBeInTheDocument();
  });
});
