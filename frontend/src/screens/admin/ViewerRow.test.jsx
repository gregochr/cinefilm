import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { respond } from '../../test/mockApi.jsx';
import ViewerRow from './ViewerRow.jsx';

process.env.TZ = 'Europe/London';
// The end of 3 January 2027 there.
const END = '2027-01-03T23:59:59.999Z';

const person = {
  id: 2,
  name: 'Robin',
  createdAt: '2026-12-01T12:00:00Z',
  disabled: false,
  accessUntil: null,
  signedIn: true,
};
const NOW = Date.parse('2026-12-25T12:00:00Z');

function show(props) {
  const calls = {
    onOpen: vi.fn(),
    onClose: vi.fn(),
    onPassword: vi.fn(),
    onToggle: vi.fn(),
    onUntil: vi.fn(),
    onRemove: vi.fn(),
  };
  const all = { person, now: NOW, open: null, busy: false, ...calls, ...props };
  const view = render(<ViewerRow {...all} />);
  return { ...calls, rerender: (more) => view.rerender(<ViewerRow {...all} {...more} />) };
}
const button = (name) => screen.getByRole('button', { name });

describe('ViewerRow', () => {
  it('names the viewer on every button and opens each panel', async () => {
    const calls = show();
    expect(screen.getByRole('heading', { level: 3, name: 'Robin' })).toBeInTheDocument();
    expect(screen.getByText(/^Signed in/)).toBeInTheDocument();

    await userEvent.click(button('New password… Robin'));
    await userEvent.click(button('Access ends… Robin'));
    await userEvent.click(button('Remove… Robin'));
    await userEvent.click(button('Sign out and disable Robin'));

    expect(calls.onOpen.mock.calls).toEqual([['password'], ['until'], ['remove']]);
    expect(calls.onToggle).toHaveBeenCalledTimes(1);
  });

  it('offers Enable to a disabled viewer and warns about a film still playing', () => {
    show({ person: { ...person, disabled: true } });
    expect(button('Enable Robin')).toBeInTheDocument();
    expect(screen.getByText(/can run to its end/)).toBeInTheDocument();
  });

  it.each([
    ['disable', false, 'Disabling…'],
    ['enable', true, 'Enabling…'],
  ])('says %s is running and ignores presses', async (action, disabled, label) => {
    const calls = show({ person: { ...person, disabled }, busy: true, action });
    await userEvent.click(button(`${label} Robin`));
    await userEvent.click(button('Access ends… Robin'));
    await userEvent.click(button('New password… Robin'));
    expect(calls.onToggle).not.toHaveBeenCalled();
    expect(calls.onOpen).not.toHaveBeenCalled();
  });

  it('says first that a new password signs them out, and removing names what goes', async () => {
    const calls = show({ open: 'password' });
    expect(screen.getByRole('group', { name: 'New password for Robin' })).toHaveTextContent(
      'signs Robin out and their old password stops working',
    );
    await userEvent.click(button('Make a new password'));
    expect(calls.onPassword).toHaveBeenCalled();

    calls.rerender({ open: 'remove' });
    expect(screen.getByRole('group', { name: 'Remove Robin' })).toHaveTextContent(
      'progress, choices and history are deleted and can’t be brought back',
    );
    await userEvent.click(button('Remove Robin'));
    expect(calls.onRemove).toHaveBeenCalled();
    await userEvent.click(button('Keep them'));
    expect(calls.onClose).toHaveBeenCalled();
  });

  it('shows a failure in the panel it is about, or under the buttons', () => {
    const calls = show({ open: 'remove', failure: { action: 'remove', message: 'No' } });
    expect(screen.getByRole('alert')).toHaveTextContent('No');
    calls.rerender({ open: null, failure: { action: 'disable', message: 'Still no' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Still no');
    calls.rerender({ open: null, failure: { action: 'enable', message: null } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('takes a last day, read as its end, and gives focus back on closing', async () => {
    const calls = show();
    await userEvent.click(button('Access ends… Robin'));
    calls.rerender({ open: 'until' });
    const date = screen.getByLabelText('Last day of access');
    expect(date).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'No end date' })).not.toBeInTheDocument();

    await userEvent.click(button('Save date'));
    expect(calls.onUntil).not.toHaveBeenCalled();

    await userEvent.type(date, '2027-01-03');
    await userEvent.click(button('Save date'));
    expect(calls.onUntil).toHaveBeenCalledWith(END);

    await userEvent.type(date, '{Escape}');
    expect(calls.onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(button('Cancel'));
    calls.rerender({ open: null });
    expect(button('Access ends… Robin')).toHaveFocus();
  });

  it('refuses a half-typed date over an existing one, and says so', async () => {
    const calls = show({ person: { ...person, accessUntil: END } });
    await userEvent.click(button('Access ends… Robin'));
    calls.rerender({ open: 'until' });
    const date = screen.getByLabelText('Last day of access');
    Object.defineProperty(date, 'validity', { value: { badInput: true }, configurable: true });
    await userEvent.click(button('Save date'));

    expect(calls.onUntil).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Finish the date, or clear it.');
    expect(date).toHaveFocus();
  });

  it('starts from the date they have and can clear it', async () => {
    const dated = { ...person, accessUntil: END };
    const calls = show({ person: dated });
    await userEvent.click(button('Access ends… Robin'));
    calls.rerender({ open: 'until', failure: { action: 'until', message: 'Refused' } });
    expect(screen.getByLabelText('Last day of access')).toHaveValue('2027-01-03');
    expect(screen.getByRole('alert')).toHaveTextContent('Refused');

    await userEvent.click(button('No end date'));
    expect(calls.onUntil).toHaveBeenCalledWith(null);

    calls.rerender({ open: 'until', busy: true });
    await userEvent.type(screen.getByLabelText('Last day of access'), '{Escape}');
    await userEvent.click(button('Saving…'));
    await userEvent.click(button('No end date'));
    await userEvent.click(button('Cancel'));
    expect(calls.onUntil).toHaveBeenCalledTimes(1);
    expect(calls.onClose).not.toHaveBeenCalled();
  });

  it('puts Activity last, naming the viewer, with the sign-ins open beside it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) =>
        respond(url.includes('activity') ? { films: [], total: 0 } : { events: [], total: 0 }),
      ),
    );
    show();
    const open = button('Activity Robin');
    expect(open).toHaveAttribute('aria-expanded', 'false');
    expect(open).not.toHaveAttribute('aria-controls');
    expect(screen.getAllByRole('button').at(-1)).toBe(open);

    await userEvent.click(button('Sign-ins Robin'));
    await userEvent.click(open);
    expect(await screen.findByText('Nothing watched yet.')).toBeInTheDocument();
    expect(await screen.findByText('Nothing recorded.')).toBeInTheDocument();
    const hide = button('Hide activity Robin');
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    expect(hide.getAttribute('aria-controls')).not.toBeNull();

    await userEvent.click(hide);
    expect(screen.queryByText('Nothing watched yet.')).not.toBeInTheDocument();
    expect(screen.getByText('Nothing recorded.')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
