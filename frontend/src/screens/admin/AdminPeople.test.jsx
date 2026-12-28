import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App.jsx';
import { announceSignedOut } from '../../api/client.js';
import { ADMIN_TIMEOUT_MS } from '../../api/timeout.js';
import { installFetch, owner, renderApp, respond } from '../../test/mockApi.jsx';
import { applyMediaRules } from '../../test/mediaRules.js';

process.env.TZ = 'Europe/London';
// The page reads the clock to say whether access has ended.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-10T12:00:00Z') }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const PASSWORD = 'abcd-efgh-jkmn-pqrs';
const viewer = (id, name, over) => ({
  id,
  name,
  createdAt: '2026-12-01T12:00:00Z',
  disabled: false,
  accessUntil: null,
  signedIn: false,
  ...over,
});

/** A stand-in for the People routes; `answers['METHOD path']` replaces one answer. */
function server(people = [viewer(2, 'Robin'), viewer(3, 'Sam')], answers = {}) {
  const state = { people: [...people], sent: [], signals: [] };
  installFetch((method, url, init) => {
    const path = new URL(url, 'http://test.local').pathname;
    if (!path.startsWith('/api/admin/people')) return null;
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (method !== 'GET') state.sent.push([method, path, body]);
    if (method !== 'GET') state.signals.push(init.signal);
    const own = answers[`${method} ${path}`];
    if (own) return own(state);
    if (path.endsWith('/sign-ins')) return respond({ events: [], total: 0 });
    const id = Number(path.split('/')[4]);
    const found = state.people.find((p) => p.id === id);
    if (method === 'GET') return respond({ people: state.people });
    if (method === 'DELETE') {
      state.people = state.people.filter((p) => p !== found);
      return respond(null, 204);
    }
    if (path === '/api/admin/people') {
      const person = viewer(9, body.name);
      state.people.push(person);
      return respond({ person, password: PASSWORD }, 201);
    }
    if (path.endsWith('/password')) return respond({ person: found, password: PASSWORD });
    if (path.endsWith('/disable')) found.disabled = true;
    else if (path.endsWith('/enable')) found.disabled = false;
    else found.accessUntil = body.accessUntil;
    return respond(found);
  });
  return state;
}

const button = (name) => screen.getByRole('button', { name });
const heading = (name) => screen.queryByRole('heading', { level: 3, name });
const dialog = () => screen.queryByRole('dialog');
const ready = () => screen.findByRole('heading', { level: 3, name: 'Robin' });
const addName = async (name) => {
  await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), name);
  await userEvent.click(button('Add viewer'));
};

