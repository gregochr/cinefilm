import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PlayerDesk from './PlayerDesk.jsx';

const QUALITIES = [
  { id: 'auto', available: true },
  { id: 'original', available: true, bitrate: 18_400_000 },
  { id: '720p', available: true, premade: true },
  { id: '480p', available: false },
];
const AUDIO = [
  { id: 1, language: 'English', channels: '5.1', codec: 'AC3' },
  { id: 2, title: 'Commentary' },
];
const SUBS = [{ id: 3, language: 'French' }];

const handlers = () => ({
  onBack: vi.fn(),
  onSeek: vi.fn(),
  onSkip: vi.fn(),
  onTogglePlay: vi.fn(),
  onQuality: vi.fn(),
  onAudio: vi.fn(),
  onSubtitle: vi.fn(),
});

const props = (extra = {}) => ({
  title: 'Blade Runner 2049',
  indicator: { parts: ['Quality Auto (1080p)', 'Remote'], limited: false },
  positionMs: 4_324_000,
  durationMs: 9_840_000,
  bufferedMs: 5_000_000,
  playing: true,
  qualities: QUALITIES,
  quality: 'auto',
  width: 1920,
  activeRung: '1080p',
  audioStreams: AUDIO,
  audioValue: 1,
  subtitleStreams: SUBS,
  subtitleValue: 'off',
  ...handlers(),
  ...extra,
});

const timing = (extra = {}) => ({
  available: true,
  offsets: [250],
  onEarlier: vi.fn(),
  onLater: vi.fn(),
  onReset: vi.fn(),
  ...extra,
});
const wrong = (extra = {}) => ({ available: true, onWrong: vi.fn(), ...extra });

const button = (name) => screen.getByRole('button', { name });
const row = (name) => screen.getByRole('group', { name });
const inRow = (group, name) => within(row(group)).getByRole('button', { name });
const names = (group) =>
  within(row(group))
    .getAllByRole('button')
    .map((b) => b.getAttribute('aria-label') ?? b.textContent);

let scrolled;
// jsdom calls every focus visible, a click's included.
let keyboard;
beforeEach(() => {
  keyboard = true;
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function focusVisible(selector) {
    return selector === ':focus-visible' ? keyboard : matches.call(this, selector);
  });
  scrolled = [];
  Element.prototype.scrollIntoView = function scrollIntoView() {
    scrolled.push(this.textContent);
  };
});
afterEach(() => {
  delete Element.prototype.scrollIntoView;
  vi.restoreAllMocks();
});

describe('the title row', () => {
  it('has the way back, the title, the year, the quality line and the clock', async () => {
    const p = props({ year: 2017 });
    render(<PlayerDesk {...p} />);
    expect(screen.getByText('Blade Runner 2049')).toBeInTheDocument();
    expect(screen.getByText('2017')).toBeInTheDocument();
    expect(screen.getByText('Quality Auto (1080p)')).toBeInTheDocument();
    expect(screen.getByText('Remote')).toBeInTheDocument();
    expect(screen.getByText('Connection is good.')).toBeInTheDocument();
    expect(screen.getByTestId('player-clock')).toHaveTextContent('1:12:04 of 2:44:00');
    await userEvent.click(button('Back to Details'));
    expect(p.onBack).toHaveBeenCalledTimes(1);
  });

  it('says so when the connection is limited', () => {
    render(<PlayerDesk {...props({ indicator: { parts: ['Slow'], limited: true } })} />);
    expect(screen.getByText('Connection is limited.')).toBeInTheDocument();
  });

  it('keeps the status region mounted and fills it in place', () => {
    const p = props();
    const { rerender } = render(<PlayerDesk {...p} />);
    const before = screen.getAllByRole('status');
    const region = before.find((s) => s.textContent === '');
    expect(region).toBeInTheDocument();
    rerender(<PlayerDesk {...p} status="Reconnecting…" />);
    expect(region).toHaveTextContent('Reconnecting…');
  });
});

