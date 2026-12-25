import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NewPasswordDialog from './NewPasswordDialog.jsx';

afterEach(() => vi.restoreAllMocks());

const show = () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(<NewPasswordDialog name="Robin" password="abcd-efgh-jkmn-pqrs" onClose={onClose} />);
  return { user, onClose };
};
const copy = () => screen.getByRole('button', { name: 'Copy' });

describe('NewPasswordDialog', () => {
  it('names the viewer, shows the password and says it cannot be seen again', () => {
    show();
    const dialog = screen.getByRole('dialog', { name: 'Password for Robin' });
    expect(dialog).toHaveAccessibleDescription(/can’t be shown again/);
    expect(screen.getByRole('textbox', { name: 'Password' })).toHaveValue('abcd-efgh-jkmn-pqrs');
    expect(copy()).toHaveFocus();
    expect(document.title).not.toContain('abcd');
  });

  it('copies, and says so', async () => {
    const { user } = show();
    await user.click(copy());
    expect(await screen.findByText('Copied.')).toBeInTheDocument();
    await expect(navigator.clipboard.readText()).resolves.toBe('abcd-efgh-jkmn-pqrs');
  });

  it('says when it could not copy, and the password can be selected by hand', async () => {
    const { user } = show();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('refused'));
    await user.click(copy());
    expect(await screen.findByText(/Couldn’t copy/)).toBeInTheDocument();

    const field = screen.getByRole('textbox', { name: 'Password' });
    await user.click(field);
    expect(field.selectionEnd - field.selectionStart).toBe(19);
  });

  it('stays open on Escape and a press outside; only Done closes it', async () => {
    const { user, onClose } = show();
    await user.keyboard('{Escape}');
    expect(screen.getByText(/Press Done to close/)).toBeInTheDocument();
    await user.click(document.body);
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('takes back focus and the screen from the page under it', () => {
    document.fullscreenElement = document.body; // jsdom has no fullscreen
    document.exitFullscreen = vi.fn();
    const under = document.body.appendChild(document.createElement('button'));
    show();
    under.focus();
    expect(copy()).toHaveFocus();
    expect(document.exitFullscreen).toHaveBeenCalled();
    delete document.fullscreenElement;
    delete document.exitFullscreen;
    under.remove();
  });
});
