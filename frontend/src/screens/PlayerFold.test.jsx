// The player on a screen folded like a laptop (iphone-duo-plan.md, S3b). The one thing that must not break is
// playback: the same <video>, the same stream and no seek across any fold.
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_EXPIRED_EVENT } from '../api/client.js';
import { measureThroughput } from '../player/probe.js';
import { resetThroughputState } from '../player/throughput.js';
import { FakeHls } from '../test/fakeHls.js';
import { BOOK, LAPTOP, installFold } from '../test/fakeFold.js';
import { fixtures, installFetch, renderApp, respond } from '../test/mockApi.jsx';

vi.mock('hls.js/light', async () => ({ default: (await import('../test/fakeHls.js')).FakeHls }));
vi.mock('../player/probe.js', () => ({ measureThroughput: vi.fn() }));
// Whether the network question is due; how it comes to be is PlayerEnvironment.test.jsx's.
const network = vi.hoisted(() => ({ question: null }));
vi.mock('../player/useEnvironment.js', () => ({
  useEnvironment: () => ({
    environment: 'unknown',
    operator: null,
    latencyMs: null,
    question: network.question,
    answer: () => false,
    dismiss: () => {},
  }),
}));

const LEVELS = [
  { height: 240, bitrate: 250000 },
  { height: 360, bitrate: 600000 },
  { height: 480, bitrate: 1000000 },
  { height: 720, bitrate: 2500000 },
  { height: 1080, bitrate: 24000000 },
];
const SLOW_SEGMENT = { loaded: 250_000, loading: { start: 0, first: 0, end: 1000 } };
const FLAT = [{ x: 0, y: 0, width: 669, height: 867 }];

let fold;
beforeEach(() => {
  FakeHls.reset();
  window.MediaSource = class {};
  measureThroughput.mockReset().mockResolvedValue(null);
  sessionStorage.clear();
  resetThroughputState();
  network.question = null;
  fold = installFold({ segments: FLAT });
});
afterEach(() => {
  vi.useRealTimers();
  delete window.MediaSource;
  delete document.fullscreenElement;
  delete document.exitFullscreen;
  fold.restore();
});

const turn = (segments) =>
  act(async () => {
    fold.segments = segments;
    fold.resize();
  });
const foldUp = () => turn(LAPTOP);
const openFlat = () => turn(FLAT);
const media = (fn) => act(async () => fn());

// `gate` holds back the session requests made while `log.gate` is it; `until` returns before there is a stream.
// `refuse` turns down the session requests made while `log.refuse` is set, so the film direct-plays.
async function open({ gate, refuse, until } = {}) {
  const film = structuredClone(fixtures.heat);
  film.preferences.quality = 'auto';
  for (const q of film.editions[0].qualities) q.available = true;
  const log = { posted: 0, deleted: 0, asked: [], gate, refuse };
  installFetch((method, url, init) => {
    if (url === '/api/films/1') return respond(film);
    if (method === 'POST' && url === '/api/editions/11/sessions') {
      log.posted += 1;
      log.asked.push(JSON.parse(init.body).audioStreamId);
      if (log.refuse) return respond({}, 422);
      const id = `s${log.posted}`;
      const made = () =>
        respond(
          { ...fixtures.session, sessionId: id, masterUrl: `/api/sessions/${id}/master.m3u8` },
          201,
        );
      return log.gate ? log.gate.then(made) : made();
    }
    if (method === 'DELETE' && url.startsWith('/api/sessions/')) {
      log.deleted += 1;
      return respond(null, 204);
    }
    return null;
  });
  renderApp('/films/1/play?edition=11');
  const video = await screen.findByTestId('player-video');
  if (until) {
    await vi.waitFor(() => until(log));
    return { log, video };
  }
  await vi.waitFor(() => expect(FakeHls.instances).toHaveLength(1));
  await media(() => FakeHls.last.manifest(LEVELS, 4));
  await media(() => FakeHls.last.switchTo(4));
  return { log, video, hls: FakeHls.last };
}

