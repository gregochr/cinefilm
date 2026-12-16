// The buffer curve's step: its shape and its reader (the replay rig, scripts/replay/curve.mjs, re-exports them). The
// player emits one per 5 s through `window.__cinefilmCurve(JSON.stringify(step))`.
//
// The step, numbers only, never a position:
//   { atMs, filmAheadS, requiredS, ceiling, rung, bankState, growth, stretches: [{ startS, endS }] }
//   atMs       milliseconds since playback start
//   filmAheadS film ahead of the playhead, in seconds
//   requiredS  R now, in seconds
//   ceiling    a level index, or null for no ceiling
//   ceilingId  the rung id of that level, or null: the playback record's ceiling is made from it (optional, kept as sent)
//   rung       the level index on screen
//   bankState  'off' | 'armed' | 'on' | 'turningOff'
//   growth     net film seconds gained per second at the fetched rung (gained less the second played, so negative
//              on a poor link and 0 when it just keeps up), or null when the link window is unusable
//   stretches  the merged stretches ahead, in seconds from now
// With the short-buffer option on (short-buffer-plan.md) the step also carries, optional and kept only when sent:
//   trusted     whether the link was trusted at this step (trust-the-link-plan.md): the ceiling's test left out the begun stretches
//   hlsDepthS   hls.js's forward depth in force (its `maxMaxBufferLength`), in seconds
// Each stretch's absolute time is atMs / 1000 + startS.
//
// Under the gear (gearing-plan.md, decision 12) the step also carries, each optional and kept only when sent:
//   keepS       the keep now, min(max(45, K), film left), in seconds
//   under45AtS  when the lowest rung's continuous path first falls under 45 s, from the last plan, or null
//   slackS      the allowance by which the planned rung's path can lead the lowest rung's, or null
//   lower, upper, share   the plan's pair as ladder levels and the share at the upper (upper and share null for one
//                         rung), or all null when the estimate is unusable
//   safety      whether the safety net is in force
//   safetyDrops, forcedSafety   the driver's running counts of safety-net entries and of the forced ones

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const finiteOrNull = (v) => v === null || finite(v);

export const BANK_STATES = ['off', 'armed', 'on', 'turningOff'];
export const MAX_STRETCHES = 1000;
/** The gear's optional fields: each is a number or null when sent. */
const GEAR_NUMBERS = [
  'keepS',
  'under45AtS',
  'slackS',
  'lower',
  'upper',
  'share',
  'safetyDrops',
  'forcedSafety',
];

/** The step as kept (only its own fields), or null when it is not a step. */
export function parseStep(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const { atMs, filmAheadS, requiredS, ceiling, rung, bankState, growth, stretches } = value;
  if (![atMs, filmAheadS, requiredS, rung].every(finite) || atMs < 0) return null;
  if (!finiteOrNull(ceiling) || !finiteOrNull(growth) || !BANK_STATES.includes(bankState))
    return null;
  if (!Array.isArray(stretches) || stretches.length > MAX_STRETCHES) return null;
  const kept = [];
  for (const s of stretches) {
    if (
      s === null ||
      typeof s !== 'object' ||
      !finite(s.startS) ||
      !finite(s.endS) ||
      s.endS < s.startS
    )
      return null;
    kept.push({ startS: s.startS, endS: s.endS });
  }
  const gear = {};
  for (const name of GEAR_NUMBERS) {
    if (value[name] === undefined) continue;
    if (!finiteOrNull(value[name])) return null;
    gear[name] = value[name];
  }
  if (value.ceilingId !== undefined) {
    if (value.ceilingId !== null && typeof value.ceilingId !== 'string') return null;
    gear.ceilingId = value.ceilingId;
  }
  if (value.hlsDepthS !== undefined) {
    if (!finite(value.hlsDepthS)) return null;
    gear.hlsDepthS = value.hlsDepthS;
  }
  if (value.trusted !== undefined) {
    if (typeof value.trusted !== 'boolean') return null;
    gear.trusted = value.trusted;
  }
  if (value.safety !== undefined) {
    if (typeof value.safety !== 'boolean') return null;
    gear.safety = value.safety;
  }
  return {
    atMs,
    filmAheadS,
    requiredS,
    ceiling,
    rung,
    bankState,
    growth,
    stretches: kept,
    ...gear,
  };
}
