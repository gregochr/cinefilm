import { readFileSync } from 'node:fs';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFetch, respond } from '../test/mockApi.jsx';
import FixMatchPanel from './FixMatchPanel.jsx';
import { FADE_MS } from './useDialog.js';
import { partsOf } from '../test/meta.js';

const item = { filmId: 31, title: 'The Wicker Man', files: ['The Wicker Man.m4v'] };
const isApply = (m, url) => m === 'POST' && url === '/api/admin/films/31/match';
const applied = { filmId: 31, joined: false };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(route) {
  installFetch(route);
  const onApplied = vi.fn();
  const onClose = vi.fn();
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const view = render(<FixMatchPanel item={item} onApplied={onApplied} onClose={onClose} />);
  const dialog = screen.getByRole('dialog', { name: 'Fix match' });
  await user.click((await within(dialog).findAllByRole('radio'))[0]);
  return { dialog, user, onApplied, onClose, unmount: view.unmount };
}

const settle = () => act(async () => vi.advanceTimersByTimeAsync(FADE_MS * 3));

describe('FixMatchPanel look', () => {
  it('gives its fields and the picked result no line, and 48px fields (real stylesheets)', async () => {
    const style = document.createElement('style');
    style.textContent = ['browse.css', 'editeditions.css']
      .map((file) => readFileSync(`src/styles/${file}`, 'utf8'))
      .join('\n');
    document.head.appendChild(style);
    try {
      const { dialog } = await open(() => null);
      const field = within(dialog).getByRole('searchbox', { name: 'Search TMDB' });
      expect(getComputedStyle(field).borderTopColor).toBe('rgba(0, 0, 0, 0)');
      expect(getComputedStyle(field).height).toBe('48px');
      const picked = within(dialog).getAllByRole('radio')[0].labels[0];
      expect(getComputedStyle(picked).borderTopColor).toBe('rgba(0, 0, 0, 0)');
    } finally {
      style.remove();
    }
  });
});

describe('FixMatchPanel reports once', () => {
  it('reports an apply at once, and Esc and the close button during the fade change nothing', async () => {
    const { dialog, user, onApplied, onClose } = await open((m, url) =>
      isApply(m, url) ? respond(applied) : null,
    );

    await user.click(within(dialog).getByRole('button', { name: 'Use this match' }));
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onApplied).toHaveBeenCalledWith(applied, false);
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled(); // the fade is still running
    await settle();

    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('an unmount during the fade still leaves the apply reported once and never closes', async () => {
    const { dialog, user, onApplied, onClose, unmount } = await open((m, url) =>
      isApply(m, url) ? respond(applied) : null,
    );

    await user.click(within(dialog).getByRole('button', { name: 'Use this match' }));
    unmount();
    await settle();

    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Cancel, then Esc during the fade, then the apply lands: each runs once', async () => {
    let release;
    const slow = new Promise((resolve) => {
      release = resolve;
    });
    const { dialog, user, onApplied, onClose } = await open((m, url) =>
      isApply(m, url) ? slow : null,
    );
    await user.click(within(dialog).getByRole('button', { name: 'Use this match' }));

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await user.keyboard('{Escape}');
    await act(async () => release(respond(applied)));
    // Reported at once; the close waits for the end of the fade.
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onApplied).toHaveBeenCalledWith(applied, false);
    expect(onClose).not.toHaveBeenCalled();
    await settle();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApplied).toHaveBeenCalledTimes(1);
  });

  it('an apply that lands after the dialog unmounted is still reported, and nothing is closed', async () => {
    let release;
    const slow = new Promise((resolve) => {
      release = resolve;
    });
    const { dialog, user, onApplied, onClose, unmount } = await open((m, url) =>
      isApply(m, url) ? slow : null,
    );
    await user.click(within(dialog).getByRole('button', { name: 'Use this match' }));

    unmount();
    await act(async () => release(respond(applied)));
    await settle();

    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('FixMatchPanel file line', () => {
  it('describes a film of several files with commas, and shows each as its own item', () => {
    installFetch();
    render(
      <FixMatchPanel
        item={{ ...item, files: ['A.m4v', 'B.m4v'] }}
        onApplied={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Fix match' });
    expect(dialog).toHaveAccessibleDescription('File: A.m4v, B.m4v');
    expect(partsOf(dialog)).toEqual(['File: A.m4v', 'B.m4v']);
  });

  it('shows the file line for a film with files, and none (nor a description) without', () => {
    installFetch();
    const { unmount } = render(<FixMatchPanel item={item} onApplied={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText(/^File: The Wicker Man\.m4v/)).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Fix match' })).toHaveAttribute('aria-describedby');
    unmount();

    render(
      <FixMatchPanel
        item={{ filmId: 31, title: 'The Wicker Man' }}
        onApplied={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByText(/^File:/)).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Fix match' })).not.toHaveAttribute(
      'aria-describedby',
    );
  });
});

describe('FixMatchPanel current match and join', () => {
  const results = [
    { tmdbId: 1, title: 'First', year: 2001, inLibrary: false },
    { tmdbId: 2, title: 'Second', year: 2002, inLibrary: true },
    { tmdbId: 3, title: 'Third', year: 2003, inLibrary: false },
  ];
  const WARNING =
    'You already have this film. The two become one film with separate editions, and watch progress is kept.';

  async function openWith(extra) {
    installFetch((m, url) =>
      url.startsWith('/api/admin/films/31/match?')
        ? respond({ results, currentTmdbId: 1, ...extra })
        : null,
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<FixMatchPanel item={item} onApplied={vi.fn()} onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Fix match' });
    await within(dialog).findByRole('radio', { name: /^First/ });
    return { dialog, user };
  }

  it('cannot pick the current match, and says why in its name', async () => {
    const { dialog } = await openWith();

    expect(
      within(dialog).getByRole('radio', { name: 'First (2001), Matched to this now' }),
    ).toBeDisabled();
    expect(within(dialog).getByRole('radio', { name: 'Third (2003)' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Use this match' })).toBeDisabled();
  });

  it('shows the suggestion and the library note as separate items, both in the name', async () => {
    const { dialog } = await openWith({ suggestedTmdbId: 2, suggestedBecause: 'runtime' });

    const radio = within(dialog).getByRole('radio', {
      name: 'Second (2002), Same length as your file, Already in your library',
    });
    const notes = within(radio.labels[0])
      .getAllByTestId('meta-part')
      .map((part) => part.textContent);
    expect(notes).toEqual(['Same length as your file', 'Already in your library']);
  });

  it('warns of a join only while a film already held is picked, and the button says so', async () => {
    const { dialog, user } = await openWith();
    const note = within(dialog).getByRole('status');
    expect(note).toBeEmptyDOMElement();

    await user.click(within(dialog).getByRole('radio', { name: /^Second/ }));
    expect(note).toHaveTextContent(WARNING);
    expect(within(dialog).getByRole('button', { name: 'Join the films' })).toBeEnabled();

    await user.click(within(dialog).getByRole('radio', { name: /^Third/ }));
    expect(note).toBeEmptyDOMElement();
    expect(within(dialog).getByRole('button', { name: 'Use this match' })).toBeEnabled();
  });
});
