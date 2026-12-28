import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { expect, it } from 'vitest';
import { useDeskFocus } from './useDeskFocus.js';

/** Bars and desk in miniature: one shared name, one control of each that the other lacks. */
function Controls({ laptop, covered = false }) {
  const controlsRef = useRef(null);
  const playerRef = useRef(null);
  const [menu, setMenu] = useState(null);
  const { focusRow, openColumn, remember } = useDeskFocus({
    laptop,
    controlsRef,
    playerRef,
    menu,
    setMenu,
    covered,
  });
  const panel = laptop ? null : menu;
  return (
    <div ref={playerRef} tabIndex={-1} data-testid="player" onFocus={remember}>
      <button type="button" onClick={() => openColumn('quality')}>
        Ask
      </button>
      <output>{`panel ${panel?.column ?? 'none'}, row ${focusRow?.column ?? 'none'}`}</output>
      <div key={laptop ? 'desk' : 'bars'} ref={controlsRef}>
        <button type="button" aria-label="Back">
          &lt;
        </button>
        <button type="button" aria-label="Play">
          go
        </button>
        {laptop ? null : <button type="button" aria-label="Audio and subtitles" />}
        {laptop ? null : <button type="button" aria-label="Mute" />}
      </div>
    </div>
  );
}

const button = (name) => screen.getByRole('button', { name });
const says = () => screen.getByRole('status').textContent;

it('opens the panel when flat and only asks for the row when folded', async () => {
  const { rerender } = render(<Controls laptop={false} />);
  await userEvent.click(button('Ask'));
  expect(says()).toBe('panel quality, row none');
  // Focus lost with the panel, as when a panel item had it.
  button('Ask').blur();
  rerender(<Controls laptop />);
  // Folding closes it and asks for its column instead.
  expect(says()).toBe('panel none, row quality');
  rerender(<Controls laptop={false} />);
  expect(says()).toBe('panel none, row none');
  rerender(<Controls laptop />);
  await userEvent.click(button('Ask'));
  expect(says()).toBe('panel none, row quality');
});

it('keeps focus on the control of the same name, or else on Play', () => {
  const { rerender } = render(<Controls laptop={false} />);
  button('Back').focus();
  rerender(<Controls laptop />);
  expect(button('Back')).toHaveFocus();
  rerender(<Controls laptop={false} />);
  button('Mute').focus();
  rerender(<Controls laptop />);
  expect(button('Play')).toHaveFocus();
});

it('takes no focus that was not lost', () => {
  const { rerender } = render(<Controls laptop={false} />);
  button('Ask').focus();
  rerender(<Controls laptop />);
  expect(button('Ask')).toHaveFocus();
});

it('closes the panel but asks for no row where focus is elsewhere', async () => {
  const { rerender } = render(<Controls laptop={false} />);
  await userEvent.click(button('Ask'));
  rerender(<Controls laptop />);
  expect(says()).toBe('panel none, row none');
  expect(button('Ask')).toHaveFocus();
});

it('puts lost focus on the player where a card covers the desk', () => {
  const { rerender } = render(<Controls laptop={false} />);
  button('Back').focus();
  rerender(<Controls laptop covered />);
  expect(screen.getByTestId('player')).toHaveFocus();
});
