import { useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFetch, respond } from '../test/mockApi.jsx';
import FilmSubtitlesFix from './FilmSubtitlesFix.jsx';

afterEach(() => {
  vi.unstubAllGlobals();
});

const NOT_NEEDED_NAME = 'Not needed: forced subtitles, Rocky IV';
const DECIDE_NAME = 'Let CineFilm decide: forced subtitles, Rocky IV';

/** A server with no subtitle files; `answer` may return a Response (or a promise of one) for the forced-need PUT. */
function serve(answer = () => null) {
  const puts = [];
  installFetch((method, url, init) => {
    if (url === '/api/admin/subtitles') return respond([]);
    if (method === 'PUT' && url === '/api/admin/films/4/forced-need') {
      puts.push(JSON.parse(init.body));
      return answer() ?? respond({ filmId: 4 });
    }
    return null;
  });
  return puts;
}

function Host({ forcedNotNeeded = false, onChanged }) {
  const [opener, setOpener] = useState(null);
  return (
    <MemoryRouter>
      <button type="button" onClick={(event) => setOpener({ el: event.currentTarget })}>
        Open the fixer
      </button>
      {opener ? (
        <FilmSubtitlesFix
          film={{ id: 4, title: 'Rocky IV', year: 1985, forcedNotNeeded }}
          opener={opener.el}
          onChanged={onChanged}
          onClose={() => setOpener(null)}
        />
      ) : null}
    </MemoryRouter>
  );
}

async function open({ forcedNotNeeded = false, onChanged = vi.fn() } = {}) {
  render(<Host forcedNotNeeded={forcedNotNeeded} onChanged={onChanged} />);
  await userEvent.click(screen.getByRole('button', { name: 'Open the fixer' }));
  const dialog = await screen.findByRole('dialog', { name: 'Rocky IV (1985)' });
  await within(dialog).findByText('CineFilm has no subtitle file for this film yet.');
  return { dialog, onChanged };
}

describe('FilmSubtitlesFix: the forced-subtitles choice', () => {
  it('shows "Not needed" with its hint on a film with no subtitle files, before "Add my own file…"', async () => {
    serve();
    const { dialog } = await open();

    const button = within(dialog).getByRole('button', { name: NOT_NEEDED_NAME });
    expect(button).toHaveTextContent('Not needed');
    expect(button).toHaveAccessibleDescription(
      'No foreign scenes, or they’re burned into the picture. Marks it done and stops asking.',
    );
    expect(
      within(dialog).queryByRole('button', { name: /^Let CineFilm decide/ }),
    ).not.toBeInTheDocument();
    const add = within(dialog).getByRole('button', { name: 'Add my own file…' });
    expect(button.compareDocumentPosition(add)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('saves NOT_NEEDED for this film, reads the film again, says so, and offers Let CineFilm decide', async () => {
    const puts = serve();
    const { dialog, onChanged } = await open();

    await userEvent.click(within(dialog).getByRole('button', { name: NOT_NEEDED_NAME }));

    const notice = await within(dialog).findByText(
      'Marked not needed: no forced subtitles will play for this film.',
    );
    await waitFor(() => expect(notice).toHaveFocus());
    expect(puts).toEqual([{ choice: 'NOT_NEEDED' }]);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(
      within(dialog).getByText('You marked this film as not needing forced subtitles.'),
    ).toBeVisible();
    const decide = within(dialog).getByRole('button', { name: DECIDE_NAME });
    expect(decide).toHaveAccessibleDescription(
      'Forgets your choice; CineFilm decides from the film’s languages again.',
    );
    expect(within(dialog).queryByRole('button', { name: NOT_NEEDED_NAME })).not.toBeInTheDocument();
  });

  it('shows the status line and Let CineFilm decide when the film already says not needed', async () => {
    serve();
    const { dialog } = await open({ forcedNotNeeded: true });

    expect(
      within(dialog).getByText('You marked this film as not needing forced subtitles.'),
    ).toBeVisible();
    expect(within(dialog).getByRole('button', { name: DECIDE_NAME })).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: NOT_NEEDED_NAME })).not.toBeInTheDocument();
  });

  it('Let CineFilm decide sends null, reads the film again and brings "Not needed" back', async () => {
    const puts = serve();
    const { dialog, onChanged } = await open({ forcedNotNeeded: true });

    await userEvent.click(within(dialog).getByRole('button', { name: DECIDE_NAME }));

    const notice = await within(dialog).findByText(
      'CineFilm decides about forced subtitles for this film again.',
    );
    await waitFor(() => expect(notice).toHaveFocus());
    expect(puts).toEqual([{ choice: null }]);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole('button', { name: NOT_NEEDED_NAME })).toBeVisible();
    expect(
      within(dialog).queryByText('You marked this film as not needing forced subtitles.'),
    ).not.toBeInTheDocument();
  });

  it('can be chosen, undone and chosen again in one visit', async () => {
    const puts = serve();
    const { dialog } = await open();

    await userEvent.click(within(dialog).getByRole('button', { name: NOT_NEEDED_NAME }));
    await userEvent.click(await within(dialog).findByRole('button', { name: DECIDE_NAME }));
    await userEvent.click(await within(dialog).findByRole('button', { name: NOT_NEEDED_NAME }));

    expect(await within(dialog).findByRole('button', { name: DECIDE_NAME })).toBeVisible();
    expect(puts).toEqual([{ choice: 'NOT_NEEDED' }, { choice: null }, { choice: 'NOT_NEEDED' }]);
  });

  it('shows the server’s refusal and leaves the choice, the film and the focus as they were', async () => {
    serve(() => respond({ error: 'Subtitles are being changed' }, 409));
    const { dialog, onChanged } = await open();
    const button = within(dialog).getByRole('button', { name: NOT_NEEDED_NAME });

    await userEvent.click(button);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Subtitles are being changed',
    );
    expect(onChanged).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: NOT_NEEDED_NAME })).toBe(button);
    expect(button).toHaveFocus();
    expect(
      within(dialog).queryByText('You marked this film as not needing forced subtitles.'),
    ).not.toBeInTheDocument();
  });

  it('is aria-disabled while it saves and a second press does nothing', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const puts = serve(() => gate.then(() => respond({ filmId: 4 })));
    const { dialog } = await open();
    const button = within(dialog).getByRole('button', { name: NOT_NEEDED_NAME });

    await userEvent.click(button);
    await userEvent.click(button);

    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toBeEnabled();
    expect(puts).toEqual([{ choice: 'NOT_NEEDED' }]);
    await act(async () => release());
    expect(await within(dialog).findByRole('button', { name: DECIDE_NAME })).toBeVisible();
  });

  it('gives every button in the panel its own accessible name', async () => {
    serve();
    const { dialog } = await open({ forcedNotNeeded: true });

    const labels = within(dialog)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toEqual(['Close', DECIDE_NAME, 'Add my own file…']);
  });
});