/** The film playing: metadata, the resume seek, the first frame. */
async function play(video) {
  await media(() => fireEvent.loadedMetadata(video));
  await media(() => fireEvent.timeUpdate(video));
  await media(() => fireEvent.play(video));
  await media(() => fireEvent.playing(video));
}

async function playingFolded() {
  const player = await open();
  await play(player.video);
  await foldUp();
  return player;
}

/** The network question falls due while the film is up. */
function ask() {
  network.question = { operator: 'AS64500 Example Rail' };
  return media(() => fireEvent.play(screen.getByTestId('player-video')));
}

/** The film direct-playing: the first session was refused. */
async function openDirect() {
  const player = await open({
    refuse: true,
    until: () =>
      expect(screen.getByTestId('player-video')).toHaveAttribute('src', '/api/editions/11/stream'),
  });
  player.log.refuse = false;
  return player;
}

const button = (name) => screen.getByRole('button', { name });
const row = (name) => screen.getByRole('group', { name });
const current = (name) => within(row(name)).getByRole('button', { pressed: true });
const region = () => screen.getByRole('region', { name: 'Video player' });
const panelMenu = () => screen.queryByRole('menu', { name: 'Audio' });
const audioButton = () => screen.queryByRole('button', { name: 'Audio and subtitles' });

/** Everything a fold must leave alone, watched from now on. */
function watch({ log, video, hls }) {
  const tracks = screen.getAllByTestId('subtitle-track');
  const spies = ['load', 'pause', 'play'].map((method) => vi.spyOn(video, method));
  const seeks = vi.fn();
  let at = video.currentTime;
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => at,
    set: (value) => {
      seeks(value);
      at = value;
    },
  });
  const counts = () => [
    log.posted,
    log.deleted,
    FakeHls.instances.length,
    hls.destroy.mock.calls.length,
    hls.loadSource.mock.calls.length,
  ];
  const before = counts();
  const source = video.getAttribute('src');
  return () => {
    expect(screen.getByTestId('player-video')).toBe(video);
    screen.getAllByTestId('subtitle-track').forEach((track, i) => expect(track).toBe(tracks[i]));
    for (const spy of [...spies, seeks]) expect(spy).not.toHaveBeenCalled();
    expect(video.getAttribute('src')).toBe(source);
    expect(counts()).toEqual(before);
  };
}

describe('playback across a fold', () => {
  it.each([
    ['playing', ({ video }) => play(video)],
    ['still loading', () => {}],
    [
      'reconnecting',
      async ({ video, hls }) => {
        await play(video);
        await media(() => hls.error({ fatal: true, type: 'networkError' }));
      },
    ],
    [
      'folded and opened several times over',
      async ({ video }) => {
        await play(video);
        for (let i = 0; i < 4; i += 1) {
          await foldUp();
          await openFlat();
        }
      },
    ],
    [
      'with the panel open',
      async ({ video }) => {
        await play(video);
        await userEvent.click(audioButton());
      },
    ],
  ])('%s: the same video and stream, no load and no seek', async (_, arrange) => {
    const player = await open();
    await arrange(player);
    const untouched = watch(player);
    await foldUp();
    expect(row('Quality')).toBeInTheDocument();
    expect(audioButton()).not.toBeInTheDocument();
    untouched();
    await openFlat();
    expect(audioButton()).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Quality' })).not.toBeInTheDocument();
    untouched();
    // Like a book is not like a laptop: the bars stay.
    await turn(BOOK);
    expect(audioButton()).toBeInTheDocument();
    untouched();
  });

  it.each([
    [
      'the toast',
      () => userEvent.keyboard('c'),
      () => expect(screen.getByText(/^Subtitles:/)).toBeInTheDocument(),
    ],
    [
      'the step-down message',
      () => media(() => FakeHls.last.switchTo(3)),
      () => expect(screen.getByTestId('step-down')).toBeInTheDocument(),
    ],
    [
      'the credits being kept',
      async () => {
        screen.getByRole('slider', { name: 'Seek' }).focus();
        await userEvent.keyboard('{End}');
        await userEvent.click(button('Keep watching the credits'));
      },
      () => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    ],
  ])('keeps %s across a fold and back', async (_, arrange, check) => {
    const { video } = await open();
    await play(video);
    await arrange();
    check();
    await foldUp();
    check();
    await openFlat();
    check();
  });
});

