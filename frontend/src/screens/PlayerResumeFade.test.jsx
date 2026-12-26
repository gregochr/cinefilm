import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App.jsx';
import { LEAVE_REPORT_CAP_MS } from './Player.jsx';
import { installFetch, respond } from '../test/mockApi.jsx';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Shows where the router is and how it got there, and has a way out of the player that is not the player's own.
function Probe() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <p data-testid="location">{`${pathname}${search}`}</p>
      <p data-testid="navigation-type">{useNavigationType()}</p>
      <button type="button" onClick={() => navigate(-1)}>
        History back
      </button>
      <button type="button" onClick={() => navigate('/library')}>
        Leave by hand
      </button>
    </>
  );
}

async function openPlayer(path, route) {
  const fetchMock = installFetch(route);
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Probe />
    </MemoryRouter>,
  );
  const video = await screen.findByTestId('player-video');
  await waitFor(() => expect(video).toHaveAttribute('src'));
  fireEvent.loadedMetadata(video);
  fireEvent.timeUpdate(video);
  return { video, view, fetchMock, player: screen.getByRole('region', { name: 'Video player' }) };
}

const location = () => screen.getByTestId('location').textContent;

describe('a reload resumes', () => {
  it('keeps start=0 until the film has played', async () => {
    const { video } = await openPlayer('/films/1/play?edition=11&start=0');
    expect(location()).toBe('/films/1/play?edition=11&start=0');
    expect(video.currentTime).toBe(0);
  });

  it('drops start=0 once playback has started, keeping the other parameters', async () => {
    const { video } = await openPlayer('/films/1/play?edition=11&dim=0&start=0');

    fireEvent.playing(video);

    await waitFor(() => expect(location()).toBe('/films/1/play?edition=11&dim=0'));
    // The same player went on: no remount, and the film is still at the start.
    expect(screen.getByTestId('player-video')).toBe(video);
    expect(video.currentTime).toBe(0);
  });

  it('leaves an address without start=0 as it is', async () => {
    const { video } = await openPlayer('/films/1/play?edition=11');
    fireEvent.playing(video);
    expect(location()).toBe('/films/1/play?edition=11');
  });

  it('replaces the history entry rather than adding one', async () => {
    const { video } = await openPlayer('/films/1/play?edition=11&start=0');
    expect(screen.getByTestId('navigation-type')).toHaveTextContent('POP');

    fireEvent.playing(video);

    await waitFor(() => expect(location()).toBe('/films/1/play?edition=11'));
    expect(screen.getByTestId('navigation-type')).toHaveTextContent('REPLACE');
  });

  it('a reload (the address without start=0) resumes from the saved position', async () => {
    const { video } = await openPlayer('/films/1/play?edition=11');
    expect(video.currentTime).toBe(3861); // saved 3,871 s, ten seconds earlier
  });
});

