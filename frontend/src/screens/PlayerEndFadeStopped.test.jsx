import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { END_FADE_MS } from '../player/endFade.js';
import { LEAVE_REPORT_CAP_MS } from './Player.jsx';
import { measureThroughput } from '../player/probe.js';
import { FakeHls } from '../test/fakeHls.js';
import { fixtures, installFetch, renderApp, respond } from '../test/mockApi.jsx';
import { resetThroughputState } from '../player/throughput.js';

// hls.js at its event API, and the probe as a number: both have unit tests of their own.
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

describe('the film ending after Admin stopped the playback', () => {
  it('does not fade or leave: the stopped card stays', async () => {
    installFetch((method, url) =>
      method === 'POST' && url === '/api/editions/11/sessions'
        ? respond(fixtures.session, 201)
        : null,
    );
    renderApp('/films/1/play?edition=11', { showLocation: true });
    const video = await screen.findByTestId('player-video');
    await vi.waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    await act(async () => fireEvent.loadedMetadata(video));
    await act(async () => fireEvent.timeUpdate(video));
    video.currentTime = 9900;
    await act(async () => fireEvent.timeUpdate(video));
    const dialog = await screen.findByRole('dialog', { name: 'Heat' });
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Keep watching the credits' }),
    );

    await act(async () =>
      FakeHls.last.error({ fatal: true, type: 'networkError', response: { code: 410 } }),
    );
    await act(async () => fireEvent.ended(video));

    expect(screen.getByText('Playback was stopped from Admin.')).toBeInTheDocument();
    expect(screen.queryByTestId('player-fadeout')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/films/1/play?edition=11'),
    );
  });

  it('stops a fade already under way: no page, no overlay, the stopped card stays', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installFetch((method, url) =>
      method === 'POST' && url === '/api/editions/11/sessions'
        ? respond(fixtures.session, 201)
        : null,
    );
    renderApp('/films/1/play?edition=11', { showLocation: true });
    const video = await screen.findByTestId('player-video');
    await vi.waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    await act(async () => fireEvent.loadedMetadata(video));
    await act(async () => fireEvent.timeUpdate(video));
    video.currentTime = 9900;
    await act(async () => fireEvent.timeUpdate(video));
    const dialog = await screen.findByRole('dialog', { name: 'Heat' });
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Keep watching the credits' }),
    );
    await act(async () => fireEvent.ended(video));
    expect(screen.getByTestId('player-fadeout')).toBeInTheDocument();

    await act(async () =>
      FakeHls.last.error({ fatal: true, type: 'networkError', response: { code: 410 } }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(END_FADE_MS + LEAVE_REPORT_CAP_MS + 100));

    expect(screen.queryByTestId('player-fadeout')).not.toBeInTheDocument();
    expect(screen.getByText('Playback was stopped from Admin.')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/films/1/play?edition=11');

    await userEvent.click(screen.getByRole('button', { name: 'Back to Details' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/films/1'));
  });

  it('stops a leave already waiting for its report: the page does not open after the stop', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const fetchMock = installFetch((method, url) => {
      if (method === 'POST' && url === '/api/editions/11/sessions') {
        return respond(fixtures.session, 201);
      }
      return url === '/api/editions/11/progress' ? gate.then(() => respond({})) : null;
    });
    renderApp('/films/1/play?edition=11', { showLocation: true });
    const video = await screen.findByTestId('player-video');
    await vi.waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    await act(async () => fireEvent.loadedMetadata(video));
    await act(async () => fireEvent.timeUpdate(video));
    video.currentTime = 9900;
    await act(async () => fireEvent.timeUpdate(video));
    const dialog = await screen.findByRole('dialog', { name: 'Heat' });
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Keep watching the credits' }),
    );
    await act(async () => fireEvent.ended(video));
    expect(screen.getByTestId('player-fadeout')).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(END_FADE_MS + 100)); // the fade ends: the leave starts, on the held report
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => c[0] === '/api/editions/11/progress')).toBe(true),
    );

    await act(async () =>
      FakeHls.last.error({ fatal: true, type: 'networkError', response: { code: 410 } }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(LEAVE_REPORT_CAP_MS + 100));
    release();
    await act(async () => vi.advanceTimersByTimeAsync(100));

    expect(screen.getByText('Playback was stopped from Admin.')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/films/1/play?edition=11');

    // The leave that did not happen let go: Details works.
    await userEvent.click(screen.getByRole('button', { name: 'Back to Details' }));
    await act(async () => vi.advanceTimersByTimeAsync(LEAVE_REPORT_CAP_MS + 100));
    expect(screen.getByTestId('location').textContent).toBe('/films/1');
  });
});
