import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import SignInCard from './SignInCard.jsx';

const setup = (props = {}) => {
  const onSignIn = vi.fn().mockResolvedValue(true);
  render(<SignInCard onSignIn={onSignIn} {...props} />);
  return { onSignIn };
};

describe('SignInCard', () => {
  it('is a modal dialog titled "Signed out" with the handover copy', () => {
    setup();
    const dialog = screen.getByRole('dialog', { name: 'Signed out' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveTextContent(
      'You’ve been signed out while you were away. Sign in again and you’ll be back where you were.',
    );
  });

  it('shows the 22px frame beside the visible CineFilm wordmark', () => {
    setup();
    const dialog = screen.getByRole('dialog', { name: 'Signed out' });
    expect(within(dialog).getByTestId('frame-mark')).toHaveAttribute('width', '22');
    expect(within(dialog).getByText('CineFilm')).toBeVisible();
  });

  it('asks for a name above the password and focuses it', () => {
    setup();
    const name = screen.getByLabelText('Name');
    expect(name).toHaveFocus();
    expect(name).toHaveAttribute('autocomplete', 'username');
    expect(name).toHaveAttribute('autocapitalize', 'none');
    expect(name).toHaveAttribute('spellcheck', 'false');
    expect(name.compareDocumentPosition(screen.getByLabelText('Password'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('keeps Sign in disabled until a password is typed', async () => {
    setup();
    const button = screen.getByRole('button', { name: 'Sign in' });
    expect(button).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Password'), 'x');
    expect(button).toBeEnabled();
  });

  it('keeps Sign in disabled while a sign-in is in flight', async () => {
    setup({ submitting: true });
    await userEvent.type(screen.getByLabelText('Password'), 'x');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
  });

  it('submits a blank name as an empty string, on Enter, and then empties the password', async () => {
    const { onSignIn } = setup();
    const field = screen.getByLabelText('Password');
    await userEvent.type(field, 'changeme{Enter}');
    expect(onSignIn).toHaveBeenCalledWith('', 'changeme');
    await vi.waitFor(() => expect(field).toHaveValue(''));
  });

  it('submits the typed name with the password', async () => {
    const { onSignIn } = setup();
    await userEvent.type(screen.getByLabelText('Name'), 'friend');
    await userEvent.type(screen.getByLabelText('Password'), 'five words{Enter}');
    expect(onSignIn).toHaveBeenCalledWith('friend', 'five words');
  });

  it('keeps both values when the sign-in fails so they can be corrected', async () => {
    const onSignIn = vi.fn().mockResolvedValue(false);
    render(<SignInCard onSignIn={onSignIn} />);
    await userEvent.type(screen.getByLabelText('Name'), 'friend');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(onSignIn).toHaveBeenCalledWith('friend', 'wrong');
    expect(screen.getByLabelText('Name')).toHaveValue('friend');
    expect(screen.getByLabelText('Password')).toHaveValue('wrong');
  });

  it('announces an error as an alert and shows none otherwise', () => {
    const { unmount } = render(
      <SignInCard onSignIn={vi.fn()} error="That name and password didn't work. Try again." />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      "That name and password didn't work. Try again.",
    );
    unmount();
    render(<SignInCard onSignIn={vi.fn()} error={null} />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the away copy, titled "Signed out", for the expired reason', () => {
    setup({ reason: 'expired' });
    const dialog = screen.getByRole('dialog', { name: 'Signed out' });
    expect(dialog).toHaveTextContent(
      'You’ve been signed out while you were away. Sign in again and you’ll be back where you were.',
    );
  });

  it('shows the signed-out copy for the signed-out reason', () => {
    setup({ reason: 'signed-out' });
    const dialog = screen.getByRole('dialog', { name: 'Signed out' });
    expect(dialog).toHaveTextContent('You’ve signed out of CineFilm. Sign in to come back.');
    expect(dialog).not.toHaveTextContent('while you were away');
  });

  it('says only "Sign in" when nobody was known on this page load', () => {
    setup({ reason: 'nobody' });
    const dialog = screen.getByRole('dialog', { name: 'Sign in' });
    expect(within(dialog).getByRole('heading', { level: 2 })).toHaveTextContent(/^Sign in$/);
    expect(within(dialog).getByText('Sign in to start watching.')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('while you were away');
    expect(dialog).not.toHaveTextContent('Signed out');
  });
});
