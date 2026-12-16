// The buffer curve (docs/engineering/buffer-curve-plan.md, decisions 2, 3, 4 and 6, amended by Amendment 2): the
// film ahead the player must hold from now on to meet every dead stretch, and the highest rung that keeps the
// projected film ahead at or above it over the next minute. Safety is tested on one curve R, built with the lowest
// rung's growth; only the bank's need is judged on the curve R_b of `b`, the rung the bank fetches. Pure.
//
// Two link figures (dip-plan.md, Phase 2a): `link`, the short window, is what the next minute is projected on
// (`projectionSafe`); `longLink`, the long window, gives the growth R and R_b assume for the refill between the
// stretches. A dip in the short figure then does not stack every stretch's need on the other. `longLink` null (or absent)
// means `link` too, so with one figure the answers are as they were.

export const H_S = 60;
/** A rung above the last ceiling must be safe against R + this many film seconds (hysteresis; Amendment 1). */
export const MARGIN_S = 30;

/** The least growth at which a banked rung is the bank's rung `b` (Amendment 2); below it the lowest banked rung is. */
export const G_BANK_MIN = 0.25;

/** A further fall of the ceiling waits this long after the last one (dip-plan.md, 2b). */
export const FALL_DWELL_S = 60;
/** With less film ahead than this, the ceiling falls at once to the curve's answer (dip-plan.md, 2b). */
export const FALL_ESCAPE_S = 180;

const EPS = 1e-9;
const G_MAX = 1e6;

/** Film seconds gained per second of wall time fetching at `rung`, less the second played (decision 3). */
export const growth = (link, rung) =>
  1 / Math.max(link.w + (link.d * rung.rate) / link.rate, 1 / (G_MAX + 1)) - 1;

// A stretch that has begun (start 0) needs only what is left of it: its need less the part already played.
const memberNeed = (s) => (s.start <= 0 ? Math.max(0, s.need - (s.duration - s.end)) : s.need);

/**
 * Decision 2: entries that overlap or touch become one `{ start, end, need }`; the need is the largest of each
 * member's need plus how long after the merged start it begins.
 */
export function mergeStretches(stretches) {
  const groups = [];
  for (const s of [...stretches].sort((a, b) => a.start - b.start)) {
    const last = groups.at(-1);
    if (last && s.start <= last.end) {
      last.end = Math.max(last.end, s.end);
      last.members.push(s);
    } else {
      groups.push({ start: s.start, end: s.end, members: [s] });
    }
  }
  return groups.map((g) => ({
    start: g.start,
    end: g.end,
    need: Math.max(...g.members.map((m) => memberNeed(m) + m.start - g.start)),
  }));
}

/**
 * Decision 3: R worked backwards from the last merged stretch. `rs` is R at a stretch's start, from which it falls 1 s per second to `rs - len` at the end, where it steps down to `re` (R after the stretch);
 * `gpos` is the growth of the rung the curve is for (never below 0: the lowest rung's for R, `b`'s for R_b). Returns `{ at(t), stretches }`.
 */
export function requiredCurve(merged, gpos) {
  // Stryker disable next-line ArrayDeclaration: every slot is assigned, last to first, before any is read, so `new Array()` ends as the same array
  const stretches = new Array(merged.length);
  for (let i = merged.length - 1; i >= 0; i--) {
    const m = merged[i];
    const re =
      i === merged.length - 1
        ? 0
        : Math.max(0, stretches[i + 1].rs - (merged[i + 1].start - m.end) * gpos);
    stretches[i] = { start: m.start, end: m.end, re, rs: Math.max(m.need, re + m.end - m.start) };
  }
  const at = (t) => {
    const k = stretches.find((s) => t <= s.end);
    if (!k) return 0;
    if (t > k.start) return k.rs - (t - k.start);
    return Math.max(0, k.rs - (k.start - t) * gpos);
  };
  return { at, stretches };
}

/** R's breakpoints from 0 to the last stretch's end, for the chart. */
function curvePoints(req, gpos) {
  const pts = [];
  const push = (t, r) => {
    const last = pts.at(-1);
    if (!last || last.t !== t || last.r !== r) pts.push({ t, r });
  };
  let cursor = 0;
  for (const s of req.stretches) {
    push(cursor, Math.max(0, s.rs - (s.start - cursor) * gpos));
    if (gpos > 0 && s.rs > 0) {
      const clip = s.start - s.rs / gpos;
      if (clip > cursor && clip < s.start) push(clip, 0);
    }
    push(s.start, s.rs);
    push(s.end, s.rs - (s.end - s.start));
    push(s.end, s.re);
    cursor = s.end;
  }
  return pts;
}

