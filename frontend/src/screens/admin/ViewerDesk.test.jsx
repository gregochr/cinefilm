import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { announceSessionExpired, announceSignedOut } from '../../api/client.js';
import { useViewerDesk } from '../../state/viewerDesk.js';
import ViewerDesk from './ViewerDesk.jsx';

const ANSWER = { person: { name: 'Robin' }, password: 'abcd-efgh-jkmn-pqrs' };

function open() {
  const desk = {};
  function Probe() {
    Object.assign(desk, useViewerDesk());
    return <button id="made">Made</button>;
  }
  render(
    <ViewerDesk>
      <Probe />
    </ViewerDesk>,
  );
  return desk;
}
const shown = () => screen.queryByRole('dialog', { name: 'Password for Robin' });
const asksBeforeLeaving = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe('ViewerDesk', () => {
  it('shows an answer until Done, then focuses the button named', async () => {
    const desk = open();
    act(() => desk.expectPassword('made')(ANSWER));
    expect(shown()).toBeInTheDocument();
    expect(asksBeforeLeaving()).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(shown()).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Made' })).toHaveFocus();
    expect(asksBeforeLeaving()).toBe(false);
  });

  it.each([announceSignedOut, announceSessionExpired])(
    'drops the password, and a late answer, when the sign-in ends (%o)',
    async (end) => {
      const desk = open();
      await act(() => desk.writes.run(1, 'add', 'Robin', () => Promise.reject(new Error())));
      const late = desk.expectPassword('made');
      act(() => desk.expectPassword('made')(ANSWER));
      act(() => end());
      expect(shown()).not.toBeInTheDocument();
      act(() => late(ANSWER));
      expect(shown()).not.toBeInTheDocument();
      expect(desk.writes.failure).toBeNull();
    },
  );

  it.each(['add', 'password'])('asks before leaving while %s is in flight', async (action) => {
    const desk = open();
    let done;
    act(() => {
      desk.writes.run(1, action, 'Robin', () => new Promise((resolve) => (done = resolve)));
    });
    expect(asksBeforeLeaving()).toBe(true);
    await act(async () => done());
    expect(asksBeforeLeaving()).toBe(false);
  });
});