describe('the scrubber and transport', () => {
  it('shows how far the film is buffered', () => {
    render(<PlayerDesk {...props()} />);
    const width = parseFloat(screen.getByTestId('scrubber-buffered').style.width);
    expect(width).toBeCloseTo((5_000_000 / 9_840_000) * 100);
  });

  it('seeks, skips ten seconds each way and pauses', async () => {
    const p = props();
    render(<PlayerDesk {...p} />);
    screen.getByRole('slider', { name: 'Seek' }).focus();
    await userEvent.keyboard('{End}');
    expect(p.onSeek).toHaveBeenCalledWith(9_840_000);
    await userEvent.click(button('Back 10 seconds'));
    await userEvent.click(button('Forward 10 seconds'));
    expect(p.onSkip.mock.calls).toEqual([[-10], [10]]);
    await userEvent.click(button('Pause'));
    expect(p.onTogglePlay).toHaveBeenCalledTimes(1);
  });

  it('offers Play while paused', () => {
    render(<PlayerDesk {...props({ playing: false })} />);
    expect(button('Play')).toBeInTheDocument();
  });
});

describe('the rows of choices', () => {
  it('names each quality with its detail, shows the rung Auto plays, and presses the current one', () => {
    render(<PlayerDesk {...props()} />);
    expect(names('Quality')).toEqual([
      'Auto (1080p)',
      'Original, 1080p, 18.4 Mbps',
      '720p, pre-made',
      '480p',
    ]);
    expect(inRow('Quality', 'Auto (1080p)')).toHaveTextContent('Auto (1080p)');
    expect(inRow('Quality', '720p, pre-made')).toHaveTextContent(/^720p$/);
    expect(inRow('Quality', 'Auto (1080p)')).toHaveAttribute('aria-pressed', 'true');
    expect(inRow('Quality', '720p, pre-made')).toHaveAttribute('aria-pressed', 'false');
    expect(inRow('Quality', '480p')).toBeDisabled();
  });

  it('names audio with its codec and Off with its note, and presses the current of each', () => {
    render(<PlayerDesk {...props()} />);
    expect(names('Audio')).toEqual(['English 5.1, AC3', 'Commentary']);
    expect(names('Subtitles')).toEqual(['Off, forced if needed', 'French']);
    expect(inRow('Audio', 'English 5.1, AC3')).toHaveAttribute('aria-pressed', 'true');
    expect(inRow('Audio', 'Commentary')).toHaveAttribute('aria-pressed', 'false');
    expect(inRow('Subtitles', 'Off, forced if needed')).toHaveAttribute('aria-pressed', 'true');
  });

  it('presses a choice whose value came as text', () => {
    render(<PlayerDesk {...props({ audioValue: '2', subtitleValue: '3' })} />);
    expect(inRow('Audio', 'Commentary')).toHaveAttribute('aria-pressed', 'true');
    expect(inRow('Subtitles', 'French')).toHaveAttribute('aria-pressed', 'true');
  });

  it('hands each choice to its handler and leaves focus on it, though the handler takes it away', async () => {
    const elsewhere = () => screen.getByRole('slider').focus();
    const p = props({ onQuality: vi.fn(elsewhere) });
    render(<PlayerDesk {...p} />);
    await userEvent.click(inRow('Quality', '720p, pre-made'));
    expect(p.onQuality).toHaveBeenCalledWith('720p');
    expect(inRow('Quality', '720p, pre-made')).toHaveFocus();
    await userEvent.click(inRow('Audio', 'Commentary'));
    expect(p.onAudio).toHaveBeenCalledWith(2);
    await userEvent.click(inRow('Subtitles', 'French'));
    expect(p.onSubtitle).toHaveBeenCalledWith(3);
    expect(inRow('Subtitles', 'French')).toHaveFocus();
  });

  it('locks the qualities of a stopped playback and says why', async () => {
    const p = props({ stopped: true });
    render(<PlayerDesk {...p} />);
    const other = inRow('Quality', '720p, pre-made');
    expect(other).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(other);
    expect(p.onQuality).not.toHaveBeenCalled();
    expect(row('Quality')).toHaveAccessibleDescription(
      'Quality can’t change while playback is stopped.',
    );
    await userEvent.click(inRow('Audio', 'Commentary'));
    expect(p.onAudio).toHaveBeenCalled();
  });

  it('says the worker is offline', () => {
    const qualities = [
      { id: 'auto', available: false },
      { id: 'original', available: true },
    ];
    render(<PlayerDesk {...props({ qualities, quality: 'original' })} />);
    expect(row('Quality')).toHaveAccessibleDescription(/the transcode worker is offline/);
  });

  it('has no note when there is nothing to say', () => {
    render(<PlayerDesk {...props()} />);
    expect(row('Quality')).not.toHaveAccessibleDescription();
    expect(row('Subtitles')).not.toHaveAccessibleDescription();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says a film without subtitles has none', () => {
    render(<PlayerDesk {...props({ subtitleStreams: [] })} />);
    expect(row('Subtitles')).toHaveTextContent('None for this film');
    expect(within(row('Subtitles')).queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers the full file, and Off alone for a forced one', () => {
    const p = props({ subtitleStreams: [], hasFullSubtitle: true, subtitleValue: 'full' });
    const { rerender } = render(<PlayerDesk {...p} />);
    expect(inRow('Subtitles', 'English (full)')).toHaveAttribute('aria-pressed', 'true');
    rerender(<PlayerDesk {...p} hasFullSubtitle={false} hasForcedSubtitle subtitleValue="off" />);
    expect(names('Subtitles')).toEqual(['Off, forced if needed']);
  });
});

describe('scrolling to the current choice', () => {
  it('brings each pressed button in when the rows appear, and again when it changes', () => {
    const p = props();
    const { rerender } = render(<PlayerDesk {...p} />);
    expect(scrolled).toEqual(['Auto (1080p)', 'English 5.1', 'Off']);
    scrolled = [];
    rerender(<PlayerDesk {...p} positionMs={1} />);
    expect(scrolled).toEqual([]);
    rerender(<PlayerDesk {...p} subtitleValue={3} />);
    expect(scrolled).toEqual(['French']);
    scrolled = [];
    rerender(<PlayerDesk {...p} subtitleValue={3} quality="720p" />);
    expect(scrolled).toEqual(['720p']);
    scrolled = [];
    rerender(<PlayerDesk {...p} subtitleValue={3} quality="720p" audioValue={2} />);
    expect(scrolled).toEqual(['Commentary']);
  });

  it('brings a button focused from the keyboard in whole', () => {
    render(<PlayerDesk {...props()} />);
    scrolled = [];
    inRow('Audio', 'Commentary').focus();
    expect(scrolled).toEqual(['Commentary']);
  });

  it('leaves a button under a pointer where it is, so that its click lands', async () => {
    const p = props();
    render(<PlayerDesk {...p} />);
    scrolled = [];
    keyboard = false;
    await userEvent.click(inRow('Audio', 'Commentary'));
    expect(scrolled).toEqual([]);
    expect(p.onAudio).toHaveBeenCalledWith(2);
  });
});

describe('subtitle timing and "Subtitles are wrong"', () => {
  it('follow the choices in the same row, as plain buttons', async () => {
    const t = timing();
    const w = wrong();
    render(<PlayerDesk {...props({ timing: t, wrong: w })} />);
    expect(names('Subtitles').slice(2)).toEqual([
      'Show lines 0.25 seconds earlier',
      'Show lines 0.25 seconds later',
      'Reset timing',
      'Subtitles are wrong',
    ]);
    const earlier = inRow('Subtitles', 'Show lines 0.25 seconds earlier');
    expect(earlier).toHaveTextContent('Earlier');
    expect(earlier).not.toHaveAttribute('aria-pressed');
    expect(row('Subtitle timing')).toContainElement(earlier);
    await userEvent.click(earlier);
    await userEvent.click(inRow('Subtitles', 'Show lines 0.25 seconds later'));
    await userEvent.click(button('Reset timing'));
    await userEvent.click(button('Subtitles are wrong'));
    expect(t.onEarlier).toHaveBeenCalledTimes(1);
    expect(t.onLater).toHaveBeenCalledTimes(1);
    expect(t.onReset).toHaveBeenCalledTimes(1);
    expect(w.onWrong).toHaveBeenCalledTimes(1);
  });

  it('are absent when not offered', () => {
    render(
      <PlayerDesk
        {...props({ timing: timing({ available: false }), wrong: wrong({ available: false }) })}
      />,
    );
    expect(names('Subtitles')).toHaveLength(2);
    expect(screen.queryByText(/^Timing:/)).not.toBeInTheDocument();
  });

  it('do nothing while blocked, and keep focus', async () => {
    const t = timing({ busy: true });
    const w = wrong({ busy: true });
    render(<PlayerDesk {...props({ timing: t, wrong: w })} />);
    for (const name of ['Reset timing', 'Removing…']) {
      expect(button(name)).toHaveAttribute('aria-disabled', 'true');
      button(name).focus();
      await userEvent.keyboard('{Enter}');
      expect(button(name)).toHaveFocus();
    }
    expect(t.onReset).not.toHaveBeenCalled();
    expect(w.onWrong).not.toHaveBeenCalled();
  });

  it('reads the offset in a status that describes the row, from before there is one', () => {
    const p = props({ timing: timing({ offsets: null }) });
    const { rerender } = render(<PlayerDesk {...p} />);
    const readout = screen
      .getAllByRole('status')
      .find((s) => s.id && row('Subtitles').getAttribute('aria-describedby').includes(s.id));
    expect(readout).toBeEmptyDOMElement();
    rerender(<PlayerDesk {...p} timing={timing()} />);
    expect(readout).toHaveTextContent('Timing: +0.25 s');
    expect(row('Subtitles')).toHaveAccessibleDescription('Timing: +0.25 s');
  });

  it('shows both problems as alerts that describe the row', () => {
    render(
      <PlayerDesk
        {...props({
          timing: timing({ problem: 'Timing failed.' }),
          wrong: wrong({ problem: 'Removal failed.' }),
        })}
      />,
    );
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Removal failed.',
      'Timing failed.',
    ]);
    expect(row('Subtitles')).toHaveAccessibleDescription(
      'Timing: +0.25 s Removal failed. Timing failed.',
    );
  });

  it('shows a removal problem without timing', () => {
    render(<PlayerDesk {...props({ wrong: wrong({ problem: 'Removal failed.' }) })} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Removal failed.');
    expect(row('Subtitles')).toHaveAccessibleDescription('Removal failed.');
  });

  it('puts focus on the pressed subtitle when the button it was on goes', async () => {
    const p = props();
    const { rerender } = render(<PlayerDesk {...p} wrong={wrong()} />);
    await userEvent.click(button('Subtitles are wrong'));
    rerender(<PlayerDesk {...p} wrong={wrong({ available: false })} />);
    expect(inRow('Subtitles', 'Off, forced if needed')).toHaveFocus();
  });

  it('puts focus on the pressed subtitle, not the first, when "Subtitles are wrong" goes', () => {
    const p = props({ subtitleValue: 3 });
    const { rerender } = render(<PlayerDesk {...p} wrong={wrong()} />);
    button('Subtitles are wrong').focus();
    rerender(<PlayerDesk {...p} wrong={wrong({ available: false })} />);
    expect(inRow('Subtitles', 'French')).toHaveFocus();
  });

  it.each(['Show lines 0.25 seconds earlier', 'Show lines 0.25 seconds later', 'Reset timing'])(
    'puts focus on the pressed subtitle when "%s" goes while holding it',
    (name) => {
      const p = props({ subtitleValue: 3 });
      const { rerender } = render(<PlayerDesk {...p} timing={timing()} />);
      button(name).focus();
      rerender(<PlayerDesk {...p} timing={timing({ available: false })} />);
      expect(inRow('Subtitles', 'French')).toHaveFocus();
    },
  );

  it('puts focus there when both kinds of button leave at once', () => {
    const p = props({ subtitleValue: 3 });
    const { rerender } = render(<PlayerDesk {...p} timing={timing()} wrong={wrong()} />);
    button('Subtitles are wrong').focus();
    rerender(
      <PlayerDesk
        {...p}
        timing={timing({ available: false })}
        wrong={wrong({ available: false })}
      />,
    );
    expect(inRow('Subtitles', 'French')).toHaveFocus();
  });

  it('brings the button it lands on into view, though focus by code is not visible focus', () => {
    keyboard = false;
    const p = props({ subtitleValue: 3 });
    const { rerender } = render(<PlayerDesk {...p} wrong={wrong()} />);
    button('Subtitles are wrong').focus();
    scrolled = [];
    rerender(<PlayerDesk {...p} wrong={wrong({ available: false })} />);
    expect(scrolled).toEqual(['French']);
  });

  it('takes the first choice, else the play button, when none is pressed', () => {
    const p = props({ subtitleValue: 'gone' });
    const { rerender } = render(<PlayerDesk {...p} wrong={wrong()} />);
    button('Subtitles are wrong').focus();
    rerender(<PlayerDesk {...p} wrong={null} />);
    expect(inRow('Subtitles', 'Off, forced if needed')).toHaveFocus();

    rerender(<PlayerDesk {...p} subtitleStreams={[]} wrong={wrong()} />);
    button('Subtitles are wrong').focus();
    rerender(<PlayerDesk {...p} subtitleStreams={[]} wrong={null} />);
    expect(button('Pause')).toHaveFocus();
  });
});

