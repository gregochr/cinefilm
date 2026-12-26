import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EndOverlay,
  EnvironmentCard,
  ReconnectingNotice,
  QualityLine,
  StepDownMessage,
  StoppedCard,
  Toast,
  UnavailableCard,
} from './PlayerOverlays.jsx';
import { metaOf, partsOf } from '../test/meta.js';

describe('status overlays', () => {
  it('the quality line is a status carrying its parts, and says the connection is good', () => {
    render(<QualityLine parts={['Quality Original']} />);
    expect(partsOf(screen.getByRole('status'))).toEqual(['Quality Original']);
    expect(screen.getByRole('status')).toHaveTextContent(/^Connection is good\. /);
  });

  it('the quality line says the connection is limited for a screen reader', () => {
    render(<QualityLine parts={['Quality Auto (480p)', 'Remote', 'Slow']} limited />);
    expect(partsOf(screen.getByRole('status'))).toEqual(['Quality Auto (480p)', 'Remote', 'Slow']);
    expect(screen.getByRole('status')).toHaveTextContent(/^Connection is limited\. /);
  });

  it('leaves a missing year or director out of the end card, with no empty item', () => {
    render(<EndOverlay title="Heat" year={null} director="Michael Mann" />);
    expect(partsOf(screen.getByRole('dialog', { name: 'Heat' }))).toEqual(['Michael Mann']);
  });

  it('a dropped connection is announced at once as a status reading Reconnecting…, not Loading', () => {
    render(<ReconnectingNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting…');
    expect(screen.queryByText(/^Loading/)).not.toBeInTheDocument();
  });

  it('a toast is a status carrying its message', () => {
    render(<Toast>Subtitles: English</Toast>);
    expect(screen.getByRole('status')).toHaveTextContent('Subtitles: English');
  });
});

describe('UnavailableCard', () => {
  it('says the film cannot be played right now as an alert and focuses Try again', () => {
    render(<UnavailableCard onRetry={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('This film can’t be played right now');
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
  });

  it('Try again calls onRetry', async () => {
    const onRetry = vi.fn();
    render(<UnavailableCard onRetry={onRetry} />);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('StoppedCard', () => {
  it('says quietly that Admin stopped the playback, as a status, and focuses Play again', () => {
    render(<StoppedCard onPlayAgain={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Playback was stopped from Admin.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play again' })).toHaveFocus();
  });

  it('the focused button is described by the message, so a screen reader reads both', () => {
    render(<StoppedCard onPlayAgain={() => {}} />);
    expect(screen.getByRole('button', { name: 'Play again' })).toHaveAccessibleDescription(
      'Playback was stopped from Admin.',
    );
  });

  it('Play again calls onPlayAgain, and the button is not the amber primary', async () => {
    const onPlayAgain = vi.fn();
    render(<StoppedCard onPlayAgain={onPlayAgain} />);
    const button = screen.getByRole('button', { name: 'Play again' });
    expect(button).not.toHaveClass('btn--primary');
    await userEvent.click(button);
    expect(onPlayAgain).toHaveBeenCalledTimes(1);
  });
});

describe('EndOverlay', () => {
  const setup = (props = {}) => {
    const handlers = { onWatched: vi.fn(), onLibrary: vi.fn(), onKeepWatching: vi.fn() };
    render(
      <EndOverlay title="Heat" year={1995} director="Michael Mann" {...handlers} {...props} />,
    );
    return { handlers, dialog: screen.getByRole('dialog', { name: 'Heat' }) };
  };

  it('is a non-modal dialog named for the film, with the year and director', () => {
    const { dialog } = setup();
    expect(dialog).toHaveAttribute('aria-modal', 'false');
    expect(within(dialog).getByText('The end')).toBeInTheDocument();
    expect(within(dialog).getByText(metaOf('1995', 'Michael Mann'))).toBeInTheDocument();
  });

  it('shows only the year when the director is unknown', () => {
    const { dialog } = setup({ director: undefined });
    expect(within(dialog).getByText('1995')).toBeInTheDocument();
  });

  it('puts focus on Mark as watched', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Mark as watched' })).toHaveFocus();
  });

  it('wires each action to its own handler', async () => {
    const { handlers } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Mark as watched' }));
    expect(handlers.onWatched).toHaveBeenCalledTimes(1);
    expect(handlers.onLibrary).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Back to library' }));
    expect(handlers.onLibrary).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Keep watching the credits' }));
    expect(handlers.onKeepWatching).toHaveBeenCalledTimes(1);
    expect(handlers.onWatched).toHaveBeenCalledTimes(1);
  });
});

describe('EnvironmentCard', () => {
  const NAMED =
    'CineFilm hasn’t seen this network before: Virgin Media Limited. It will remember your answer on this device.';
  const UNNAMED = 'CineFilm can’t tell which network this is, so it will ask again next time.';
  const handlers = () => ({ onTrain: vi.fn(), onAway: vi.fn(), onNotNow: vi.fn() });

  it('is a group named by its question and described by its text', () => {
    render(<EnvironmentCard operator="Virgin Media Limited" {...handlers()} />);
    const group = screen.getByRole('group', { name: 'Where are you watching?' });
    expect(group).toHaveAccessibleDescription(NAMED);
    expect(within(group).getByRole('heading', { level: 2 })).toHaveTextContent(
      'Where are you watching?',
    );
    expect(within(group).getByText(NAMED)).toBeInTheDocument();
  });

  it('says it cannot tell which network this is when there is no name', () => {
    render(<EnvironmentCard operator={null} {...handlers()} />);
    expect(
      screen.getByRole('group', { name: 'Where are you watching?' }),
    ).toHaveAccessibleDescription(UNNAMED);
  });

  it('has three plain buttons in order: On a train, Hotel or away, Not now', () => {
    render(<EnvironmentCard operator={null} {...handlers()} />);
    const buttons = within(screen.getByRole('group')).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['On a train', 'Hotel or away', 'Not now']);
    for (const button of buttons) expect(button).toHaveClass('btn--secondary');
    for (const button of buttons) expect(button).not.toHaveClass('btn--primary');
  });

  it('takes no focus', () => {
    render(<EnvironmentCard operator="Virgin Media Limited" {...handlers()} />);
    for (const button of screen.getAllByRole('button')) expect(button).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  it('is not a status: the player announces it', () => {
    render(<EnvironmentCard operator="Virgin Media Limited" {...handlers()} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('calls the handler of the button pressed, and no other', async () => {
    const h = handlers();
    render(<EnvironmentCard operator={null} {...h} />);
    await userEvent.click(screen.getByRole('button', { name: 'On a train' }));
    expect([
      h.onTrain.mock.calls.length,
      h.onAway.mock.calls.length,
      h.onNotNow.mock.calls.length,
    ]).toEqual([1, 0, 0]);
    await userEvent.click(screen.getByRole('button', { name: 'Hotel or away' }));
    expect([
      h.onTrain.mock.calls.length,
      h.onAway.mock.calls.length,
      h.onNotNow.mock.calls.length,
    ]).toEqual([1, 1, 0]);
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect([
      h.onTrain.mock.calls.length,
      h.onAway.mock.calls.length,
      h.onNotNow.mock.calls.length,
    ]).toEqual([1, 1, 1]);
  });
});

describe('StepDownMessage', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const props = () => ({
    from: '1080p',
    to: '720p',
    onKeep: vi.fn(),
    onExpire: vi.fn(),
    onFocusLost: vi.fn(),
  });
  // userEvent waits on timers of its own, which the fake clock must run.
  const setup = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
    return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  };
  const advance = (ms) => act(() => vi.advanceTimersByTime(ms));
  const keep = () => screen.getByRole('button', { name: 'Keep 1080p' });

  it('says which rung the picture dropped to, offers the one left, and takes no focus', () => {
    render(<StepDownMessage {...props()} />);
    expect(screen.getByTestId('step-down')).toHaveTextContent(
      'The connection is slow, so the picture dropped to 720p to keep playing.',
    );
    expect(keep()).toHaveAccessibleDescription(/dropped to 720p/);
    expect(keep()).not.toHaveFocus();
    // The player announces the words: a second live region would say them twice.
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('names Original with a capital', () => {
    render(<StepDownMessage {...props()} from="original" />);
    expect(screen.getByRole('button', { name: 'Keep Original' })).toBeInTheDocument();
  });

  it('has no button when the rung left is not on offer', () => {
    render(<StepDownMessage {...props()} onKeep={null} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('Keep calls onKeep', async () => {
    const given = props();
    render(<StepDownMessage {...given} />);
    await userEvent.click(keep());
    expect(given.onKeep).toHaveBeenCalledTimes(1);
  });

  it('expires after 8 s, and not a moment before', () => {
    setup();
    const given = props();
    render(<StepDownMessage {...given} />);
    advance(7999);
    expect(given.onExpire).not.toHaveBeenCalled();
    advance(1);
    expect(given.onExpire).toHaveBeenCalledTimes(1);
  });

  it('starts the 8 s again when it names another rung', () => {
    setup();
    const given = props();
    const { rerender } = render(<StepDownMessage {...given} />);
    advance(5000);
    rerender(<StepDownMessage {...given} to="480p" />);
    advance(7999);
    expect(given.onExpire).not.toHaveBeenCalled();
    advance(1);
    expect(given.onExpire).toHaveBeenCalledTimes(1);
  });

  const moveTo = (user, clientX) =>
    user.pointer({ target: screen.getByText(/dropped to 720p/), coords: { clientX, clientY: 5 } });

  it('expires at 8 s under a pointer that only rests where it appeared', async () => {
    const user = setup();
    const given = props();
    render(<StepDownMessage {...given} />);
    await user.hover(keep());
    advance(7999);
    expect(given.onExpire).not.toHaveBeenCalled();
    advance(1);
    expect(given.onExpire).toHaveBeenCalledTimes(1);
  });

  it('does not expire under a moving pointer, and gets the whole 8 s once it has left', async () => {
    const user = setup();
    const given = props();
    render(<StepDownMessage {...given} />);
    advance(7000);
    await moveTo(user, 10);
    await moveTo(user, 20);
    advance(2000);
    await moveTo(user, 30);
    advance(2999);
    expect(given.onExpire).not.toHaveBeenCalled();
    await user.unhover(screen.getByText(/dropped to 720p/));
    advance(7999);
    expect(given.onExpire).not.toHaveBeenCalled();
    advance(1);
    expect(given.onExpire).toHaveBeenCalledTimes(1);
  });

  it('lets go of a pointer that has been still for 3 s, and then runs the 8 s', async () => {
    const user = setup();
    const given = props();
    render(<StepDownMessage {...given} />);
    await moveTo(user, 10);
    await moveTo(user, 20);
    advance(3000);
    advance(7999);
    expect(given.onExpire).not.toHaveBeenCalled();
    advance(1);
    expect(given.onExpire).toHaveBeenCalledTimes(1);
  });

  it('holds for a press, as a finger’s, for 3 s before the 8 s run', async () => {
    const user = setup();
    const given = props();
    render(<StepDownMessage {...given} />);
    advance(7000);
    await user.pointer({ keys: '[TouchA>]', target: screen.getByText(/dropped to 720p/) });
    advance(2999);
    expect(given.onExpire).not.toHaveBeenCalled();
    advance(1);
    advance(8000);
    expect(given.onExpire).toHaveBeenCalledTimes(1);
  });

  it('is reached by Tab, and does not expire while it holds the focus', async () => {
    const user = setup();
    const given = props();
    render(
      <>
        <StepDownMessage {...given} />
        <button type="button">elsewhere</button>
      </>,
    );
    await user.tab();
    expect(keep()).toHaveFocus();
    advance(20000);
    expect(given.onExpire).not.toHaveBeenCalled();
    await user.tab();
    advance(8000);
    expect(given.onExpire).toHaveBeenCalledTimes(1);
  });

  it('hands the focus back when it goes with the focus inside', async () => {
    const given = props();
    const { unmount } = render(<StepDownMessage {...given} />);
    await userEvent.tab();
    unmount();
    expect(given.onFocusLost).toHaveBeenCalledTimes(1);
  });

  it('leaves the focus alone when it goes without it, and stops its clock', () => {
    setup();
    const given = props();
    const { unmount } = render(<StepDownMessage {...given} />);
    unmount();
    expect(given.onFocusLost).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(given.onExpire).not.toHaveBeenCalled();
  });
});
