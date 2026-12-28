// The player on a screen folded like a laptop (iphone-duo-plan.md, S3b). The one thing that must not break is
// playback: the same <video>, the same stream and no seek across any fold.
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { measureThroughput } from '../player/probe.js';
import { resetThroughputState } from '../player/throughput.js';
import { FakeHls } from '../test/fakeHls.js';
import { BOOK, LAPTOP, installFold } from '../test/fakeFold.js';
import { fixtures, installFetch, renderApp, respond } from '../test/mockApi.jsx';

vi.mock('hls.js/light', async () => ({ default: (await import('../test/fakeHls.js')).FakeHls }));
vi.mock('../player/probe.js', () => ({ measureThroughput: vi.fn() }));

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
  fold = installFold({ segments: FLAT });
});
afterEach(() => {
  vi.useRealTimers();
  delete window.MediaSource;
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

async function open() {
  const film = structuredClone(fixtures.heat);
  film.preferences.quality = 'auto';
  for (const q of film.editions[0].qualities) q.available = true;
  const log = { posted: 0, deleted: 0 };
  installFetch((method, url) => {
    if (url === '/api/films/1') return respond(film);
    if (method === 'POST' && url === '/api/editions/11/sessions') {
      log.posted += 1;
      return respond(
        {
          ...fixtures.session,
          sessionId: `s${log.posted}`,
          masterUrl: `/api/sessions/s${log.posted}/master.m3u8`,
        },
        201,
      );
    }
    if (method === 'DELETE' && url.startsWith('/api/sessions/')) {
      log.deleted += 1;
      return respond(null, 204);
    }
    return null;
  });
  renderApp('/films/1/play?edition=11');
  const video = await screen.findByTestId('player-video');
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

const button = (name) => screen.getByRole('button', { name });
const row = (name) => screen.getByRole('group', { name });
const current = (name) => within(row(name)).getByRole('button', { pressed: true });
const region = () => screen.getByRole('region', { name: 'Video player' });
const panelMenu = () => screen.queryByRole('menu', { name: 'Audio' });
const audioButton = () => screen.queryByRole('button', { name: 'Audio and subtitles' });
const otherAudio = () => within(row('Audio')).getByRole('button', { pressed: false });

/** Everything a fold must leave alone, watched from now on. */
function watch({ log, video, hls }) {
  const tracks = screen.getAllByTestId('subtitle-track');
  const load = vi.spyOn(video, 'load');
  const pause = vi.spyOn(video, 'pause');
  const playing = vi.spyOn(video, 'play');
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
  const posted = log.posted;
  const source = video.getAttribute('src');
  return () => {
    expect(screen.getByTestId('player-video')).toBe(video);
    screen.getAllByTestId('subtitle-track').forEach((track, i) => expect(track).toBe(tracks[i]));
    for (const spy of [load, pause, playing, seeks]) expect(spy).not.toHaveBeenCalled();
    expect(video.getAttribute('src')).toBe(source);
    expect(log.posted).toBe(posted);
    expect(log.deleted).toBe(0);
    expect(FakeHls.instances).toHaveLength(1);
    expect(hls.destroy).not.toHaveBeenCalled();
    expect(hls.loadSource).toHaveBeenCalledTimes(1);
  };
}

describe('playback across a fold', () => {
  it('flat, folded and flat again: the same video and stream, no load and no seek', async () => {
    const player = await open();
    await play(player.video);
    const untouched = watch(player);
    await foldUp();
    expect(row('Quality')).toBeInTheDocument();
    expect(audioButton()).not.toBeInTheDocument();
    untouched();
    await openFlat();
    expect(audioButton()).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Quality' })).not.toBeInTheDocument();
    untouched();
  });

  it('with the panel open: the same video and stream too', async () => {
    const player = await open();
    await play(player.video);
    const untouched = watch(player);
    await userEvent.click(audioButton());
    await foldUp();
    await openFlat();
    untouched();
  });

  it('is not disturbed by a fold like a book, which keeps the bars', async () => {
    const player = await open();
    await play(player.video);
    const untouched = watch(player);
    await turn(BOOK);
    expect(audioButton()).toBeInTheDocument();
    untouched();
  });
});

describe('the desk', () => {
  it('drives the same playback: skip, pause and the surface', async () => {
    const { video } = await open();
    await play(video);
    await foldUp();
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
    const { video } = await open();
    await play(video);
    await foldUp();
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
    const { video } = await open();
    await play(video);
    await foldUp();
    vi.useFakeTimers();
    await media(() => fireEvent.waiting(video));
    await media(() => vi.advanceTimersByTime(400));
    await openFlat();
    await media(() => vi.advanceTimersByTime(1));
    expect(screen.getAllByText(/Loading/)).toHaveLength(1);
  });

  it('says Reconnecting at once while the connection is down', async () => {
    const { video, hls } = await open();
    await play(video);
    await foldUp();
    vi.useFakeTimers();
    await media(() => hls.error({ fatal: true, type: 'networkError' }));
    expect(screen.getByText('Reconnecting…')).toHaveAttribute('role', 'status');
    expect(screen.getAllByText('Reconnecting…')).toHaveLength(1);
  });

  it('shows the end card and the toast, and keeps the desk', async () => {
    const { video } = await open();
    await play(video);
    await foldUp();
    await userEvent.click(within(row('Subtitles')).getByRole('button', { name: /^Off/ }));
    expect(screen.getByText('Subtitles: Off')).toBeInTheDocument();
    screen.getByRole('slider', { name: 'Seek' }).focus();
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('dialog', { name: 'Heat' })).toBeInTheDocument();
    expect(row('Quality')).toBeInTheDocument();
  });

  it('a stop from Admin shows its card, and the qualities stay put', async () => {
    const { video, hls, log } = await open();
    await play(video);
    await foldUp();
    await media(() => hls.error({ fatal: true, type: 'networkError', response: { code: 410 } }));
    expect(button('Play again')).toHaveFocus();
    await userEvent.click(within(row('Quality')).getByRole('button', { name: /^Original/ }));
    expect(current('Quality')).toHaveAccessibleName(/^Auto/);
    expect(log.posted).toBe(1);
  });

  it('F still asks for fullscreen', async () => {
    await open();
    await foldUp();
    const full = vi.fn().mockResolvedValue();
    region().requestFullscreen = full;
    region().focus();
    await userEvent.keyboard('f');
    expect(full).toHaveBeenCalledTimes(1);
  });
});

describe('no panel when folded', () => {
  it.each([
    ['a', 'Audio'],
    ['q', 'Quality'],
  ])('folding with the panel open at %s closes it, onto the current choice', async (key, name) => {
    await open();
    await userEvent.keyboard(key);
    expect(panelMenu()).toBeInTheDocument();
    await foldUp();
    expect(panelMenu()).not.toBeInTheDocument();
    expect(current(name)).toHaveFocus();
  });

  it('follows the column the focus had moved to', async () => {
    await open();
    await userEvent.click(audioButton());
    const subtitles = screen.getByRole('menu', { name: 'Subtitles' });
    within(subtitles).getAllByRole('menuitemradio')[0].focus();
    await foldUp();
    expect(current('Subtitles')).toHaveFocus();
  });

  it('does not bring the panel back on opening flat', async () => {
    await open();
    await userEvent.click(audioButton());
    await foldUp();
    await openFlat();
    expect(panelMenu()).not.toBeInTheDocument();
    expect(audioButton()).toHaveAttribute('aria-expanded', 'false');
  });

  it('A and Q only move focus to their row, and Escape then has no panel to close', async () => {
    await open();
    await foldUp();
    await userEvent.keyboard('q');
    expect(current('Quality')).toHaveFocus();
    await userEvent.keyboard('a');
    expect(current('Audio')).toHaveFocus();
    await userEvent.keyboard('q');
    expect(current('Quality')).toHaveFocus();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('forgets the row asked for, so that the next fold does not jump to it', async () => {
    await open();
    await foldUp();
    await userEvent.keyboard('q');
    await openFlat();
    region().focus();
    await foldUp();
    expect(region()).toHaveFocus();
  });

  it('the slow card’s Choose quality moves to the row, and the card goes', async () => {
    const { hls } = await open();
    await foldUp();
    await media(() => hls.fragLoaded(SLOW_SEGMENT));
    await media(() => hls.switchTo(2));
    const card = await screen.findByRole('dialog', { name: 'You’re on a slow connection' });
    await userEvent.click(within(card).getByRole('button', { name: 'Choose quality' }));
    expect(card).not.toBeInTheDocument();
    expect(current('Quality')).toHaveFocus();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('a choice is made with one tap and keeps focus', async () => {
    await open();
    await foldUp();
    const original = within(row('Quality')).getByRole('button', { name: /^Original/ });
    await userEvent.click(original);
    expect(original).toHaveAttribute('aria-pressed', 'true');
    expect(original).toHaveFocus();
  });
});

describe('the audio already playing', () => {
  it('tapped on the desk restarts nothing; another track does', async () => {
    const { log, video } = await open();
    await play(video);
    await foldUp();
    await userEvent.click(current('Audio'));
    expect(FakeHls.instances).toHaveLength(1);
    expect(log.posted).toBe(1);
    await userEvent.click(otherAudio());
    await vi.waitFor(() => expect(log.posted).toBe(2));
  });

  it('chosen again in the panel restarts nothing either', async () => {
    const { log, video } = await open();
    await play(video);
    await userEvent.click(audioButton());
    const audio = screen.getByRole('menu', { name: 'Audio' });
    await userEvent.click(within(audio).getByRole('menuitemradio', { checked: true }));
    expect(FakeHls.instances).toHaveLength(1);
    expect(log.posted).toBe(1);
  });
});

describe('focus across the change', () => {
  it.each(['Back to Details', 'Back 10 seconds', 'Forward 10 seconds'])(
    'stays on "%s" both ways',
    async (name) => {
      await open();
      button(name).focus();
      await foldUp();
      expect(button(name)).toHaveFocus();
      await openFlat();
      expect(button(name)).toHaveFocus();
    },
  );

  it('stays on the play button and on the scrubber', async () => {
    const { video } = await open();
    await play(video);
    // The first of the two named "Pause" is the tap surface.
    const transport = () => screen.getAllByRole('button', { name: 'Pause' })[1];
    transport().focus();
    await foldUp();
    expect(transport()).toHaveFocus();
    const seek = () => screen.getByRole('slider', { name: 'Seek' });
    seek().focus();
    await openFlat();
    expect(seek()).toHaveFocus();
  });

  it.each(['Mute', 'Fullscreen', 'Volume'])(
    'from "%s", which the desk has not, goes to the play button',
    async (name) => {
      await open();
      screen.getByLabelText(name).focus();
      await foldUp();
      expect(screen.getAllByRole('button', { name: 'Play' })[1]).toHaveFocus();
    },
  );

  it('from the panel’s button goes to the audio row, and from any row back to the button', async () => {
    await open();
    audioButton().focus();
    await foldUp();
    expect(current('Audio')).toHaveFocus();
    within(row('Subtitles')).getByRole('button', { pressed: true }).focus();
    await openFlat();
    expect(audioButton()).toHaveFocus();
  });

  it('left on the player, or on a card, stays there', async () => {
    const { hls } = await open();
    region().focus();
    await foldUp();
    expect(region()).toHaveFocus();
    await openFlat();
    expect(region()).toHaveFocus();
    await media(() => hls.error({ fatal: true, type: 'networkError', response: { code: 410 } }));
    await foldUp();
    expect(button('Play again')).toHaveFocus();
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
