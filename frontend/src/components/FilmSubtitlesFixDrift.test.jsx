import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, respond } from '../test/mockApi.jsx';
import FilmSubtitlesFix from './FilmSubtitlesFix.jsx';

afterEach(() => {
  vi.unstubAllGlobals();
});

const base = fixtures.adminSubtitles[5];
// 120 minutes: a 4% drift is 4.8, so about 5 minutes by the end.
const film = { id: 6, title: 'Blade Runner', year: 1982, runtimes: { 61: 7_200_000 } };
const NAME = 'Blade.Runner.1982.1080p';

const flagged = (drift) => ({
  ...base,
  id: 6,
  editionId: 61,
  origin: 'OPENSUBTITLES',
  release: NAME,
  served: true,
  ownerAttached: false,
  replacedByDownload: false,
  drift,
});
const corrected = () => flagged({ direction: 'SLOW', percent: 4, corrected: true, reason: null });
const reportOnly = () =>
  flagged({ direction: 'FAST', percent: 4, corrected: false, reason: 'REPORT_ONLY' });
const undone = () => flagged({ direction: 'SLOW', percent: 4, corrected: false, reason: 'UNDONE' });

/**
 * A server that keeps the list of `rows`. `onUndo()` answers each POST with the updated row (the list then holds it, as
 * the server's would) or a failing Response, or a promise of either.
 */
function serve(rows, onUndo = () => null) {
  const list = [...rows];
  const requests = [];
  installFetch((method, url) => {
    if (url === '/api/admin/subtitles') return respond(structuredClone(list));
    const match = url.match(/^\/api\/admin\/subtitles\/(\d+)\/drift-undo$/);
    if (match && method === 'POST') {
      requests.push(Number(match[1]));
      return Promise.resolve(onUndo()).then((answer) => {
        if (answer instanceof Response) return answer;
        list[list.findIndex((r) => r.id === answer.id)] = answer;
        return respond(structuredClone(answer));
      });
    }
    return null;
  });
  return requests;
}

function Host({ film: shown = film }) {
  const [opener, setOpener] = useState(null);
  return (
    <MemoryRouter>
      <button type="button" onClick={(event) => setOpener({ el: event.currentTarget })}>
        Open the fixer
      </button>
      {opener ? (
        <FilmSubtitlesFix film={shown} opener={opener.el} onClose={() => setOpener(null)} />
      ) : null}
    </MemoryRouter>
  );
}

async function open() {
  render(<Host />);
  await userEvent.click(screen.getByRole('button', { name: 'Open the fixer' }));
  const dialog = await screen.findByRole('dialog', { name: 'Blade Runner (1982)' });
  await within(dialog).findByRole('list', { name: 'Subtitle files for this film' });
  return dialog;
}

describe('FilmSubtitlesFix: the drift check line', () => {
  it('says a corrected flag in one line, with an Undo', async () => {
    serve([corrected()]);
    const dialog = await open();

    expect(
      within(dialog).getByText(
        'Subtitles drifted late (about 5 minutes by the end); CineFilm has fixed their timing.',
      ),
    ).toBeInTheDocument();
    const undo = within(dialog).getByRole('button', { name: `Undo: drift check, ${NAME}` });
    expect(undo).toHaveAccessibleDescription(
      'Turns the drift check off for this file: it won’t be corrected now or later.',
    );
  });

  it('says why a flag is not corrected', async () => {
    serve([reportOnly()]);
    const dialog = await open();

    expect(
      within(dialog).getByText(
        'Subtitles drift early (about 5 minutes by the end); not fixed yet, as the drift check only reports.',
      ),
    ).toBeInTheDocument();
  });

  it('leaves out the minutes when the file’s edition has no running time', async () => {
    serve([{ ...corrected(), editionId: 99 }]);
    const dialog = await open();

    expect(
      await within(dialog).findByText('Subtitles drifted late; CineFilm has fixed their timing.'),
    ).toBeInTheDocument();
  });

  it('leaves out the minutes when the film’s running time is not known', async () => {
    serve([corrected()]);
    render(<Host film={{ id: 6, title: 'Blade Runner', year: 1982 }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open the fixer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Blade Runner (1982)' });

    expect(
      await within(dialog).findByText('Subtitles drifted late; CineFilm has fixed their timing.'),
    ).toBeInTheDocument();
  });

  it('shows no line and no Undo for a file the server did not flag, nor for the owner’s file', async () => {
    serve([
      { ...corrected(), drift: null },
      { ...base, id: 7, origin: 'FILE', path: 'Blade Runner (1982)/Blade Runner.en.forced.srt' },
    ]);
    const dialog = await open();

    expect(within(dialog).queryByText(/^Subtitles drift/)).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /drift check/i })).not.toBeInTheDocument();
  });

  it('keeps the line, as "you undid the fix", and offers no second Undo once undone', async () => {
    serve([undone()]);
    const dialog = await open();

    expect(
      within(dialog).getByText(
        'Subtitles drift late (about 5 minutes by the end); not fixed: you undid the fix.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument();
  });

  it('posts the Undo for the row, then shows the server’s answer and says so', async () => {
    const requests = serve([corrected()], () => undone());
    const dialog = await open();

    await userEvent.click(
      within(dialog).getByRole('button', { name: `Undo: drift check, ${NAME}` }),
    );

    expect(
      await within(dialog).findByText(
        'Subtitles drift late (about 5 minutes by the end); not fixed: you undid the fix.',
      ),
    ).toBeInTheDocument();
    expect(requests).toEqual([6]);
    expect(within(dialog).queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument();
    expect(within(dialog).getByText('The drift check is off for this file.')).toBeInTheDocument();
  });

  it('undoes an uncorrected (report only) line: the notice, and the line then reads "you undid the fix"', async () => {
    const requests = serve([reportOnly()], () =>
      flagged({ direction: 'FAST', percent: 4, corrected: false, reason: 'UNDONE' }),
    );
    const dialog = await open();

    await userEvent.click(within(dialog).getByRole('button', { name: /^Undo: drift check/ }));

    expect(
      await within(dialog).findByText(
        'Subtitles drift early (about 5 minutes by the end); not fixed: you undid the fix.',
      ),
    ).toBeInTheDocument();
    expect(requests).toEqual([6]);
    expect(within(dialog).getByText('The drift check is off for this file.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument();
  });

  it('shows the server’s refusal and leaves the line and the Undo as they were', async () => {
    serve([corrected()], () => respond({ error: 'Subtitles are being changed' }, 409));
    const dialog = await open();

    await userEvent.click(within(dialog).getByRole('button', { name: /^Undo: drift check/ }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Subtitles are being changed',
    );
    expect(
      within(dialog).getByText(
        'Subtitles drifted late (about 5 minutes by the end); CineFilm has fixed their timing.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Undo: drift check/ })).toBeInTheDocument();
  });

  it('does nothing when pressed while another action runs', async () => {
    let finish;
    const requests = serve(
      [corrected(), { ...corrected(), id: 8, release: 'Other' }],
      () =>
        new Promise((resolve) => {
          finish = () => resolve(undone());
        }),
    );
    const dialog = await open();
    const [first, second] = within(dialog).getAllByRole('button', { name: /^Undo: drift check/ });

    await userEvent.click(first);
    await userEvent.click(second);
    finish();

    expect(await within(dialog).findByText(/you undid the fix/)).toBeInTheDocument();
    expect(requests).toEqual([6]);
  });
});
