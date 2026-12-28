import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useFocusWhenGone } from './useFocusWhenGone.js';

function Harness({ available, land }) {
  useFocusWhenGone(available, land);
  return (
    <>
      {available ? <button type="button">Wrong</button> : null}
      <button type="button">Elsewhere</button>
    </>
  );
}

const button = (name) => screen.getByRole('button', { name });

describe('useFocusWhenGone', () => {
  it('places focus when the button leaves holding it, once', () => {
    const land = vi.fn();
    const { rerender } = render(<Harness available land={land} />);
    button('Wrong').focus();
    rerender(<Harness available={false} land={land} />);
    rerender(<Harness available={false} land={land} />);
    expect(land).toHaveBeenCalledTimes(1);
  });

  it('leaves focus that is elsewhere, and does nothing where the button never was', () => {
    const land = vi.fn();
    const { rerender } = render(<Harness available land={land} />);
    button('Elsewhere').focus();
    rerender(<Harness available={false} land={land} />);
    expect(button('Elsewhere')).toHaveFocus();
    rerender(<Harness available={false} land={land} />);
    expect(land).not.toHaveBeenCalled();
  });
});
