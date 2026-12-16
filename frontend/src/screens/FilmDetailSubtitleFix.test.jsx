import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, renderApp, respond } from '../test/mockApi.jsx';

afterEach(() => {
  vi.unstubAllGlobals();
});

// A downloaded forced subtitle of Heat (film 1, edition 11), played now.
const download = {
  ...fixtures.adminSubtitles[5],
  id: 70,
  filmId: 1,
  filmTitle: 'Heat',
  editionId: 11,
  kind: 'FORCED',
  origin: 'OPENSUBTITLES',
  release: 'Heat.1995.1080p',
  served: true,
};

function serve(mutate = () => {}) {
  const film = structuredClone(fixtures.heat);
  mutate(film);
  const list = [download];
  const requests = [];
  installFetch((method, url, init) => {
    requests.push(`${method} ${url}`);
    if (url === '/api/films/1' && method === 'GET') return respond(film);
    if (url === '/api/admin/subtitles' && method === 'GET') return respond(structuredClone(list));
    if (url === '/api/admin/films/1/forced-need' && method === 'PUT') {
      const choice = JSON.parse(init.body).choice;
      for (const edition of film.editions) edition.forcedNotNeeded = choice === 'NOT_NEEDED';
      return respond({ filmId: 1 });
    }
    if (url === '/api/admin/subtitles/70' && method === 'DELETE') {
      list.splice(0, 1);
      film.editions[0].forcedSubtitle = null;
      return respond(null, 204);
    }
    return null;
  });
  return requests;
}

const fixButton = () => screen.findByRole('button', { name: 'Fix subtitles…' });