describe('the fade after the credits', () => {
  const reachEnd = async () => {
    const opened = await openPlayer('/films/1/play?edition=11');
    opened.video.currentTime = 9900;
    fireEvent.timeUpdate(opened.video);
    return { ...opened, dialog: await screen.findByRole('dialog', { name: 'Heat' }) };
  };
  const keepWatching = async (dialog) =>
    userEvent.click(within(dialog).getByRole('button', { name: 'Keep watching the credits' }));

  it('fades out, then opens the film page, after the film ends', async () => {
    const { video, dialog } = await reachEnd();
    await keepWatching(dialog);

    fireEvent.ended(video);

    expect(screen.getByTestId('player-fadeout')).toBeInTheDocument();
    expect(location()).toBe('/films/1/play?edition=11');
    await waitFor(() => expect(location()).toBe('/films/1'), { timeout: 3000 });
    expect(await screen.findByRole('heading', { level: 1, name: 'Heat' })).toBeInTheDocument();
  });

  it('Escape during the fade opens the film page at once', async () => {
    const { video, dialog, player } = await reachEnd();
    await keepWatching(dialog);
    fireEvent.ended(video);
    expect(screen.getByTestId('player-fadeout')).toBeInTheDocument();
    player.focus();

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(location()).toBe('/films/1'));
  });

  it('other keys do nothing during the fade', async () => {
    const { video, dialog, player } = await reachEnd();
    await keepWatching(dialog);
    fireEvent.ended(video);
    player.focus();

    await userEvent.keyboard('{ArrowRight}');

    expect(location()).toBe('/films/1/play?edition=11');
    expect(screen.getByTestId('player-fadeout')).toBeInTheDocument();
  });

  it('Escape on the end card is the same choice, so the film end fades too', async () => {
    const { video, player } = await reachEnd();
    player.focus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Heat' })).not.toBeInTheDocument();

    fireEvent.ended(video);

    expect(screen.getByTestId('player-fadeout')).toBeInTheDocument();
  });

  it('opens the film page at once, with no fade, when reduced motion is asked for', async () => {
    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('reduce') }));
    const { video, dialog } = await reachEnd();
    await keepWatching(dialog);

    fireEvent.ended(video);

    await waitFor(() => expect(location()).toBe('/films/1'));
    expect(screen.queryByTestId('player-fadeout')).not.toBeInTheDocument();
  });

  it('does nothing when the card was never dismissed', async () => {
    const { video } = await reachEnd();

    fireEvent.ended(video);

    expect(screen.queryByTestId('player-fadeout')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Heat' })).toBeInTheDocument();
    expect(location()).toBe('/films/1/play?edition=11');
  });

  it('does nothing when the film ends without ever reaching the end card', async () => {
    const { video } = await openPlayer('/films/1/play?edition=11');
    fireEvent.ended(video);
    expect(screen.queryByTestId('player-fadeout')).not.toBeInTheDocument();
  });

  describe('leaves only after the final progress report', () => {
    const reportsSent = (fetchMock) =>
      fetchMock.mock.calls.filter((c) => c[0] === '/api/editions/11/progress').length;

    // The progress report hangs until `release()`; the film's page must not open before then.
    const reachEndWithHeldReport = async () => {
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const opened = await openPlayer('/films/1/play?edition=11', (method, url) =>
        url === '/api/editions/11/progress' ? gate.then(() => respond({})) : null,
      );
      opened.video.currentTime = 9900;
      fireEvent.timeUpdate(opened.video);
      const dialog = await screen.findByRole('dialog', { name: 'Heat' });
      await keepWatching(dialog);
      return { ...opened, release };
    };

    it('after the fade timer', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { video, fetchMock, release } = await reachEndWithHeldReport();
      fireEvent.ended(video);

      // Past the fade (1 s), under the cap on the wait (1.5 s): only the report can hold the page back.
      await vi.advanceTimersByTimeAsync(1200);
      expect(reportsSent(fetchMock)).toBe(1);
      expect(location()).toBe('/films/1/play?edition=11');
      release();
      await waitFor(() => expect(location()).toBe('/films/1'));
    });

    it('with reduced motion', async () => {
      vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('reduce') }));
      const { video, fetchMock, release } = await reachEndWithHeldReport();
      fireEvent.ended(video);

      await waitFor(() => expect(reportsSent(fetchMock)).toBe(1));
      expect(location()).toBe('/films/1/play?edition=11');
      release();
      await waitFor(() => expect(location()).toBe('/films/1'));
    });

    it('not at all when the viewer went elsewhere while the report was held', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { video, player, fetchMock, release } = await reachEndWithHeldReport();
      fireEvent.ended(video);
      player.focus();
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(reportsSent(fetchMock)).toBe(1));

      await userEvent.click(screen.getByRole('button', { name: 'Leave by hand' }));
      expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeInTheDocument();
      release();
      await vi.advanceTimersByTimeAsync(LEAVE_REPORT_CAP_MS + 100);

      expect(location()).toBe('/library');
    });

    it('on Escape, and a second Escape during the wait does not navigate twice', async () => {
      const { video, player, fetchMock, release } = await reachEndWithHeldReport();
      fireEvent.ended(video);
      player.focus();

      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(reportsSent(fetchMock)).toBe(1));
      await userEvent.keyboard('{Escape}');

      expect(location()).toBe('/films/1/play?edition=11');
      release();
      await waitFor(() => expect(location()).toBe('/films/1'));
      // Opened by its address: the film's page takes the player's entry, so no step back reopens the film.
      expect(screen.getByTestId('navigation-type')).toHaveTextContent('REPLACE');
      await userEvent.click(screen.getByRole('button', { name: 'History back' }));
      expect(location()).toBe('/films/1');
    });
  });

  it('leaving the player during the fade cancels the late navigation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { video, dialog } = await reachEnd();
    await keepWatching(dialog);
    fireEvent.ended(video);
    expect(screen.getByTestId('player-fadeout')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Leave by hand' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(1500);

    expect(location()).toBe('/library');
  });
});
