import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGNED_IN_EVENT } from '../../api/client.js';
import { respond } from '../../test/mockApi.jsx';
import SignInList from './SignInList.jsx';
import { metaRows } from '../../test/meta.js';

process.env.TZ = 'Europe/London';

afterEach(() => vi.unstubAllGlobals());

const HOSTILE = `<img src=x onerror=alert(1)>${'A'.repeat(400)}`;
const event = (over) => ({
  at: '2026-12-25T10:00:00Z',
  outcome: 'SIGNED_IN',
  address: '2001:db8::1',
  userAgent: 'Mozilla/5.0 (iPad)',
  ...over,
});
/** Stubs `fetch`; `serve` sets what every later request gets. */
function answer(events, total = events.length) {
  const api = { status: 200, body: { events, total } };
  api.serve = (next, nextTotal = next.length) => {
    api.status = 200;
    api.body = { events: next, total: nextTotal };
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => respond(api.body, api.status)),
  );
  return api;
}
const fail = (status) => {
  const api = answer([]);
  api.status = status;
  return api;
};
const items = () => screen.findAllByRole('listitem');

describe('SignInList', () => {
  it('words each outcome, device and address', async () => {
    answer([
      event(),
      event({ outcome: 'REFUSED', address: null, userAgent: null }),
      event({ outcome: 'LOCKED_OUT' }),
    ]);
    render(<SignInList id={2} name="Robin" />);
    const [ok, refused, waiting] = await items();
    expect(metaRows(ok)).toEqual([
      ['Signed in', expect.stringMatching(/^25 Dec 2026/)],
      [expect.stringMatching(/iPad$/), '2001:db8::1'],
    ]);
    expect(refused).toHaveTextContent('Refused');
    expect(metaRows(refused)).toContainEqual(['Unknown device', 'Address not recorded']);
    expect(waiting).toHaveTextContent('Made to wait');
    expect(screen.getByRole('list', { name: 'Sign-ins: Robin' })).toBeInTheDocument();
    expect(screen.getByText(/^Up to 90 days, newest first\./)).toHaveTextContent(
      'After very many tries, the oldest go sooner.',
    );
  });

  it('shows a stranger’s text as text, cut at 300 characters', async () => {
    answer([event({ userAgent: HOSTILE })]);
    render(<SignInList id={2} name="Robin" />);
    const [item] = await items();
    expect(within(item).getByText(HOSTILE.slice(0, 300))).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('says when there is nothing', async () => {
    answer([]);
    render(<SignInList name="Other refused tries" />);
    expect(await screen.findByText('Nothing recorded.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show more/ })).not.toBeInTheDocument();
  });

  it('shows more, and the newest again on asking or after signing in', async () => {
    const api = answer([event()], 2);
    render(<SignInList id={2} name="Robin" />);
    await items();
    api.serve([event(), event({ outcome: 'REFUSED' })]);
    await userEvent.click(screen.getByRole('button', { name: 'Show more: Robin' }));
    expect(await items()).toHaveLength(2);
    // That was the last: its button has gone, and the focus is not left on the page body.
    expect(screen.getByRole('button', { name: 'Show the newest: Robin' })).toHaveFocus();

    api.serve([]);
    await userEvent.click(screen.getByRole('button', { name: 'Show the newest: Robin' }));
    expect(await screen.findByText('Nothing recorded.')).toBeInTheDocument();
    api.serve([event()]);
    act(() => {
      window.dispatchEvent(new CustomEvent(SIGNED_IN_EVENT));
    });
    expect(await items()).toHaveLength(1);
  });

  it('keeps the rows when a later read fails', async () => {
    const api = answer([event()], 40);
    render(<SignInList id={2} name="Robin" />);
    await items();
    api.status = 500;
    await userEvent.click(screen.getByRole('button', { name: 'Show more: Robin' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the sign-ins.');
    expect(await items()).toHaveLength(1);
  });

  it('offers a retry when the first read fails', async () => {
    const api = fail(500);
    render(<SignInList id={2} name="Robin" />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    api.serve([event()]);
    await userEvent.click(retry);
    expect(await items()).toHaveLength(1);
  });

  it('says when the viewer has gone, and tells the page', async () => {
    fail(404);
    const onGone = vi.fn();
    render(<SignInList id={2} name="Robin" onGone={onGone} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('already been removed');
    expect(onGone).toHaveBeenCalled();
  });
});