describe('the desk', () => {
  it('drives the same playback: skip, pause and the surface', async () => {
    const { video } = await playingFolded();
    const pause = vi.spyOn(video, 'pause');
    Object.defineProperty(video, 'paused', { configurable: true, value: false });
    const at = video.currentTime;
    await userEvent.click(button('Forward 10 seconds'));
    expect(video.currentTime).toBeCloseTo(at + 10);
    await userEvent.click(button('Back 10 seconds'));
    await userEvent.click(button('Back 10 seconds'));
    expect(video.currentTime).toBeCloseTo(at - 10);
    // The surface and the desk's button are both named for it.
    for (const control of screen.getAllByRole('button', { name: 'Pause' })) {
      await userEvent.click(control);
    }
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it('never hides while folded; opening flat shows the bars for the usual 3 seconds', async () => {
    const { video } = await open();
    await foldUp();
    vi.useFakeTimers();
    await play(video);
    await media(() => vi.advanceTimersByTime(10_000));
    expect(region()).not.toHaveClass('player--hidden');
    await openFlat();
    await media(() => vi.advanceTimersByTime(2900));
    expect(region()).not.toHaveClass('player--hidden');
    await media(() => vi.advanceTimersByTime(200));
    expect(region()).toHaveClass('player--hidden');
    // Folding while they are hidden brings the controls straight back.
    await foldUp();
    expect(region()).not.toHaveClass('player--hidden');
  });

  it('says Preparing beside the title, and nothing lies over the picture', async () => {
    await open();
    await foldUp();
    expect(await screen.findByText('Preparing')).toHaveAttribute('role', 'status');
    expect(screen.getAllByText('Preparing')).toHaveLength(1);
  });

  it('a short stall shows no words, a longer one does and they go when the film plays', async () => {
    const { video } = await playingFolded();
    vi.useFakeTimers();
    await media(() => fireEvent.waiting(video));
    await media(() => vi.advanceTimersByTime(399));
    expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
    await media(() => vi.advanceTimersByTime(1));
    expect(screen.getByText(/Loading/)).toHaveAttribute('role', 'status');
    await media(() => fireEvent.playing(video));
    expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
  });

  it('opening flat during a stall shows the mark at once, without a second wait', async () => {
    const { video } = await playingFolded();
    vi.useFakeTimers();
    await media(() => fireEvent.waiting(video));
    await media(() => vi.advanceTimersByTime(400));
    await openFlat();
    await media(() => vi.advanceTimersByTime(1));
    expect(screen.getAllByText(/Loading/)).toHaveLength(1);
  });

  it('says Reconnecting at once while the connection is down', async () => {
    const { hls } = await playingFolded();
    vi.useFakeTimers();
    await media(() => hls.error({ fatal: true, type: 'networkError' }));
    expect(screen.getByText('Reconnecting…')).toHaveAttribute('role', 'status');
    expect(screen.getAllByText('Reconnecting…')).toHaveLength(1);
  });

  it('shows the end card and the toast, and keeps the desk', async () => {
    await playingFolded();
    await userEvent.click(within(row('Subtitles')).getByRole('button', { name: /^Off/ }));
    expect(screen.getByText('Subtitles: Off')).toBeInTheDocument();
    screen.getByRole('slider', { name: 'Seek' }).focus();
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('dialog', { name: 'Heat' })).toBeInTheDocument();
    // Out of reach under the opaque card, and back once it is dismissed.
    expect(screen.getByTestId('player-desk')).toHaveAttribute('inert');
    await userEvent.click(button('Keep watching the credits'));
    expect(screen.getByTestId('player-desk')).not.toHaveAttribute('inert');
  });

  it('a stop from Admin shows its card, and the qualities stay put', async () => {
    const { hls, log } = await playingFolded();
    await media(() => hls.error({ fatal: true, type: 'networkError', response: { code: 410 } }));
    expect(button('Play again')).toHaveFocus();
    const original = within(row('Quality')).getByRole('button', { name: /^Original/ });
    expect(original).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(original);
    expect(current('Quality')).toHaveAccessibleName(/^Auto/);
    expect(log.posted).toBe(1);
  });

  it.each([
    ['F', () => userEvent.keyboard('f')],
    // The first of the two named "Play" is the tap surface.
    [
      'a double tap of the picture',
      () => userEvent.dblClick(screen.getAllByRole('button', { name: 'Play' })[0]),
    ],
  ])('%s never puts the container in fullscreen', async (_, ask) => {
    await open();
    await foldUp();
    const full = vi.fn().mockResolvedValue();
    region().requestFullscreen = full;
    region().focus();
    await ask();
    expect(full).not.toHaveBeenCalled();
  });

  it('F on iPhone still hands the video to Safari’s fullscreen', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    const { video } = await open();
    await foldUp();
    video.webkitEnterFullscreen = vi.fn();
    region().focus();
    await userEvent.keyboard('f');
    expect(video.webkitEnterFullscreen).toHaveBeenCalledTimes(1);
  });
});

