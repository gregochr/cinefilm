// The quality line under the player's title (handover §4), as parts: "Quality Auto (1080p)"; "Quality 720p", "Remote";
// "Quality Auto (480p)", "Remote", "Slow".
import { AUTO, isSlowRung, rungName } from './ladder.js';
import { HOME_KBPS } from './throughput.js';

/**
 * `quality` is what the viewer chose, `rung` what is playing, `top` the session's highest rung, `kbps` the
 * median measured throughput (null before any measurement: then only the top rung counts as home).
 * Home is a median of at least 20 Mbps and is not said; slow is 480p or lower; limited (spoken) when remote,
 * slow or when Auto sits below the top rung.
 */
export function indicatorModel({ quality, rung, top, kbps }) {
  const home = kbps === null ? rung === top : kbps >= HOME_KBPS;
  const slow = isSlowRung(rung);
  const name = rungName(rung);
  const parts = [quality === AUTO ? `Quality Auto (${name})` : `Quality ${name}`];
  if (!home) parts.push('Remote');
  if (slow) parts.push('Slow');
  return {
    parts,
    limited: !home || slow || (quality === AUTO && rung !== top),
    slow,
    // Slow *and* a known speed below home: the slow-connection card needs a measurement, not a cautious start.
    measuredSlow: slow && kbps !== null && kbps < HOME_KBPS,
  };
}