describe('AdminPeople', () => {
  it('shows a skeleton, then the viewers', async () => {
    server();
    renderApp('/admin/people');
    expect(screen.getByRole('status', { name: 'Loading the viewers' })).toBeInTheDocument();
    expect(await ready()).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'People' })).toBeInTheDocument();
    expect(heading('Sam')).toBeInTheDocument();
  });

  it.each([
    ['(max-width: 440px)', 'a phone'],
    ['(min-width: 441px)', 'a wide screen'],
  ])('with none, says what a viewer is once under %s (%s)', async (query) => {
    const remove = applyMediaRules(query);
    try {
      server([]);
      renderApp('/admin/people');
      await screen.findByText('No viewers yet.');
      const shown = screen
        .getAllByText(/A viewer is someone else/)
        .filter((element) => getComputedStyle(element).display !== 'none');
      expect(shown).toHaveLength(1);
    } finally {
      remove();
    }
  });

  it('says on a phone too what the other refused tries are', async () => {
    const remove = applyMediaRules('(max-width: 440px)');
    try {
      server([]);
      renderApp('/admin/people');

      const why = await screen.findByText(/^What matches no viewer/);
      expect(getComputedStyle(why).display).not.toBe('none');
    } finally {
      remove();
    }
  });

  it('offers a retry when the list cannot be read', async () => {
    let fail = true;
    server(undefined, {
      'GET /api/admin/people': (state) =>
        fail ? respond(null, 500) : respond({ people: state.people }),
    });
    renderApp('/admin/people');
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the viewers.');
    fail = false;
    await userEvent.click(button('Try again'));
    expect(await ready()).toBeInTheDocument();
  });

  it('adds a viewer, shows the password once and forgets it on Done', async () => {
    const state = server();
    renderApp('/admin/people');
    await ready();
    await addName('Alex');

    expect(await screen.findByRole('dialog', { name: 'Password for Alex' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Password' })).toHaveValue(PASSWORD);
    expect(state.sent).toEqual([
      ['POST', '/api/admin/people', { name: 'Alex', accessUntil: null }],
    ]);
    expect(state.signals).not.toContain(undefined); // what a timeout aborts
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(PASSWORD);

    await userEvent.click(button('Done'));
    await waitFor(() => expect(dialog()).not.toBeInTheDocument());
    expect(screen.queryByDisplayValue(PASSWORD)).not.toBeInTheDocument();
    expect(button('Add viewer')).toHaveFocus();
    expect(await screen.findByRole('heading', { level: 3, name: 'Alex' })).toBeInTheDocument();
  });

  it('shows a taken name at the field and reads the list again', async () => {
    server([viewer(2, 'Robin')], {
      'POST /api/admin/people': (state) => {
        state.people.push(viewer(9, 'Alex'));
        return respond({ error: 'That name is taken' }, 409);
      },
    });
    renderApp('/admin/people');
    await ready();
    await addName('Alex');
    expect(await screen.findByRole('alert')).toHaveTextContent('That name is taken');
    expect(await screen.findByRole('heading', { level: 3, name: 'Alex' })).toBeInTheDocument();
    expect(dialog()).not.toBeInTheDocument();
  });

  it('puts the first refused date’s words at the date, and focus on it', async () => {
    server(undefined, {
      'POST /api/admin/people': () => respond({ error: 'accessUntil must be in the future' }, 400),
    });
    renderApp('/admin/people');
    await ready();
    await userEvent.type(screen.getByLabelText('Access ends (optional)'), '2001-01-03');
    await addName('Alex');
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose today or a later date.');
    expect(screen.getByLabelText('Access ends (optional)')).toHaveFocus();
  });

  it('when a create’s answer is lost, reads the list again and says how to get a password', async () => {
    server([viewer(2, 'Robin')], {
      'POST /api/admin/people': (state) => {
        state.people.push(viewer(9, 'Alex'));
        return respond(null, 502);
      },
    });
    renderApp('/admin/people');
    await ready();
    await addName('Alex');
    expect(await screen.findByRole('alert')).toHaveTextContent('Alex may or may not have been');
    expect(await screen.findByRole('heading', { level: 3, name: 'Alex' })).toBeInTheDocument();
  });

  it('makes a new password after confirming, and returns focus to its button', async () => {
    const state = server();
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('New password… Robin'));
    expect(state.sent).toEqual([]);
    await userEvent.click(button('Make a new password'));

    expect(await screen.findByRole('dialog', { name: 'Password for Robin' })).toBeInTheDocument();
    expect(state.sent).toEqual([['POST', '/api/admin/people/2/password', undefined]]);
    expect(state.signals).not.toContain(undefined);
    await userEvent.click(button('Done'));
    await waitFor(() => expect(button('New password… Robin')).toHaveFocus());
  });

  it('keeps the confirmation open when a new password’s answer is lost', async () => {
    server(undefined, { 'POST /api/admin/people/2/password': () => respond(null, 500) });
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('New password… Robin'));
    await userEvent.click(button('Make a new password'));
    expect(await screen.findByRole('alert')).toHaveTextContent('password may have changed');
    expect(button('Make a new password')).toBeInTheDocument();
  });

  it('sends one write at a time across viewers', async () => {
    let release;
    const state = server(undefined, {
      'POST /api/admin/people/2/disable': () =>
        new Promise((resolve) => (release = () => resolve(respond(viewer(2, 'Robin'))))),
    });
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Sign out and disable Robin'));
    await userEvent.click(button('Sign out and disable Sam'));
    await userEvent.click(button('Add viewer'));
    expect(state.sent).toHaveLength(1);
    release();
    await waitFor(() =>
      expect(button('Sign out and disable Robin')).not.toHaveAttribute('aria-disabled'),
    );
  });

  it('disables and enables, reading the list each time', async () => {
    const state = server();
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Sign out and disable Robin'));
    await userEvent.click(await screen.findByRole('button', { name: 'Enable Robin' }));
    expect(
      await screen.findByRole('button', { name: 'Sign out and disable Robin' }),
    ).toBeInTheDocument();
    expect(state.sent.map((s) => s[1])).toEqual([
      '/api/admin/people/2/disable',
      '/api/admin/people/2/enable',
    ]);
    expect(state.signals).not.toContain(undefined);
  });

  it('saves when access ends and closes the date', async () => {
    const state = server();
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Access ends… Robin'));
    await userEvent.type(screen.getByLabelText('Last day of access'), '2099-01-03');
    await userEvent.click(button('Save date'));

    expect(await screen.findByText(/Access ends 3 January 2099/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Last day of access')).not.toBeInTheDocument();
    expect(state.sent[0]).toEqual([
      'PUT',
      '/api/admin/people/2/access-until',
      { accessUntil: '2099-01-03T23:59:59.999Z' },
    ]);
    expect(state.signals).not.toContain(undefined);
  });

  it('removes a viewer, says so and puts focus on the title', async () => {
    const state = server();
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Remove… Robin'));
    await userEvent.click(button('Remove Robin'));

    expect(await screen.findByText('Robin removed')).toBeInTheDocument();
    await waitFor(() => expect(heading('Robin')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 1, name: 'People' })).toHaveFocus();
    expect(state.sent).toEqual([['DELETE', '/api/admin/people/2', undefined]]);
    expect(state.signals).not.toContain(undefined);
  });

  it('tells of a viewer removed elsewhere and reads the list again', async () => {
    server(undefined, {
      'POST /api/admin/people/2/disable': (state) => {
        state.people = state.people.filter((p) => p.id !== 2);
        return respond({ error: 'No such person' }, 404);
      },
    });
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Sign out and disable Robin'));
    expect(await screen.findByText('That viewer has already been removed.')).toBeInTheDocument();
    await waitFor(() => expect(heading('Robin')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 1, name: 'People' })).toHaveFocus();
  });

  it('says a lost removal above the list once its row has gone, with focus on the title', async () => {
    server(undefined, {
      'DELETE /api/admin/people/2': (state) => {
        state.people = state.people.filter((p) => p.id !== 2);
        return respond(null, 502);
      },
    });
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Remove… Robin'));
    await userEvent.click(button('Remove Robin'));
    await waitFor(() => expect(heading('Robin')).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('Robin may or may not have been removed');
    expect(screen.getByRole('heading', { level: 1, name: 'People' })).toHaveFocus();
  });

  it('forgets a refusal when the panel is opened again', async () => {
    server(undefined, {
      'POST /api/admin/people/2/password': () => respond({ error: 'No' }, 409),
    });
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('New password… Robin'));
    await userEvent.click(button('Make a new password'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No');
    await userEvent.click(button('Keep the old one'));
    await userEvent.click(button('New password… Robin'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('opens a viewer’s sign-ins under their name, beside the tries that are nobody’s', async () => {
    server();
    renderApp('/admin/people');
    await ready();
    expect(
      screen.getByText(/unknown names, your own name with a wrong password, or tried from outside/),
    ).toBeInTheDocument();
    await userEvent.click(button('Sign-ins Robin'));
    expect(await screen.findByRole('list', { name: 'Sign-ins: Robin' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Sign-ins: Sam' })).not.toBeInTheDocument();
    await userEvent.click(button('Hide sign-ins Robin'));
    expect(screen.queryByRole('list', { name: 'Sign-ins: Robin' })).not.toBeInTheDocument();
  });

  it('tells of a viewer whose sign-ins are gone, drops the row and focuses the title', async () => {
    server(undefined, {
      'GET /api/admin/people/2/sign-ins': (state) => {
        state.people = state.people.filter((p) => p.id !== 2);
        return respond({ error: 'No such person' }, 404);
      },
    });
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Sign-ins Robin'));
    await waitFor(() => expect(heading('Robin')).not.toBeInTheDocument());
    expect(screen.getByText('That viewer has already been removed.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'People' })).toHaveFocus();
  });

  it('keeps the rows, with a banner, when reading again after a write fails', async () => {
    let reads = 0;
    server(undefined, {
      'GET /api/admin/people': (state) =>
        ++reads > 1 ? respond(null, 500) : respond({ people: state.people }),
    });
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Sign out and disable Robin'));
    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('Couldn’t load the viewers.');
    expect(within(banner).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(heading('Sam')).toBeInTheDocument();
  });

  it('a 401 on a write brings the sign-in card and no error of its own', async () => {
    server(undefined, { 'POST /api/admin/people/2/disable': () => respond(null, 401) });
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Sign out and disable Robin'));
    expect(await screen.findByRole('dialog', { name: 'Signed out' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  /** The app on the browser's own history, People reached from Home, so Back has somewhere to go. */
  async function browse(path = '/admin/people') {
    window.history.pushState({}, '', '/');
    window.history.pushState({}, '', path);
    render(
      <BrowserRouter>
        <App initialIdentity={{ name: owner.name, role: owner.role }} />
      </BrowserRouter>,
    );
    await ready();
  }
  const back = async () => {
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  };

  it('keeps the password up through Back, out of the address and history', async () => {
    server();
    await browse();
    await addName('Alex');
    await screen.findByRole('dialog', { name: 'Password for Alex' });
    expect(window.location.href).not.toContain(PASSWORD);
    expect(JSON.stringify(window.history.state)).not.toContain(PASSWORD);

    await back();
    expect(screen.getByRole('textbox', { name: 'Password' })).toHaveValue(PASSWORD);
    await userEvent.click(button('Done'));
    expect(screen.queryByDisplayValue(PASSWORD)).not.toBeInTheDocument();
  });

  /** A new password for Robin, asked for and then left behind; `answer` sends it. */
  async function leaveMidRequest() {
    let answer;
    server(undefined, {
      'POST /api/admin/people/2/password': () =>
        new Promise((resolve) => {
          answer = () => resolve(respond({ person: viewer(2, 'Robin'), password: PASSWORD }));
        }),
    });
    await browse();
    await userEvent.click(button('New password… Robin'));
    await userEvent.click(button('Make a new password'));
    await back();
    return () => act(async () => answer());
  }

  it('shows a password whose answer arrives after the page was left', async () => {
    const answer = await leaveMidRequest();
    await answer();
    expect(await screen.findByRole('dialog', { name: 'Password for Robin' })).toBeInTheDocument();
  });

  const TRY = {
    at: '2027-03-10T11:00:00Z',
    outcome: 'REFUSED',
    address: '192.0.2.1',
    userAgent: null,
  };

  /** A clear of the other tries, asked for, left behind and come back to; `answer(status)` sends it. */
  async function leaveMidClear() {
    const log = { rows: [TRY] };
    let send;
    server(undefined, {
      'GET /api/admin/people/sign-ins': () => respond({ events: log.rows, total: log.rows.length }),
      'DELETE /api/admin/people/sign-ins': () =>
        new Promise((resolve) => (send = (status) => resolve(respond(null, status)))),
    });
    await browse();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Clear… other refused tries' }),
    );
    await userEvent.click(button('Clear'));
    await back();
    act(() => window.history.forward());
    await ready();
    await screen.findByRole('button', { name: 'Clear… other refused tries' });
    return { log, answer: (status) => act(async () => send(status)) };
  }

  it('reads the tries again on the page come back to when a clear it left succeeds', async () => {
    const { log, answer } = await leaveMidClear();
    log.rows = [];
    await answer(204);
    expect(await screen.findByText('Nothing recorded.')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Clear… other refused tries' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('says on the page come back to that a clear it left got no answer', async () => {
    const { log, answer } = await leaveMidClear();
    log.rows = [TRY, { ...TRY, address: '192.0.2.2' }];
    await answer(502);
    expect(await screen.findByText('192.0.2.2')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('may or may not have been cleared');
  });

  it('says nothing on the page come back to when a clear it left finds the sign-in ended', async () => {
    const { answer } = await leaveMidClear();
    await answer(401);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows none once the owner has signed out meanwhile', async () => {
    const answer = await leaveMidRequest();
    act(() => announceSignedOut());
    await answer();
    expect(screen.queryByDisplayValue(PASSWORD)).not.toBeInTheDocument();
  });
});

describe('AdminPeople: clearing the other tries', () => {
  const AT = '2027-03-10T11:00:00.123456Z';
  const entry = (at) => ({ at, outcome: 'REFUSED', address: '192.0.2.1', userAgent: null });
  const CLEAR = 'DELETE /api/admin/people/sign-ins';

  /** The page with `rows` in the other tries; `clear` answers the DELETE. */
  function withTries(rows, clear) {
    const log = { rows, deleted: [], reads: 0 };
    const state = server(undefined, {
      'GET /api/admin/people/sign-ins': () => {
        log.reads += 1;
        return respond({ events: log.rows, total: log.rows.length });
      },
      [CLEAR]: () => (clear ? clear(log) : respond(null, 204)),
    });
    const fetching = globalThis.fetch;
    vi.stubGlobal('fetch', (url, init) => {
      if (init?.method === 'DELETE') log.deleted.push(url);
      return fetching(url, init);
    });
    renderApp('/admin/people');
    return { log, state };
  }
  const opener = () => screen.queryByRole('button', { name: 'Clear… other refused tries' });
  const openIt = async () => {
    await userEvent.click(
      await screen.findByRole('button', { name: 'Clear… other refused tries' }),
    );
  };

  it('is not offered with nothing to clear', async () => {
    withTries([]);
    await screen.findByText('Nothing recorded.');
    expect(opener()).not.toBeInTheDocument();
  });

  it('is not offered on a viewer’s own sign-ins', async () => {
    server(undefined, {
      'GET /api/admin/people/2/sign-ins': () => respond({ events: [entry(AT)], total: 1 }),
    });
    renderApp('/admin/people');
    await ready();
    await userEvent.click(button('Sign-ins Robin'));
    await screen.findByRole('list', { name: 'Sign-ins: Robin' });
    expect(screen.queryByRole('button', { name: /^Clear/ })).not.toBeInTheDocument();
  });

  it('asks first, sends the newest entry’s time as it came, reads again and keeps the focus', async () => {
    const { log } = withTries([entry(AT), entry('2027-03-09T11:00:00Z')], (tries) => {
      tries.rows = [];
      return respond(null, 204);
    });
    await openIt();
    expect(
      screen.getByText(
        'Clear all of these refused tries, older ones not shown included? They can’t be brought back.',
      ),
    ).toBeVisible();
    expect(button('Cancel')).toHaveFocus();
    await userEvent.click(button('Cancel'));
    expect(log.deleted).toEqual([]);
    expect(opener()).toHaveFocus();

    await openIt();
    await userEvent.click(button('Clear'));

    expect(await screen.findByText('Refused tries cleared')).toBeInTheDocument();
    expect(await screen.findByText('Nothing recorded.')).toBeInTheDocument();
    expect(log.deleted).toEqual([`/api/admin/people/sign-ins?through=${encodeURIComponent(AT)}`]);
    expect(log.reads).toBe(2);
    await waitFor(() => expect(opener()).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Other refused tries' })).toHaveFocus();
  });

  it('ignores a second press while it runs', async () => {
    let release;
    const { log } = withTries(
      [entry(AT)],
      () => new Promise((resolve) => (release = () => resolve(respond(null, 204)))),
    );
    await openIt();
    await userEvent.click(button('Clear'));
    const running = button('Clearing…');
    expect(running).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(running);
    expect(log.deleted).toHaveLength(1);
    await act(async () => release());
    expect(await screen.findByText('Refused tries cleared')).toBeInTheDocument();
  });

  it('says a failure beside it and sends again on another press', async () => {
    let fails = true;
    const { log } = withTries([entry(AT)], () => respond(null, fails ? 500 : 204));
    await openIt();
    await userEvent.click(button('Clear'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'the tries may or may not have been cleared',
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText('Refused tries cleared')).not.toBeInTheDocument();

    fails = false;
    await userEvent.click(button('Clear'));
    expect(await screen.findByText('Refused tries cleared')).toBeInTheDocument();
    expect(log.deleted).toHaveLength(2);
  });

  it('closes a lost clear’s confirmation once the list is found empty, and keeps it closed', async () => {
    const { log } = withTries([entry(AT)], (tries) => {
      tries.rows = [];
      return respond(null, 502);
    });
    await openIt();
    await userEvent.click(button('Clear'));
    expect(await screen.findByText('Nothing recorded.')).toBeInTheDocument();
    // The list is drawn before the page hears that it is empty.
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.queryByRole('group', { name: 'Clear the other refused tries' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Other refused tries' })).toHaveFocus();

    log.rows = [entry('2027-03-10T11:30:00Z')];
    await userEvent.click(button('Show the newest: Other refused tries'));
    expect(await screen.findByRole('button', { name: /^Clear… other/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['succeeds', 204, 'Refused tries cleared'],
    ['gets no answer', 502, 'the tries may or may not have been cleared'],
  ])('moves focus from the list to the heading when a clear %s', async (_, status, words) => {
    let release;
    withTries(
      [entry(AT)],
      () => new Promise((resolve) => (release = () => resolve(respond(null, status)))),
    );
    await openIt();
    await userEvent.click(button('Clear'));
    await userEvent.click(button('Show the newest: Other refused tries'));
    expect(button('Show the newest: Other refused tries')).toHaveFocus();
    await act(async () => release());
    expect(await screen.findByText(new RegExp(words))).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Other refused tries' })).toHaveFocus();
  });

  it('focuses the heading after a clear whose press left the focus on the page', async () => {
    let release;
    withTries(
      [entry(AT)],
      (tries) =>
        new Promise((resolve) => {
          release = () => {
            tries.rows = [];
            resolve(respond(null, 204));
          };
        }),
    );
    await openIt();
    await userEvent.click(button('Clear'));
    // As Safari leaves it: a clicked button is not focused there.
    act(() => document.activeElement.blur());
    expect(document.body).toHaveFocus();
    await act(async () => release());
    expect(await screen.findByText('Nothing recorded.')).toBeInTheDocument();
    await waitFor(() => expect(opener()).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Other refused tries' })).toHaveFocus();
  });

  it('gives up a clear that gets no answer', async () => {
    const { state } = withTries([entry(AT)], () => new Promise(() => {}));
    await openIt();
    vi.useFakeTimers({ now: Date.parse('2027-03-10T12:00:00Z') });
    await act(async () => {
      button('Clear').click();
    });
    await act(() => vi.advanceTimersByTimeAsync(ADMIN_TIMEOUT_MS));
    expect(screen.getByRole('alert')).toHaveTextContent('may or may not have been cleared');
    expect(state.signals.at(-1).aborted).toBe(true);
  });
});