describe('a request to focus a row', () => {
  it.each([
    ['quality', 'Quality', '720p, pre-made'],
    ['audio', 'Audio', 'Commentary'],
    ['subtitles', 'Subtitles', 'French'],
  ])('goes to the pressed button of %s', (column, group, name) => {
    const p = props({ quality: '720p', audioValue: 2, subtitleValue: 3 });
    const { rerender } = render(<PlayerDesk {...p} />);
    rerender(<PlayerDesk {...p} focusRow={{ column }} />);
    expect(inRow(group, name)).toHaveFocus();
  });

  it('brings the button into view, though focus by code is not visible focus', () => {
    keyboard = false;
    const p = props({ audioValue: 2 });
    const { rerender } = render(<PlayerDesk {...p} />);
    scrolled = [];
    rerender(<PlayerDesk {...p} focusRow={{ column: 'audio' }} />);
    expect(scrolled).toEqual(['Commentary']);
  });

  it('is honoured on mount, and again for each new request only', () => {
    const request = { column: 'audio' };
    const p = props({ focusRow: request });
    const { rerender } = render(<PlayerDesk {...p} />);
    expect(inRow('Audio', 'English 5.1, AC3')).toHaveFocus();
    button('Pause').focus();
    rerender(<PlayerDesk {...p} positionMs={1} />);
    expect(button('Pause')).toHaveFocus();
    rerender(<PlayerDesk {...p} focusRow={{ column: 'audio' }} />);
    expect(inRow('Audio', 'English 5.1, AC3')).toHaveFocus();
  });

  it('takes the first enabled button when the pressed one is disabled or missing', () => {
    const qualities = [
      { id: '1080p', available: false },
      { id: '720p', available: true },
    ];
    render(
      <PlayerDesk {...props({ qualities, quality: '1080p', focusRow: { column: 'quality' } })} />,
    );
    expect(inRow('Quality', '720p')).toHaveFocus();
  });

  it('takes the play button when the row has nothing', () => {
    render(<PlayerDesk {...props({ subtitleStreams: [], focusRow: { column: 'subtitles' } })} />);
    expect(button('Pause')).toHaveFocus();
  });
});