describe('fullscreen across a fold', () => {
  const inFullscreen = (element) =>
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => element,
    });

  it('folding leaves the container’s fullscreen, which hides the controls, and playback goes on', async () => {
    const player = await open();
    await play(player.video);
    inFullscreen(region());
    document.exitFullscreen = vi.fn();
    const untouched = watch(player);
    await foldUp();
    expect(document.exitFullscreen).toHaveBeenCalledTimes(1);
    untouched();
  });

  it('a fullscreen that arrives once folded is left too', async () => {
    await open();
    await foldUp();
    document.exitFullscreen = vi.fn();
    inFullscreen(region());
    await media(() => fireEvent(document, new Event('fullscreenchange')));
    expect(document.exitFullscreen).toHaveBeenCalledTimes(1);
  });

  it('flat, a fullscreen that arrives is left alone', async () => {
    await open();
    document.exitFullscreen = vi.fn();
    inFullscreen(region());
    await media(() => fireEvent(document, new Event('fullscreenchange')));
    expect(document.exitFullscreen).not.toHaveBeenCalled();
  });

  it('folding leaves the video’s own fullscreen alone', async () => {
    const { video } = await open();
    inFullscreen(video);
    document.exitFullscreen = vi.fn();
    await foldUp();
    expect(document.exitFullscreen).not.toHaveBeenCalled();
  });
});

