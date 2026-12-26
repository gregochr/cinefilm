import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../state/adminContext.js';
import { fixtures, installFetch, respond } from '../test/mockApi.jsx';
import PlaybackLogPanel from './PlaybackLogPanel.jsx';
import { metaRows } from '../test/meta.js';

afterEach(() => vi.unstubAllGlobals());

const BASE = '/api/admin/playback-health';
const ALL_0 = `${BASE}?page=0&size=50`;
const FILMS_0 = `${BASE}?minWatchedMs=180000&page=0&size=50`;

const ROWS = fixtures.adminPlaybackHealth.playbacks;
// Two Heat playbacks are one viewing (the older one is its first part); the third row stands alone.
const LATER = { ...structuredClone(ROWS[0]), viewingId: ROWS[1].playbackId };
const FIRST = { ...structuredClone(ROWS[1]), viewingId: ROWS[1].playbackId };
const ALONE = { ...structuredClone(ROWS[2]), viewingId: ROWS[2].playbackId };
const LIST = { playbacks: [LATER, FIRST, ALONE], total: 3 };
const record = (id) => `${BASE}/${id}`;

function renderLog() {
  const showToast = vi.fn();
  render(
    <AdminContext.Provider value={{ showToast }}>
      <PlaybackLogPanel />
    </AdminContext.Provider>,
  );
  return { showToast };
}

const dataRows = () => screen.getAllByRole('row').slice(1);
const deletes = (fetchMock) => fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE');

/** A server with the list and each part's record; `onDelete` answers the DELETE. */
function serve(onDelete, { list = LIST, linked = false } = {}) {
  return installFetch((method, url) => {
    if (method === 'DELETE') return onDelete(url);
    if (url === ALL_0) return respond(list);
    const part = [LATER, FIRST, ALONE].find((p) => url === record(p.playbackId));
    if (part) return respond({ ...part, linkedToJourney: linked });
    return null;
  });
}

async function openDetails(index) {
  await userEvent.click(within(dataRows()[index]).getByRole('button', { name: /^Details/ }));
}