describe('the keyboard', () => {
  it('tabs through the desk in reading order', async () => {
    render(<PlayerDesk {...props()} />);
    const order = [
      button('Back to Details'),
      screen.getByRole('slider'),
      button('Back 10 seconds'),
      button('Pause'),
      button('Forward 10 seconds'),
      inRow('Quality', 'Auto (1080p)'),
      inRow('Quality', 'Original, 1080p, 18.4 Mbps'),
      inRow('Quality', '720p, pre-made'),
      inRow('Audio', 'English 5.1, AC3'),
      inRow('Audio', 'Commentary'),
      inRow('Subtitles', 'Off, forced if needed'),
      inRow('Subtitles', 'French'),
    ];
    for (const element of order) {
      await userEvent.tab();
      expect(element).toHaveFocus();
    }
  });

  it('presses the focused button with Enter and with Space', async () => {
    const p = props();
    render(<PlayerDesk {...p} />);
    inRow('Audio', 'Commentary').focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    expect(p.onAudio.mock.calls).toEqual([[2], [2]]);
  });

  it('lets the arrows, the letters and Space off a button reach the player, untouched', async () => {
    const seen = [];
    const hear = (e) => seen.push([e.key, e.defaultPrevented]);
    render(<PlayerDesk {...props()} />);
    // Where the player listens is above the desk: what gets this far got past it.
    document.addEventListener('keydown', hear);
    for (const target of [screen.getByRole('slider'), inRow('Audio', 'Commentary')]) {
      seen.length = 0;
      target.focus();
      await userEvent.keyboard('{ArrowLeft}{ArrowRight}{ArrowUp}{ArrowDown}aq{Escape}');
      expect(seen).toEqual(
        ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a', 'q', 'Escape'].map((key) => [
          key,
          false,
        ]),
      );
    }
    seen.length = 0;
    screen.getByRole('slider').focus();
    await userEvent.keyboard(' ');
    expect(seen).toEqual([[' ', false]]);
    document.removeEventListener('keydown', hear);
  });
});