describe('the audio track', () => {
  const PLAYING = /^English 5\.1/;
  const OTHER = /^Commentary/;
  const pill = (name) => within(row('Audio')).getByRole('button', { name });
  const held = () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    return { gate, release };
  };

  it.each([
    ['on the desk', foldUp, () => pill(PLAYING)],
    [
      'in the panel',
      () => userEvent.click(audioButton()),
      () => screen.getByRole('menuitemradio', { name: PLAYING }),
    ],
  ])('tapped %s, the track playing restarts nothing', async (_, raise, control) => {
    const player = await open();
    await play(player.video);
    await raise();
    const untouched = watch(player);
    await userEvent.click(control());
    untouched();
  });

  it('a new track makes one session, however often it is tapped while that loads', async () => {
    const { log } = await open();
    await foldUp();
    log.gate = held().gate;
    await userEvent.click(pill(OTHER));
    await vi.waitFor(() => expect(log.posted).toBe(2));
    await userEvent.click(pill(OTHER));
    expect(log.asked).toEqual([111, 112]);
    // Back to the first: the session on its way is for the other track.
    await userEvent.click(pill(PLAYING));
    await vi.waitFor(() => expect(log.asked).toEqual([111, 112, 111]));
  });

  it('tapped while the first session loads, a new track replaces it and the film still starts', async () => {
    const { gate, release } = held();
    const { log, video } = await open({ gate, until: (l) => expect(l.posted).toBe(1) });
    await foldUp();
    await userEvent.click(pill(PLAYING));
    expect(log.posted).toBe(1);
    await userEvent.click(pill(OTHER));
    await vi.waitFor(() => expect(log.asked).toEqual([111, 112]));
    await media(release);
    await vi.waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    expect(log.deleted).toBe(1);
    const start = vi.spyOn(video, 'play').mockResolvedValue();
    await media(() => fireEvent.loadedMetadata(video));
    expect(start).toHaveBeenCalled();
  });

  it('tapped while direct play asks for a quality, is the track of the session that plays', async () => {
    const { log } = await openDirect();
    await foldUp();
    log.gate = held().gate;
    await userEvent.click(within(row('Quality')).getByRole('button', { name: /^720p/ }));
    await vi.waitFor(() => expect(log.asked).toEqual([111, 111]));
    await userEvent.click(pill(OTHER));
    await vi.waitFor(() => expect(log.asked).toEqual([111, 111, 112]));
  });

  it('tapped in settled direct play, asks for no session', async () => {
    const { log } = await openDirect();
    await foldUp();
    await userEvent.click(pill(OTHER));
    expect(log.posted).toBe(1);
  });

  it('tapped under the stopped card, asks for no session', async () => {
    const { log, video, hls } = await open();
    await play(video);
    await media(() => hls.error({ fatal: true, type: 'networkError', response: { code: 410 } }));
    await userEvent.click(audioButton());
    await userEvent.click(screen.getByRole('menuitemradio', { name: OTHER }));
    expect(log.posted).toBe(1);
  });

  it('a film paused in direct play stays paused after a quality change', async () => {
    const { video } = await openDirect();
    const start = vi.spyOn(video, 'play').mockResolvedValue();
    await media(() => fireEvent.loadedMetadata(video));
    start.mockClear();
    await foldUp();
    await userEvent.click(within(row('Quality')).getByRole('button', { name: /^720p/ }));
    await vi.waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    await media(() => fireEvent.loadedMetadata(video));
    expect(start).not.toHaveBeenCalled();
  });

  it('chosen during a speed probe, is asked for by the one session that follows it', async () => {
    const { log } = await open();
    await foldUp();
    const quality = (name) => within(row('Quality')).getByRole('button', { name });
    await userEvent.click(quality(/^360p/));
    await vi.waitFor(() => expect(log.posted).toBe(2));
    // Back to Auto with no speed known: the link is probed before anything is asked for.
    const { gate, release } = held();
    measureThroughput.mockClear().mockReturnValue(gate);
    await userEvent.click(quality(/^Auto/));
    await userEvent.click(pill(OTHER));
    await media(() => release(null));
    await vi.waitFor(() => expect(log.asked).toEqual([111, 111, 112]));
    expect(measureThroughput).toHaveBeenCalledTimes(1);
  });
});

describe('a muted film', () => {
  const unmute = () => screen.queryByRole('button', { name: 'Unmute' });

  it('has Unmute on the desk only while muted, and leaves focus on Play once it has gone', async () => {
    const { video } = await open();
    await foldUp();
    expect(unmute()).not.toBeInTheDocument();
    await openFlat();
    await userEvent.click(button('Mute'));
    await foldUp();
    await userEvent.click(unmute());
    expect(video.muted).toBe(false);
    expect(unmute()).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Play' })[1]).toHaveFocus();
  });

  it('comes back at the volume it had', async () => {
    const { video } = await open();
    fireEvent.change(screen.getByLabelText('Volume'), { target: { value: '0.5' } });
    await userEvent.click(button('Mute'));
    await foldUp();
    await userEvent.click(unmute());
    expect(video.volume).toBe(0.5);
  });

  it('unmuted by a key, leaves focus where it was', async () => {
    await open();
    await userEvent.click(button('Mute'));
    await foldUp();
    const seek = screen.getByRole('slider', { name: 'Seek' });
    seek.focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(unmute()).not.toBeInTheDocument();
    expect(seek).toHaveFocus();
  });

  it('keeps focus on Unmute across a fold and back', async () => {
    await open();
    await userEvent.click(button('Mute'));
    button('Unmute').focus();
    await foldUp();
    expect(button('Unmute')).toHaveFocus();
    await openFlat();
    expect(button('Unmute')).toHaveFocus();
  });

  it('turned all the way down by the keys, comes back at full volume', async () => {
    const { video } = await open();
    await foldUp();
    region().focus();
    await userEvent.keyboard('{ArrowDown>20/}');
    await userEvent.click(unmute());
    expect(video.volume).toBe(1);
  });
});