describe('PlaybackLogPanel viewings', () => {
  it('lists one row per viewing, with the newest part and how many parts, and a single play as before', async () => {
    serve(() => respond(null, 204));
    renderLog();
    await screen.findByRole('table');
    const rows = dataRows();
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('Heat')).toBeInTheDocument();
    expect(within(rows[0]).getByText('2 parts')).toBeInTheDocument();
    // The newest part's start time, not the first part's.
    expect(within(rows[0]).getByText('14 Nov 11:58')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Blade Runner')).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/parts?$/)).not.toBeInTheDocument();
    // The footer still counts plays.
    expect(screen.getByText('Showing 3 of 3')).toBeInTheDocument();
  });

  it('opens a viewing into its parts, oldest first, each with its own details and Delete…', async () => {
    serve(() => respond(null, 204));
    renderLog();
    await screen.findByRole('table');
    await openDetails(0);
    const first = screen.getByRole('region', { name: 'Part 1 of 2, 10 Nov 19:43' });
    const second = screen.getByRole('region', { name: 'Part 2 of 2, 14 Nov 11:58' });
    expect(screen.getAllByRole('region', { name: /^Part \d of 2/ })).toEqual([first, second]);
    expect(metaRows(first)).toContainEqual(['Part 1 of 2', '10 Nov 19:43']);
    expect(within(first).getAllByRole('term')).toHaveLength(4);
    expect(
      within(first).getByRole('button', { name: 'Delete the playback of Heat, 10 Nov 19:43' }),
    ).toBeInTheDocument();
    expect(within(second).getByRole('button', { name: 'Copy raw report' })).toBeInTheDocument();
  });

  it('shows a single-part viewing’s details with no part heading, and a Delete…', async () => {
    serve(() => respond(null, 204));
    renderLog();
    await screen.findByRole('table');
    await openDetails(1);
    expect(screen.queryByText(/^Part \d/)).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Delete the playback of Blade Runner, / }),
    ).toBeInTheDocument();
  });

  it('deletes one part after its confirmation, and the row stays with the other part', async () => {
    const fetchMock = serve(() => respond(null, 204), { linked: true });
    const { showToast } = renderLog();
    await screen.findByRole('table');
    await openDetails(0);
    await userEvent.click(
      screen.getByRole('button', { name: 'Delete the playback of Heat, 14 Nov 11:58' }),
    );
    const group = screen.getByRole('group', { name: 'Delete this playback?' });
    expect(group).toHaveTextContent('Delete the playback of Heat from 14 Nov 11:58?');
    expect(group).toHaveTextContent('This cannot be undone.');
    expect(await within(group).findByText(/will be unlinked from it/)).toBeInTheDocument();
    expect(deletes(fetchMock)).toHaveLength(0);

    await userEvent.click(within(group).getByRole('button', { name: 'Delete playback' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Playback deleted'));
    const [[url, init]] = deletes(fetchMock);
    expect(url).toBe(record(LATER.playbackId));
    expect(new Headers(init.headers).get('X-CineFilm')).toBe('1');
    // The viewing is now one part: no "parts" text, and the older part is the row.
    expect(screen.queryByText('2 parts')).not.toBeInTheDocument();
    expect(within(dataRows()[0]).getByText('10 Nov 19:43')).toBeInTheDocument();
    expect(screen.getByText('Showing 2 of 2')).toBeInTheDocument();
  });

  it('removes the row when its only part is deleted, and puts focus on the card’s title', async () => {
    serve(() => respond(null, 204));
    renderLog();
    await screen.findByRole('table');
    await openDetails(1);
    await userEvent.click(
      screen.getByRole('button', { name: /^Delete the playback of Blade Runner/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete playback' }));
    await waitFor(() => expect(dataRows()).toHaveLength(1));
    expect(screen.queryByText('Blade Runner')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Playback log' })).toHaveFocus();
  });

  it('says "Still playing" on a 409 and keeps the part and its confirmation', async () => {
    serve(() => respond({ error: 'Still playing' }, 409));
    const toasts = renderLog();
    await screen.findByRole('table');
    await openDetails(1);
    await userEvent.click(
      screen.getByRole('button', { name: /^Delete the playback of Blade Runner/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete playback' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Still playing: stop it first, or wait until it ends.',
    );
    expect(dataRows()).toHaveLength(3);
    expect(toasts.showToast).not.toHaveBeenCalled();
    // The confirmation is still there to try again, or to keep.
    await userEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('takes a part that is already gone (404) out of the list and says so', async () => {
    serve(() => respond({ error: 'No such playback' }, 404));
    const { showToast } = renderLog();
    await screen.findByRole('table');
    await openDetails(1);
    await userEvent.click(
      screen.getByRole('button', { name: /^Delete the playback of Blade Runner/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete playback' }));
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('That playback was already deleted'),
    );
    expect(dataRows()).toHaveLength(1);
  });

  it('says it could not delete on another failure, and keeps the part', async () => {
    serve(() => respond(null, 500));
    renderLog();
    await screen.findByRole('table');
    await openDetails(1);
    await userEvent.click(
      screen.getByRole('button', { name: /^Delete the playback of Blade Runner/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete playback' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t delete the playback. Try again.',
    );
    expect(dataRows()).toHaveLength(3);
  });

  it('does nothing on Keep: no request, the part stays and its Delete… is back', async () => {
    const fetchMock = serve(() => respond(null, 204));
    renderLog();
    await screen.findByRole('table');
    await openDetails(1);
    await userEvent.click(
      screen.getByRole('button', { name: /^Delete the playback of Blade Runner/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByRole('group', { name: 'Delete this playback?' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Delete the playback of Blade Runner/ }),
    ).toHaveFocus();
    expect(deletes(fetchMock)).toHaveLength(0);
  });

  it('sends one DELETE for two presses and opens no other confirmation while it runs', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const fetchMock = serve(() => gate);
    renderLog();
    await screen.findByRole('table');
    await openDetails(0);
    await userEvent.click(
      screen.getByRole('button', { name: 'Delete the playback of Heat, 14 Nov 11:58' }),
    );
    const confirm = screen.getByRole('button', { name: 'Delete playback' });
    await userEvent.click(confirm);
    await userEvent.click(screen.getByRole('button', { name: 'Deleting…' }));
    expect(deletes(fetchMock)).toHaveLength(1);

    // The other part's Delete… does nothing meanwhile.
    const other = screen.getByRole('button', {
      name: 'Delete the playback of Heat, 10 Nov 19:43',
    });
    expect(other).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(other);
    expect(screen.getAllByRole('group', { name: 'Delete this playback?' })).toHaveLength(1);

    release(respond(null, 204));
    await waitFor(() => expect(screen.queryByText('2 parts')).not.toBeInTheDocument());
    expect(deletes(fetchMock)).toHaveLength(1);
  });

  it('closes a confirmation when the filter changes, without sending anything', async () => {
    const fetchMock = installFetch((method, url) => {
      if (url === ALL_0 || url === FILMS_0) return respond(LIST);
      return null;
    });
    renderLog();
    await screen.findByRole('table');
    await openDetails(1);
    await userEvent.click(
      screen.getByRole('button', { name: /^Delete the playback of Blade Runner/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Films only (3 min+)' }));
    await screen.findByRole('table');
    expect(screen.queryByRole('group', { name: 'Delete this playback?' })).not.toBeInTheDocument();
    expect(deletes(fetchMock)).toHaveLength(0);
  });

  it('keeps a part gone when the list is read again meanwhile, whichever answer arrives last', async () => {
    let releaseDelete;
    const deleteGate = new Promise((resolve) => {
      releaseDelete = resolve;
    });
    let releaseFilms;
    const filmsGate = new Promise((resolve) => {
      releaseFilms = resolve;
    });
    installFetch((method, url) => {
      if (method === 'DELETE') return deleteGate;
      if (url === ALL_0) return respond(LIST);
      if (url === FILMS_0) return filmsGate;
      return null;
    });
    renderLog();
    await screen.findByRole('table');
    await openDetails(1);
    await userEvent.click(
      screen.getByRole('button', { name: /^Delete the playback of Blade Runner/ }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete playback' }));
    // The list is asked for again while the delete runs; the delete finishes first.
    await userEvent.click(screen.getByRole('button', { name: 'Films only (3 min+)' }));
    releaseDelete(respond(null, 204));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Deleting…' })).toBeNull());
    // The older answer still lists the deleted part: it is left out, and the count follows.
    releaseFilms(respond(LIST));
    await screen.findByRole('table');
    expect(dataRows()).toHaveLength(1);
    expect(screen.queryByText('Blade Runner')).not.toBeInTheDocument();
    expect(screen.getByText('Showing 2 of 2')).toBeInTheDocument();
  });
});

describe('PlaybackLogPanel one write at a time', () => {
  const PAGE_0 = `${BASE}?page=0&size=50`;
  const PAGE_1 = `${BASE}?page=1&size=50`;
  const many = (from, to) =>
    Array.from({ length: to - from }, (_, n) => ({
      ...structuredClone(ROWS[1]),
      playbackId: `m-${from + n}`,
      viewingId: `m-${from + n}`,
    }));
  const gate = () => {
    let release;
    const promise = new Promise((resolve) => {
      release = resolve;
    });
    return { promise, release };
  };
  const requested = (fetchMock) =>
    fetchMock.mock.calls
      .filter(([, init]) => (init?.method ?? 'GET') === 'GET')
      .map(([url]) => url);

  it('does not add a page while a delete runs, and then asks for the page that holds the next row', async () => {
    const del = gate();
    const fetchMock = installFetch((method, url) => {
      if (method === 'DELETE') return del.promise;
      if (url === PAGE_0) return respond({ playbacks: many(0, 50), total: 60 });
      if (url === PAGE_1) return respond({ playbacks: many(50, 60), total: 60 });
      if (url.startsWith(`${BASE}/m-`)) return respond({ ...ROWS[1], linkedToJourney: false });
      return null;
    });
    renderLog();
    await screen.findByRole('table');
    await openDetails(0);
    await userEvent.click(screen.getByRole('button', { name: /^Delete the playback of/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete playback' }));
    const more = screen.getByRole('button', { name: 'Show 50 more' });
    expect(more).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(more);
    expect(requested(fetchMock)).not.toContain(PAGE_1);

    del.release(respond(null, 204));
    await waitFor(() => expect(dataRows()).toHaveLength(49));
    expect(screen.getByText('Showing 49 of 59')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show 50 more' })).not.toHaveAttribute(
      'aria-disabled',
    );
  });

  it('opens no delete while a page is being added, and deletes once it has arrived', async () => {
    const page = gate();
    const fetchMock = installFetch((method, url) => {
      if (method === 'DELETE') return respond(null, 204);
      if (url === PAGE_0) return respond({ playbacks: many(0, 50), total: 60 });
      if (url === PAGE_1) return page.promise;
      if (url.startsWith(`${BASE}/m-`)) return respond({ ...ROWS[1], linkedToJourney: false });
      return null;
    });
    renderLog();
    await screen.findByRole('table');
    await openDetails(0);
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 more' }));
    const opener = screen.getByRole('button', { name: /^Delete the playback of/ });
    expect(opener).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(opener);
    expect(screen.queryByRole('group', { name: 'Delete this playback?' })).not.toBeInTheDocument();

    page.release(respond({ playbacks: many(50, 60), total: 60 }));
    await waitFor(() => expect(screen.getByText('Showing 60 of 60')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /^Delete the playback of/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete playback' }));
    await waitFor(() => expect(screen.getByText('Showing 59 of 59')).toBeInTheDocument());
    expect(deletes(fetchMock)).toHaveLength(1);
    expect(requested(fetchMock).filter((url) => url === PAGE_1)).toHaveLength(1);
  });

  it('keeps an open confirmation reading Delete playback, disabled, while a page loads', async () => {
    const page = gate();
    installFetch((method, url) => {
      if (url === PAGE_0) return respond({ playbacks: many(0, 50), total: 60 });
      if (url === PAGE_1) return page.promise;
      if (url.startsWith(`${BASE}/m-`)) return respond({ ...ROWS[1], linkedToJourney: false });
      return null;
    });
    renderLog();
    await screen.findByRole('table');
    await openDetails(0);
    await userEvent.click(screen.getByRole('button', { name: /^Delete the playback of/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 more' }));
    const confirm = screen.getByRole('button', { name: 'Delete playback' });
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: 'Deleting…' })).not.toBeInTheDocument();
    page.release(respond({ playbacks: many(50, 60), total: 60 }));
    await waitFor(() => expect(screen.getByText('Showing 60 of 60')).toBeInTheDocument());
  });

  it('keeps a refusal that comes while the row is closed and opened again', async () => {
    const del = gate();
    installFetch((method, url) => {
      if (method === 'DELETE') return del.promise;
      if (url === ALL_0) return respond(LIST);
      if (url.startsWith(`${BASE}/`)) return respond({ ...ALONE, linkedToJourney: false });
      return null;
    });
    renderLog();
    await screen.findByRole('table');
    await openDetails(1);
    await userEvent.click(screen.getByRole('button', { name: /^Delete the playback of Blade/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete playback' }));
    await userEvent.click(screen.getByRole('button', { name: /^Hide details/ }));
    del.release(respond({ error: 'Still playing' }, 409));
    await waitFor(() => expect(screen.queryByText('Deleting…')).not.toBeInTheDocument());
    await openDetails(1);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Still playing: stop it first, or wait until it ends.',
    );
  });
});