describe('Film detail: Subtitles → Fix…', () => {
  it('counts a flagged download’s minutes from its own edition’s running time, not the picked one’s', async () => {
    // Edition 11 (picked) runs 117 min: 4% is 4.7 -> 5. Edition 12 runs 140 min: 4% is 5.6 -> 6.
    const original = structuredClone(download);
    Object.assign(download, {
      editionId: 12,
      drift: { direction: 'SLOW', percent: 4, corrected: true, reason: null },
    });
    try {
      serve((film) => {
        film.editions[0].runtimeMs = 117 * 60_000;
        film.editions.push({
          ...structuredClone(film.editions[0]),
          id: 12,
          runtimeMs: 140 * 60_000,
        });
      });
      renderApp('/films/1');
      await userEvent.click(await fixButton());

      const dialog = await screen.findByRole('dialog', { name: 'Heat (1995)' });
      expect(
        await within(dialog).findByText(
          'Subtitles drifted late (about 6 minutes by the end); CineFilm has fixed their timing.',
        ),
      ).toBeInTheDocument();
    } finally {
      for (const key of Object.keys(download)) delete download[key];
      Object.assign(download, original);
    }
  });

  it('has a quiet "Fix…" entry beside the Subtitles field of a film that has subtitles', async () => {
    serve();
    renderApp('/films/1');

    const fix = await fixButton();

    expect(fix).toHaveTextContent('Fix…');
    expect(fix).toHaveAttribute('aria-haspopup', 'dialog');
    expect(screen.getByRole('combobox', { name: 'Subtitles' })).toBeInTheDocument();
  });

  it('has it too for a film with no subtitles, where "Add my own file…" is the way in', async () => {
    serve((film) => {
      film.editions[0].subtitleStreams = [];
      film.editions[0].forcedSubtitle = null;
      film.editions[0].fullSubtitle = null;
    });
    renderApp('/films/1');

    expect(await fixButton()).toBeInTheDocument();
    expect(screen.getByText('None for this film')).toBeInTheDocument();
  });

  it('opens the film’s files in a dialog and puts focus back on "Fix…" when it closes', async () => {
    serve();
    renderApp('/films/1');
    const fix = await fixButton();

    await userEvent.click(fix);

    const dialog = await screen.findByRole('dialog', { name: 'Heat (1995)' });
    expect(await within(dialog).findByText('Heat.1995.1080p')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(fix).toHaveFocus());
  });

  it('reads the film again after a change, so the subtitle choices follow the files', async () => {
    const requests = serve((film) => {
      film.editions[0].forcedSubtitle = { source: 'DOWNLOAD', ownerVerified: false, version: 1 };
    });
    renderApp('/films/1');
    await userEvent.click(await fixButton());
    const dialog = await screen.findByRole('dialog');
    const filmReads = () => requests.filter((r) => r === 'GET /api/films/1').length;
    await within(dialog).findByText('Heat.1995.1080p');
    const before = filmReads();

    await userEvent.click(within(dialog).getByRole('button', { name: /Delete this download/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete download' }));

    await waitFor(() => expect(filmReads()).toBeGreaterThan(before));
    await waitFor(() =>
      expect(within(dialog).queryByText('Heat.1995.1080p')).not.toBeInTheDocument(),
    );
  });

  it('gives focus back to "Fix…" after the only download is deleted and the film has no subtitles left', async () => {
    serve((film) => {
      film.editions[0].subtitleStreams = [];
      film.editions[0].forcedSubtitle = { source: 'DOWNLOAD', ownerVerified: false, version: 1 };
    });
    renderApp('/films/1');
    const fix = await fixButton();
    await userEvent.click(fix);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(
      await within(dialog).findByRole('button', { name: /Delete this download/ }),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete download' }));
    // The page behind the dialog now says "None for this film": the same button stays in place.
    await waitFor(() => expect(screen.getByText('None for this film')).toBeInTheDocument());

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(fix).toHaveFocus());
  });

  it('gives focus back to "Fix…" after a file is added to a film that had no subtitles', async () => {
    const film = structuredClone(fixtures.heat);
    film.editions[0].subtitleStreams = [];
    film.editions[0].forcedSubtitle = null;
    film.editions[0].fullSubtitle = null;
    const own = {
      ...fixtures.adminSubtitles[5],
      id: 21,
      kind: 'FULL',
      origin: 'FILE',
      path: 'Heat (1995)/Heat.en.srt',
      filmId: null,
      filmTitle: null,
      state: 'unmatched',
    };
    installFetch((method, url) => {
      if (url === '/api/films/1') return respond(film);
      if (url === '/api/admin/subtitles' && method === 'GET') return respond([own]);
      if (url === '/api/admin/subtitles/21/attach') {
        film.editions[0].fullSubtitle = { source: 'SIDECAR', version: 1 };
        return respond(own);
      }
      return null;
    });
    renderApp('/films/1');
    const fix = await fixButton();
    await userEvent.click(fix);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Add my own file…' }));
    await userEvent.click(await within(dialog).findByRole('radio', { name: /Heat\.en\.srt/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Attach' }));
    // The page behind now has a Subtitles select instead of "None for this film".
    await waitFor(() => expect(screen.queryByText('None for this film')).not.toBeInTheDocument());

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(fix).toHaveFocus());
  });

  it('settles the film’s forced subtitles from the panel: the picker behind it follows, and it can be undone', async () => {
    const requests = serve((film) => {
      film.editions[0].subtitleStreams = film.editions[0].subtitleStreams.map((s) => ({
        ...s,
        forced: true,
      }));
    });
    renderApp('/films/1');
    await userEvent.click(await fixButton());
    const dialog = await screen.findByRole('dialog');
    const picker = screen.getByRole('combobox', { name: 'Subtitles' });
    expect(
      within(picker).getByRole('option', { name: 'Off · forced when needed' }),
    ).toBeInTheDocument();

    await userEvent.click(
      await within(dialog).findByRole('button', {
        name: 'Not needed: forced subtitles, Heat',
      }),
    );

    expect(
      await within(dialog).findByText('You marked this film as not needing forced subtitles.'),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        within(picker).queryByRole('option', { name: 'Off · forced when needed' }),
      ).not.toBeInTheDocument(),
    );
    expect(requests).toContain('PUT /api/admin/films/1/forced-need');

    await userEvent.click(
      within(dialog).getByRole('button', {
        name: 'Let CineFilm decide: forced subtitles, Heat',
      }),
    );

    expect(
      await within(dialog).findByRole('button', {
        name: 'Not needed: forced subtitles, Heat',
      }),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        within(picker).getByRole('option', { name: 'Off · forced when needed' }),
      ).toBeInTheDocument(),
    );
  });
});