describe('Escape on the end card', () => {
  it.each([
    ['flat', openFlat],
    ['folded', foldUp],
  ])('closes it and gives the player the focus, %s', async (_, pose) => {
    await open();
    await pose();
    screen.getByRole('slider', { name: 'Seek' }).focus();
    await userEvent.keyboard('{End}');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Heat' })).not.toBeInTheDocument();
    expect(region()).toHaveFocus();
  });
});

describe('no panel when folded', () => {
  it.each([
    ['opened at A', () => userEvent.keyboard('a'), 'Audio'],
    ['opened at Q', () => userEvent.keyboard('q'), 'Quality'],
    [
      'with the focus moved to the subtitles',
      async () => {
        await userEvent.click(audioButton());
        const subtitles = screen.getByRole('menu', { name: 'Subtitles' });
        within(subtitles).getAllByRole('menuitemradio')[0].focus();
      },
      'Subtitles',
    ],
    [
      'opened at Q, the focus dropped to the page',
      async () => {
        await userEvent.keyboard('q');
        region().focus();
        region().blur();
      },
      'Quality',
    ],
  ])('folding with the panel %s closes it, onto that row', async (_, raise, name) => {
    await open();
    await raise();
    expect(panelMenu()).toBeInTheDocument();
    await foldUp();
    expect(panelMenu()).not.toBeInTheDocument();
    expect(current(name)).toHaveFocus();
    await openFlat();
    expect(panelMenu()).not.toBeInTheDocument();
  });

  it('A and Q only move focus to their row, a request that opening flat forgets', async () => {
    await open();
    await foldUp();
    await userEvent.keyboard('q');
    expect(current('Quality')).toHaveFocus();
    await userEvent.keyboard('a');
    expect(current('Audio')).toHaveFocus();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await openFlat();
    region().focus();
    await foldUp();
    expect(region()).toHaveFocus();
  });

  it('the slow card’s Choose quality moves to the row, and the card goes', async () => {
    await open();
    await foldUp();
    await CARDS[2][1]();
    const card = await screen.findByRole('dialog', { name: 'You’re on a slow connection' });
    await userEvent.click(within(card).getByRole('button', { name: 'Choose quality' }));
    expect(card).not.toBeInTheDocument();
    expect(current('Quality')).toHaveFocus();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

// Each card, how it is brought up, and a control of its own.
const CARDS = [
  [
    'the sign-in card',
    () => media(() => window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT))),
    () => screen.getByLabelText('Password'),
  ],
  [
    'the stopped card',
    () =>
      media(() =>
        FakeHls.last.error({ fatal: true, type: 'networkError', response: { code: 410 } }),
      ),
    () => button('Play again'),
  ],
  [
    'the slow-connection card',
    async () => {
      await media(() => FakeHls.last.fragLoaded(SLOW_SEGMENT));
      await media(() => FakeHls.last.switchTo(2));
    },
    () => button('OK'),
  ],
  [
    'the end card',
    async () => {
      screen.getByRole('slider', { name: 'Seek' }).focus();
      await userEvent.keyboard('{End}');
    },
    () => button('Mark as watched'),
  ],
];

describe('a card and the desk', () => {
  it.each(CARDS)('folding with the panel open leaves focus on %s', async (_, raise, control) => {
    await open();
    await userEvent.click(audioButton());
    await raise();
    // The stop closes the panel; it can be opened again under its card.
    if (!panelMenu()) await userEvent.click(audioButton());
    control().focus();
    await foldUp();
    expect(control()).toHaveFocus();
    expect(panelMenu()).not.toBeInTheDocument();
  });

  // Not the sign-in card: it is modal, and keys pressed in it are its own.
  it.each(CARDS.slice(1))('A and Q do nothing under %s', async (_, raise, control) => {
    await open();
    await foldUp();
    await raise();
    control().focus();
    await userEvent.keyboard('qa');
    expect(control()).toHaveFocus();
  });

  it('folding with the panel open while the question is due does not end under it', async () => {
    network.question = { operator: 'AS64500 Example Rail' };
    await open();
    await userEvent.click(audioButton());
    await foldUp();
    expect(screen.getByRole('group', { name: 'Where are you watching?' })).toBeInTheDocument();
    expect(region()).toHaveFocus();
    await userEvent.keyboard('qa');
    expect(region()).toHaveFocus();
  });

  it('one card giving way to the question leaves no focus in the rows', async () => {
    await open();
    await foldUp();
    await CARDS[2][1]();
    await ask();
    await userEvent.click(button('Choose quality'));
    expect(region()).toHaveFocus();
  });

  it('folding under a card puts lost focus on the player, not on the desk', async () => {
    await open();
    screen.getByLabelText('Mute').focus();
    await ask();
    await foldUp();
    expect(region()).toHaveFocus();
  });

  it('a card coming up takes focus already dropped to the page onto the player', async () => {
    await open();
    await foldUp();
    // As a browser leaves a pill whose row has gone inert.
    current('Audio').focus();
    current('Audio').blur();
    await ask();
    expect(region()).toHaveFocus();
  });

  // The cards that leave the desk in the page, then the question, which takes no focus of its own.
  it.each([CARDS[1], CARDS[2], ['the question', ask, region]])(
    'a pill that had focus gives it up to %s, and its rows go inert',
    async (_, raise, to) => {
      await open();
      await foldUp();
      expect(screen.getByTestId('desk-choices')).not.toHaveAttribute('inert');
      current('Audio').focus();
      await raise();
      expect(to()).toHaveFocus();
      expect(screen.getByTestId('desk-choices')).toHaveAttribute('inert');
    },
  );

  it.each([
    // The scrim tapped: the focus is on the page, and stays there.
    ['places none, even for focus lost to the page', 'blur', () => document.body],
    ['takes none from its field', 'focus', () => screen.getByLabelText('Password')],
  ])('with the sign-in card open, folding %s', async (_, tap, holder) => {
    await open();
    screen.getByLabelText('Mute').focus();
    await CARDS[0][1]();
    screen.getByLabelText('Password').focus();
    if (tap === 'blur') screen.getByLabelText('Password').blur();
    await foldUp();
    expect(holder()).toHaveFocus();
    await ask();
    expect(holder()).toHaveFocus();
  });
});

it('folding places no focus where it was dropped from something that stayed', async () => {
  await open();
  region().focus();
  region().blur();
  await foldUp();
  expect(document.body).toHaveFocus();
});

// The second of the two so named: the first is the tap surface.
const transport = (name = 'Play') => screen.getAllByRole('button', { name })[1];
const seek = () => screen.getByRole('slider', { name: 'Seek' });
const named = (name) => () => button(name);

// What has focus in the bars, where folding puts it, what is then focused on the desk, and where opening flat puts it.
describe('focus across the change', () => {
  it.each([
    ...['Back to Details', 'Back 10 seconds', 'Forward 10 seconds'].map((name) => [
      `"${name}"`,
      ...Array(4).fill(named(name)),
    ]),
    ...['Mute', 'Fullscreen', 'Volume'].map((name) => [
      `"${name}", which the desk has not`,
      () => screen.getByLabelText(name),
      () => transport(),
    ]),
    [
      'the play button, then the scrubber',
      ...Array(2).fill(() => transport('Pause')),
      seek,
      seek,
      true,
    ],
    [
      'the panel’s button, then a row',
      audioButton,
      () => current('Audio'),
      () => current('Subtitles'),
      audioButton,
    ],
    ['the player itself', ...Array(4).fill(region)],
  ])('from %s', async (_, from, folded, desk, flat, playing) => {
    const { video } = await open();
    if (playing) await play(video);
    from().focus();
    await foldUp();
    expect(folded()).toHaveFocus();
    if (!desk) return;
    desk().focus();
    await openFlat();
    expect(flat()).toHaveFocus();
  });
});

it('starts folded with the desk, and opens flat into the bars', async () => {
  fold.segments = LAPTOP;
  await open();
  expect(row('Quality')).toBeInTheDocument();
  expect(region()).toHaveFocus();
  await openFlat();
  expect(audioButton()).toBeInTheDocument();
  expect(region()).toHaveFocus();
});