/**
 * Decision 4: is the projected film ahead at `rung` at or above R at every moment of the next H_S seconds?
 * Piecewise linear, so only the corners are checked: now, each stretch's start and end inside the minute, where
 * draining or growth reaches `limit`, and H_S. Dead inside stretches; film above the limit drains at 1 s per
 * second with no fetch; growth stops at the limit.
 */
export function projectionSafe({ req, merged, filmAhead, link, rung, limit, margin = 0 }) {
  const g = growth(link, rung);
  let p = filmAhead;
  const ok = (t) => p >= req.at(t) + margin - EPS;
  if (!ok(0)) return false;
  const times = [0, H_S];
  for (const s of merged) for (const t of [s.start, s.end]) if (t > 0 && t < H_S) times.push(t);
  times.sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) {
    const [a, b] = [times[i - 1], times[i]];
    const mid = (a + b) / 2;
    if (merged.some((s) => s.start < mid && mid < s.end)) {
      p -= b - a;
      if (!ok(b)) return false;
      continue;
    }
    let t = a;
    if (p > limit) {
      const dt = Math.min(b - t, p - limit);
      p -= dt;
      t += dt;
      if (!ok(t)) return false;
    }
    if (t < b && g > 0 && p < limit) {
      const dt = Math.min(b - t, (limit - p) / g);
      p += g * dt;
      t += dt;
      if (!ok(t)) return false;
    }
    if (t < b && g <= 0) p += g * (b - t);
    if (!ok(b)) return false;
  }
  return true;
}

// The largest R anywhere in [0, window]: at its ends and at each stretch start (R is convex between them).
const maxRequired = (req, window) =>
  Math.max(
    req.at(0),
    req.at(window),
    ...req.stretches.filter((s) => s.start <= window).map((s) => s.rs),
  );

// The merged stretches and, per rung, a curve with that rung's growth (never below 0), built when asked.
function model(stretches, longLink) {
  const merged = mergeStretches(stretches);
  const curveOf = (rung) => {
    const gpos = Math.max(0, growth(longLink, rung));
    return { req: requiredCurve(merged, gpos), gpos };
  };
  return { merged, curveOf };
}

// Decision 4's limit for a rung: the bank's when it counts (on, or on within H) and the rung is banked.
const limitOf = (rung, bankCounts) =>
  bankCounts && rung.bankS !== null ? rung.bankS : rung.depthS;

/**
 * Decision 8: is `rungs[index]` safe from `filmAhead` seconds of film (the re-bank's 300 s), by decision 4's test
 * against R (the lowest rung's curve), with the bank counted as `bankOn` / `leadS` say? True when there is nothing
 * to protect (no stretch, or no link).
 */
export function rungSafe({
  stretches,
  filmAhead,
  link,
  longLink = null,
  rungs,
  index,
  bankOn,
  leadS,
}) {
  if (!link || !stretches || stretches.length === 0) return true;
  const { merged, curveOf } = model(stretches, longLink ?? link);
  const rung = rungs[index];
  return projectionSafe({
    req: curveOf(rungs[0]).req,
    merged,
    filmAhead,
    link,
    rung,
    limit: limitOf(rung, bankOn || leadS <= H_S),
  });
}

/**
 * `stretches` `{ start, end, need, duration }` (seconds from now) or `null`; `filmAhead` seconds; `link`
 * `{ w, d, rate }` or `null` (the short figure; `longLink`, the long one, builds R and R_b; null means `link`);
 * `rungs` ascending `{ id, rate, depthS, bankS }` (`bankS` `null` above 480p);
 * `bankOn`; `leadS` (decision 6's L); `lastCeiling` the previous answer's ceiling id or null (hysteresis: a rung
 * above it must be safe against R + MARGIN_S). Returns `null` when the link is unusable (keep the last
 * answer), else `{ ceiling, needed, frontNeed, curve }`: `ceiling` the highest rung safe against R, the lowest
 * rung's curve (`null` for no cap); `needed` whether the bank is needed: R_b rises above b's depth within L + H, or
 * b is unsafe against R_b (b the highest banked rung with growth >= G_BANK_MIN, else the lowest banked);
 * `frontNeed` R_b at the next stretch's start; `curve` R, always. `trustBegun` (trust-the-link-plan.md, decision 2; default
 * false): the ceiling's safety test leaves out the members that have begun (`start <= 0`) and no rung above the banked
 * ones is chosen; `needed`, `frontNeed` and `curve` are as without it.
 */
