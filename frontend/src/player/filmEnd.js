// The end of the film (docs/engineering/dip-plan.md, Phase 4). Once the buffer from the playhead reaches the film's end
// there is nothing left to fetch, so no rule of ours may lower the cap or the rung; and a known stretch that begins
// after the film's end is no need of the film's. Pure.

/** The film ahead the hold and the cap read once the rest is buffered: unbounded, as a finite figure (the hold counts a non-finite one as 0). */
export const UNBOUNDED_S = 1e9;

/**
 * Whether the rest of the film is buffered: the buffered range from the playhead (`aheadS` seconds, 0 when none holds
 * it) reaches `durationS` within `fragmentS` (one fragment's duration, the tolerance; 0 when unknown). An unknown or
 * non-positive duration is never true.
 */
export function restBuffered({ playheadS, aheadS, durationS, fragmentS = 0 }) {
  if (!Number.isFinite(durationS) || !(durationS > 0)) return false;
  if (!Number.isFinite(playheadS) || !(aheadS > 0)) return false;
  const tolerance = Number.isFinite(fragmentS) && fragmentS > 0 ? fragmentS : 0;
  return playheadS + aheadS >= durationS - tolerance;
}

/**
 * The stretches (`{ start, end, need, duration, ... }`, seconds from now) with the film's end `remainingS` seconds
 * from now taken out: one that starts at or after it is dropped; one that crosses it ends there, its `duration` and
 * `need` losing the cut part (so what had already played, `duration - end`, is unchanged). `null` stays `null`, and an
 * unknown remainder changes nothing.
 */
export function clipStretches(stretches, remainingS) {
  if (!stretches || !Number.isFinite(remainingS)) return stretches;
  const clipped = [];
  for (const s of stretches) {
    if (s.start >= remainingS) continue;
    if (s.end <= remainingS) {
      clipped.push(s);
      continue;
    }
    const cut = s.end - remainingS;
    clipped.push({
      ...s,
      end: remainingS,
      duration: s.duration - cut,
      need: Math.max(0, s.need - cut),
    });
  }
  return clipped;
}
