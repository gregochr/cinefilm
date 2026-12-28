// What the player's panel and the folded laptop's rows of buttons both offer, so that the rules are written once.
import { subtitleTiming } from '../state/subtitleFixCopy.js';
import { EARLIER, LATER, timingReadout } from '../state/subtitleTiming.js';
import { workerOffline } from './ladder.js';
import { subtitleOptions } from './tracks.js';

// planner, review
const STOPPED_NOTE = 'Quality can’t change while playback is stopped.';
const OFFLINE_NOTE =
  'Lower qualities unavailable right now — the transcode worker is offline. Pre-made versions still play.';

/** What has to be said under the qualities, or null. `stopped`: Admin stopped the playback, which outranks the rest. */
export function qualityNote(qualities, stopped) {
  if (stopped) return STOPPED_NOTE;
  return workerOffline(qualities) ? OFFLINE_NOTE : null;
}

/**
 * The subtitle choices. `options` is empty when the film has nothing to choose; `empty` when there is also nothing to
 * act on, which is said in a plain note.
 */
export function subtitleChoices({ streams, hasForced, hasFull, timing, wrong }) {
  const noChoices = streams.length === 0 && !hasForced && !hasFull;
  return {
    options: noChoices ? [] : subtitleOptions(streams, hasFull),
    empty: noChoices && !timing?.available && !wrong?.available,
  };
}

/** The words of the timing readout: saving while a change is on its way, else the offset, else null. */
export function readoutText(timing) {
  if (timing?.busy || timing?.loading) return subtitleTiming.busy;
  const offset = timingReadout(timing?.offsets);
  return offset ? subtitleTiming.readout(offset) : null;
}

/**
 * "Earlier", "Later" and "Reset timing". `blocked` while a change is saved, when the files are frozen, or when a press
 * would move nothing. `spoken` is the accessible name; `detail` the size of the step, if it has one.
 */
export function timingActions(timing) {
  const blocked = timing.busy || timing.frozen;
  return [
    {
      label: subtitleTiming.earlier,
      spoken: EARLIER.spoken,
      detail: EARLIER.label,
      onPress: timing.onEarlier,
      blocked: Boolean(blocked || timing.atEarliest),
    },
    {
      label: subtitleTiming.later,
      spoken: LATER.spoken,
      detail: LATER.label,
      onPress: timing.onLater,
      blocked: Boolean(blocked || timing.atLatest),
    },
    {
      label: subtitleTiming.reset,
      spoken: subtitleTiming.reset,
      detail: null,
      onPress: timing.onReset,
      blocked: Boolean(blocked || timing.atZero),
    },
  ];
}
