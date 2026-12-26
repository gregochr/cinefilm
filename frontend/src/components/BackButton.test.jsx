import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import BackButton from './BackButton.jsx';

const button = (name = 'Back to Home') => screen.getByRole('button', { name });

describe('BackButton', () => {
  it('reads where it goes, and says it goes back', () => {
    render(<BackButton label="Home" onPress={() => {}} />);
    expect(button()).toHaveTextContent('Home');
    expect(button()).toHaveClass('back');
  });

  it('does not say "Back to Back", and takes a class of its own', () => {
    render(<BackButton label="Back" className="here" onPress={() => {}} />);
    expect(button('Back')).toHaveClass('back', 'here');
  });

  it.each(['{Enter}', ' '])('takes the focus and is pressed by %j', async (key) => {
    const onPress = vi.fn();
    render(<BackButton label="Home" onPress={onPress} />);
    await userEvent.tab();
    expect(button()).toHaveFocus();
    await userEvent.keyboard(key);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('a double click presses once', async () => {
    const onPress = vi.fn();
    render(<BackButton label="Home" onPress={onPress} />);
    await userEvent.dblClick(button());
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('a held Enter does not press again', async () => {
    render(<BackButton label="Home" onPress={() => {}} />);
    await userEvent.tab();
    // `fireEvent` returns false when the default, the click, was prevented.
    expect(fireEvent.keyDown(document.activeElement, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(document.activeElement, { key: 'Enter' })).toBe(true);
  });
});
