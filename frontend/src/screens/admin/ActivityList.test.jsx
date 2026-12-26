import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGNED_IN_EVENT } from '../../api/client.js';
import { ADMIN_TIMEOUT_MS } from '../../api/timeout.js';
import { metaRows } from '../../test/meta.js';
import { respond } from '../../test/mockApi.jsx';
import ActivityList from './ActivityList.jsx';

process.env.TZ = 'Europe/London';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const film = (over) => ({
  filmId: 4,
  title: 'A film',
  year: 2000,
  posterPath: '/p.jpg',
  editionName: null,
  browsable: true,
  at: '2026-07-01T19:30:05Z',
  positionMs: 0,
  runtimeMs: 6_600_000,
  watched: true,
  played: true,
  ...over,
});
const WHEN = '1 Jul 2026, 20:30:05';

/** Stubs `fetch` with one answer, which `api` changes for later reads. */
function answer(films, total = films.length) {
  const api = { status: 200, body: { films, total } };
  api.spy = vi.fn(async () => respond(api.body, api.status));
  vi.stubGlobal('fetch', api.spy);
  return api;
}
const show = (props) =>
  render(
    <MemoryRouter>
      <ActivityList id={2} name="Robin" {...props} />
    </MemoryRouter>,
  );
const items = () => screen.findAllByRole('listitem');

describe('ActivityList', () => {
  it('says how far in each, when, and links the films that have a page', async () => {
    const api = answer([
      film(),
      film({ title: 'Part', editionName: 'Cut', positionMs: 2_520_000, watched: false }),
      film({ title: 'Marked', year: null, played: false, browsable: false }),
    ]);
    show();
    const [done, part, marked] = await items();

    expect(api.spy.mock.calls[0][0]).toBe('/api/admin/people/2/activity');
    expect(metaRows(done)).toEqual([
      ['A film', '2000'],
      ['Watched', WHEN],
    ]);
    expect(metaRows(part)).toEqual([
      ['Part', '2000', 'Cut'],
      ['42m of 1h 50m', WHEN],
    ]);
    expect(metaRows(marked)).toEqual([['Marked'], ['Marked as watched', WHEN]]);
    expect(screen.getByRole('link', { name: 'A film 2000' })).toHaveAttribute('href', '/films/4');
    expect(screen.queryByRole('link', { name: /Marked/ })).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Activity: Robin' })).toBeInTheDocument();
    expect(screen.queryByText(/most recent/)).not.toBeInTheDocument();
  });

  it('says when there is nothing', async () => {
    answer([]);
    show();
    expect(await screen.findByText('Nothing watched yet.')).toBeInTheDocument();
  });

  it('says how many there are when not all are sent', async () => {
    answer([film()], 63);
    show();
    expect(await screen.findByText('The 1 most recent of 63.')).toBeInTheDocument();
  });

  it('offers a retry when the read fails, and reads again', async () => {
    const api = answer([film()]);
    api.status = 500;
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the activity.');
    api.status = 200;
    await userEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(await items()).toHaveLength(1);
  });

  it('reads again after signing in, and keeps what it has if that fails', async () => {
    const api = answer([film()]);
    show();
    await items();
    api.status = 500;
    act(() => {
      window.dispatchEvent(new CustomEvent(SIGNED_IN_EVENT));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the activity.');
    expect(await items()).toHaveLength(1);
    expect(api.spy).toHaveBeenCalledTimes(2);
  });

  it('gives a stalled read up in time', async () => {
    vi.useFakeTimers();
    const signals = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url, init) => {
        signals.push(init.signal);
        return new Promise(() => {});
      }),
    );
    show();
    await act(() => vi.advanceTimersByTimeAsync(ADMIN_TIMEOUT_MS - 1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load the activity.');
    expect(signals[0].aborted).toBe(true);
  });

  it('aborts the read when it is closed', () => {
    let signal;
    vi.stubGlobal(
      'fetch',
      vi.fn((url, init) => {
        signal = init.signal;
        return new Promise(() => {});
      }),
    );
    const { unmount } = show();
    expect(screen.getByRole('status', { name: 'Loading the activity: Robin' })).toBeInTheDocument();
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it('tells once of a viewer who has gone', async () => {
    const api = answer([]);
    api.status = 404;
    const onGone = vi.fn();
    show({ onGone });
    expect(await screen.findByRole('alert')).toHaveTextContent('already been removed');
    expect(onGone).toHaveBeenCalledTimes(1);
  });
});
