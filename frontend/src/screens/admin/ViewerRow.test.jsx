import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ViewerRow from './ViewerRow.jsx';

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
  const calls = { onOpen: vi.fn(), onClose: vi.fn(), onPassword: vi.fn() };
  const all = { person, now: NOW, open: null, busy: false, ...calls, ...props };
  const view = render(<ViewerRow {...all} />);
  return { ...calls, rerender: (more) => view.rerender(<ViewerRow {...all} {...more} />) };
}
const button = (name) => screen.getByRole('button', { name });

describe('ViewerRow', () => {
  it('names the viewer, on the heading and the button', async () => {
    const calls = show();
    expect(screen.getByRole('heading', { level: 3, name: 'Robin' })).toBeInTheDocument();
    expect(screen.getByText(/^Signed in/)).toBeInTheDocument();
    await userEvent.click(button('New password… Robin'));
    expect(calls.onOpen).toHaveBeenCalledWith('password');
  });

  it('ignores presses while a write runs', async () => {
    const calls = show({ busy: true });
    await userEvent.click(button('New password… Robin'));
    expect(calls.onOpen).not.toHaveBeenCalled();
  });

  it('says first that a new password signs them out, and shows a failure', async () => {
    const calls = show({ open: 'password', failure: { action: 'password', message: 'No' } });
    expect(screen.getByRole('group', { name: 'New password for Robin' })).toHaveTextContent(
      'signs Robin out and their old password stops working',
    );
    expect(screen.getByRole('alert')).toHaveTextContent('No');
    await userEvent.click(button('Make a new password'));
    expect(calls.onPassword).toHaveBeenCalled();
    await userEvent.click(button('Keep the old one'));
    expect(calls.onClose).toHaveBeenCalled();
  });
});
