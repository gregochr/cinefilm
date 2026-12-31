import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App.jsx';
import { FADE_MS } from '../components/useDialog.js';
import { fixtures, installFetch, owner, renderApp, respond } from '../test/mockApi.jsx';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const APPLY = '/api/admin/films/1/match';
// Invented titles over the shared fixtures' shape.
const FIRST = { ...fixtures.heat, title: 'Paper Harbour' };
const SURVIVOR = { ...fixtures.bladeRunner, title: 'Quiet Orchard' };

/**
 * Film 1's reads and applies; an apply is answered with `applied`, or held until `release` when there is none.
 * `film` gives the answer to each read of film 1.
 */
function serve(applied, film = () => FIRST) {
  const seen = { reads: 0, release: null };
  seen.fetch = installFetch((m, url) => {
    if (url === '/api/films/1') {
      seen.reads += 1;
      return respond(film(seen.reads));
    }
    if (url === '/api/films/6') return respond(SURVIVOR);
    if (m !== 'POST' || url !== APPLY) return null;
    if (applied) return respond(applied);
    return new Promise((resolve) => {
      seen.release = (answer) => resolve(respond(answer));
    });
  });
  return seen;
}

/** Opens the dialog on the open film page and picks a result that is not yet applied. */
async function openAndPick() {
  const button = await screen.findByRole('button', { name: 'Fix match…' });
  await userEvent.click(button);
  const dialog = await screen.findByRole('dialog', { name: 'Fix match' });
  await userEvent.click((await within(dialog).findAllByRole('radio'))[0]);
  return { button, dialog };
}

const apply = (dialog) =>
  userEvent.click(within(dialog).getByRole('button', { name: 'Use this match' }));

/** A back button and the address beside the app, to see where the page went and what Back returns to. */
function Probe() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <p data-testid="location">{pathname}</p>
      <button type="button" onClick={() => navigate(-1)}>
        Probe back
      </button>
      <button type="button" onClick={() => navigate('/collections')}>
        Probe away
      </button>
    </>
  );
}

function renderWithHistory() {
  render(
    <MemoryRouter initialEntries={['/collections', '/films/1']} initialIndex={1}>
      <App initialIdentity={{ name: owner.name, role: owner.role }} />
      <Probe />
    </MemoryRouter>,
  );
}

const at = () => screen.getByTestId('location').textContent;

describe('Film detail: Fix match…', () => {
  it('opens the dialog for this film, and closing it returns focus to the button', async () => {
    const seen = serve();
    renderApp('/films/1');
    const { button } = await openAndPick();

    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    expect(seen.fetch.mock.calls.map((c) => c[0])).toContain(`${APPLY}?query=Paper+Harbour`);
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(button).toHaveFocus();
  });

  it('is not offered to a viewer', async () => {
    const friend = { authenticated: true, name: 'friend', role: 'VIEWER' };
    installFetch((m, url) => {
      if (url === '/api/films/1') return respond(FIRST);
      return url === '/api/session' ? respond(friend) : null;
    });
    renderApp('/films/1', { identity: { name: 'friend', role: 'VIEWER' } });

    await screen.findByRole('heading', { name: FIRST.title });

    expect(screen.queryByRole('button', { name: 'Fix match…' })).not.toBeInTheDocument();
  });

  it('a rematch reads the film again and says Match changed', async () => {
    const seen = serve({ filmId: 1, joined: false });
    renderApp('/films/1');
    const { dialog } = await openAndPick();
    const before = seen.reads;

    await apply(dialog);

    expect(await screen.findByText('Match changed')).toBeInTheDocument();
    await waitFor(() => expect(seen.reads).toBe(before + 1));
  });

  it('a rematch in the same collection asks for its films again', async () => {
    const collection = { id: 1, name: 'Harbour Collection' };
    const part = (id, title) => ({
      owned: true,
      film: { ...fixtures.collection.parts[0].film, id, title },
    });
    let changed = false;
    installFetch((m, url) => {
      if (url === '/api/films/1') return respond({ ...FIRST, collection });
      if (url === '/api/collections/1') {
        const title = changed ? 'Harbour Lights' : 'Harbour Nights';
        return respond({ ...collection, parts: [part(1, title)] });
      }
      if (m !== 'POST' || url !== APPLY) return null;
      changed = true;
      return respond({ filmId: 1, joined: false });
    });
    renderApp('/films/1');
    const list = await screen.findByRole('list', { name: 'In your library' });
    expect(within(list).getByRole('link', { name: /Harbour Nights/ })).toBeInTheDocument();
    const { dialog } = await openAndPick();

    await apply(dialog);

    expect(await within(list).findByRole('link', { name: /Harbour Lights/ })).toBeInTheDocument();
    expect(within(list).queryByRole('link', { name: /Harbour Nights/ })).not.toBeInTheDocument();
  });

  it('a new title shows on the page and starts no other search, the dialog still closing', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const seen = serve(null, (read) =>
      read === 1 ? FIRST : { ...FIRST, title: 'Amber Causeway' },
    );
    renderApp('/films/1');
    const { dialog } = await openAndPick();
    await apply(dialog);
    // The fade is held, so the dialog is still there when the new title arrives.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    await act(async () => seen.release({ filmId: 1, joined: false }));
    await act(async () => {});

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Amber Causeway');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const searches = seen.fetch.mock.calls.filter((c) => c[0].startsWith(`${APPLY}?`));
    expect(searches.map((c) => c[0])).toEqual([`${APPLY}?query=Paper+Harbour`]);
  });

  it('a join gives this page way to the surviving film, so Back does not return to it', async () => {
    serve({ filmId: 6, joined: true });
    renderWithHistory();
    const { dialog } = await openAndPick();

    await apply(dialog);

    expect(await screen.findByRole('heading', { name: SURVIVOR.title })).toBeInTheDocument();
    expect(at()).toBe('/films/6');
    await userEvent.click(screen.getByRole('button', { name: 'Probe back' }));
    expect(at()).toBe('/collections');
  });

  it.each([
    ['a rematch', { filmId: 1, joined: false }],
    ['a join', { filmId: 6, joined: true }],
  ])('%s that lands after the person left the page moves them nowhere', async (_, answer) => {
    const seen = serve();
    renderWithHistory();
    const { dialog } = await openAndPick();
    await apply(dialog);
    await userEvent.click(screen.getByRole('button', { name: 'Probe away' }));
    const before = seen.reads;

    await act(async () => seen.release(answer));

    expect(at()).toBe('/collections');
    expect(seen.reads).toBe(before);
    expect(screen.queryByText('Match changed')).not.toBeInTheDocument();
  });
});