export function chooseCurve({
  stretches,
  filmAhead,
  link,
  longLink = null,
  rungs,
  bankOn,
  leadS,
  lastCeiling = null,
  trustBegun = false,
}) {
  if (!link) return null;
  if (!stretches || stretches.length === 0) {
    return { ceiling: null, needed: false, frontNeed: 0, curve: [] };
  }
  const { merged, curveOf } = model(stretches, longLink ?? link);
  const lowest = curveOf(rungs[0]);
  const safeOn = (req, rung, limit, margin = 0, over = merged) =>
    projectionSafe({ req, merged: over, filmAhead, link, rung, limit, margin });
  const banked = rungs.filter((r) => r.bankS !== null);
  const b = banked.findLast((r) => growth(link, r) >= G_BANK_MIN) ?? banked[0] ?? rungs[0];
  const bCurve = curveOf(b);
  const needed =
    banked.length === 0 ||
    maxRequired(bCurve.req, leadS + H_S) > b.depthS ||
    (merged[0].start <= leadS + H_S && !safeOn(bCurve.req, b, b.bankS));
  const bankCounts = bankOn || leadS <= H_S;
  // trust-the-link-plan.md, decision 2: while the link is trusted the begun members are left out BEFORE merging, for
  // the ceiling's safety test only, and the ceiling stops at the banked rungs (480p). `needed`, b, `frontNeed` and the
  // curve returned above keep the full list.
  const trusted = trustBegun
    ? model(
        stretches.filter((s) => s.start > 0),
        longLink ?? link,
      )
    : null;
  const ceilingReq = trusted ? trusted.curveOf(rungs[0]).req : lowest.req;
  const ceilingMerged = trusted ? trusted.merged : merged;
  const lastIndex = rungs.findIndex((r) => r.id === lastCeiling);
  const index = rungs.findLastIndex(
    (rung, i) =>
      (rung.bankS !== null || !(needed || trustBegun)) &&
      safeOn(
        ceilingReq,
        rung,
        limitOf(rung, bankCounts),
        lastIndex >= 0 && i > lastIndex ? MARGIN_S : 0,
        ceilingMerged,
      ),
  );
  const chosen = rungs[index]; // -1 when none is safe: undefined
  return {
    ceiling: (chosen ?? rungs[0]).id,
    needed: needed || !chosen,
    frontNeed: bCurve.req.stretches[0].rs,
    curve: curvePoints(lowest.req, lowest.gpos),
  };
}

/**
 * The Auto cap to apply (dip-plan.md, the amendment to 2b): a fall from the cap now held, `previous` (a rung id, null
 * for no cap, the top; `undefined` when none is held yet: nothing to limit), to `next` (the curve's ceiling, same
 * form) goes one rung, and a further fall waits FALL_DWELL_S after `lastFallAt` (ms, or null). A fall goes straight to
 * `next` when `filmAhead` is under FALL_ESCAPE_S or under `requiredS` (R now), or when the first merged stretch starts
 * within `stretchInS` of now (H_S + FALL_DWELL_S; null for none). A rise resets the dwell. Returns `{ ceiling,
 * fellAt }`: `fellAt` is `nowMs` when a fall was applied, null after a rise, else `lastFallAt`.
 */
export function limitFall({
  previous,
  next,
  rungs,
  lastFallAt,
  nowMs,
  filmAhead,
  requiredS = 0,
  stretchInS = null,
}) {
  if (previous === undefined) return { ceiling: next, fellAt: null };
  const indexOf = (id) => (id === null ? rungs.length - 1 : rungs.findIndex((r) => r.id === id));
  const from = indexOf(previous);
  const to = indexOf(next);
  if (from < 0 || to < 0) return { ceiling: next, fellAt: lastFallAt };
  if (to > from) return { ceiling: next, fellAt: null };
  if (to === from) return { ceiling: next, fellAt: lastFallAt };
  const escape =
    filmAhead < FALL_ESCAPE_S ||
    filmAhead < requiredS ||
    (stretchInS !== null && stretchInS <= H_S + FALL_DWELL_S);
  if (escape) return { ceiling: next, fellAt: nowMs };
  if (lastFallAt !== null && nowMs - lastFallAt < FALL_DWELL_S * 1000) {
    return { ceiling: previous, fellAt: lastFallAt };
  }
  return { ceiling: rungs[from - 1].id, fellAt: nowMs };
}