describe('Film detail: Fix match… cancelled while it applies', () => {
  async function applyThenCancel() {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const seen = serve();
    renderWithHistory();
    const { dialog } = await openAndPick();
    await apply(dialog);
    await screen.findByRole('button', { name: 'Applying…' });
    // The fade is held on a fake clock, so "during the fade" does not depend on real time passing.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    return seen;
  }

  const fade = () => act(async () => vi.advanceTimersByTimeAsync(FADE_MS));

  it.each(['during the fade', 'once the dialog has gone'])(
    'a rematch that lands %s is read but says nothing',
    async (when) => {
      const seen = await applyThenCancel();
      if (when !== 'during the fade') await fade();
      const before = seen.reads;

      await act(async () => seen.release({ filmId: 1, joined: false }));
      await vi.waitFor(() => expect(seen.reads).toBe(before + 1));
      await fade();

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.queryByText('Match changed')).not.toBeInTheDocument();
    },
  );

  it('a reopened dialog keeps its own search and pick when the first apply lands', async () => {
    const seen = serve(null, (read) =>
      read === 1 ? FIRST : { ...FIRST, title: 'Amber Causeway' },
    );
    renderApp('/films/1');
    const first = await openAndPick();
    await apply(first.dialog);
    await userEvent.click(within(first.dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Fix match…' }));
    const dialog = screen.getByRole('dialog', { name: 'Fix match' });
    const box = within(dialog).getByRole('searchbox', { name: 'Search TMDB' });
    await userEvent.clear(box);
    await userEvent.type(box, 'Stone Ferry{Enter}');
    const pick = (await within(dialog).findAllByRole('radio'))[1];
    await userEvent.click(pick);

    await act(async () => seen.release({ filmId: 1, joined: false }));

    expect(await screen.findByRole('heading', { name: 'Amber Causeway' })).toBeInTheDocument();
    expect(box).toHaveValue('Stone Ferry');
    expect(pick).toBeChecked();
    const searches = seen.fetch.mock.calls.filter((c) => c[0].startsWith(`${APPLY}?`));
    // One as each dialog opened, and the typed one: none for the new title.
    expect(searches.map((c) => c[0])).toEqual([
      `${APPLY}?query=Paper+Harbour`,
      `${APPLY}?query=Paper+Harbour`,
      `${APPLY}?query=Stone+Ferry`,
    ]);
  });

  it('a join that lands after Cancel still moves to the surviving film, which is all that is left', async () => {
    const seen = await applyThenCancel();
    await fade();

    await act(async () => seen.release({ filmId: 6, joined: true }));

    await vi.waitFor(() => expect(at()).toBe('/films/6'));
  });
});
