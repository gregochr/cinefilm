// The buffer curve's steps, as the replay rig logs and draws them (plan: docs/engineering/buffer-curve-plan.md,
// "The chart"). The player calls `window.__cinefilmCurve(JSON.stringify(step))` once per 5 s step (its handler
// `onCurve`); the driver binds that name on the page, collects the steps and writes them to `curve.jsonl`;
// `analyse.mjs` draws `chart.html` from that file. A player that never emits a step leaves no file and no error.
//
// The step's shape and reader live in frontend/src/player/curveStep.js (the engine that emits it is there too).
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BANK_STATES, MAX_STRETCHES, parseStep } from '../../frontend/src/player/curveStep.js';

export { BANK_STATES, MAX_STRETCHES, parseStep };

/** The page binding the player calls. */
export const CURVE_BINDING = '__cinefilmCurve';
export const CURVE_FILE = 'curve.jsonl';
export const CHART_FILE = 'chart.html';
// A run of hours at one step per 5 s is under 10,000 steps: more is a runaway page, and is not kept.
export const MAX_STEPS = 100000;

/**
 * The step with its `rigMs` (milliseconds on the stand-in's clock, the clock `requests.json`'s `ms` is on) set to
 * `rigMs`, or with none when it is not a number of 0 or more (the clock has not started). `parseStep` keeps only
 * the step's own fields, so the stamp is attached after it.
 */
const stamped = ({ rigMs: _own, ...step }, rigMs) => (Number.isFinite(rigMs) && rigMs >= 0 ? { ...step, rigMs } : step);

/**
 * Parses the payload of one binding call, or one line of `curve.jsonl` (text); null when it is not a step. A `rigMs`
 * in the text is kept when it is a number of 0 or more.
 */
export function parseCall(payload) {
  try {
    const value = JSON.parse(payload);
    const step = parseStep(value);
    return step === null ? null : stamped(step, value.rigMs);
  } catch {
    return null;
  }
}

/**
 * Binds the name on the page and appends each step it is called with to `steps`, stamped `rigMs` with `standIn.clockMs()` (the
 * stand-in's clock, null before it starts; no stand-in, no stamp) at the call; a `rigMs` the page sent is never believed. Call after
 * `Runtime.enable`. A call that is not a step is dropped.
 */
export async function collectCurve(page, steps, standIn = null) {
  page.on('Runtime.bindingCalled', (p) => {
    if (p?.name !== CURVE_BINDING || steps.length >= MAX_STEPS) return;
    const step = parseCall(p.payload);
    if (step) steps.push(stamped(step, standIn?.clockMs()));
  });
  await page.send('Runtime.addBinding', { name: CURVE_BINDING });
}

/**
 * Writes `curve.jsonl` into `dir` when there is any step and returns true. With none it removes a `curve.jsonl` an
 * earlier run of the same name left (a missing file is fine) and returns false, so a run never shows another's curve.
 */
export function writeCurve(dir, steps) {
  if (steps.length === 0) {
    rmSync(join(dir, CURVE_FILE), { force: true });
    return false;
  }
  writeFileSync(join(dir, CURVE_FILE), steps.map((s) => JSON.stringify(s)).join('\n') + '\n');
  return true;
}

/** The steps of a `curve.jsonl` text, in time order; a line that is not a step is skipped. */
export function readSteps(text) {
  const steps = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const step = parseCall(line);
    if (step) steps.push(step);
  }
  return steps.sort((a, b) => a.atMs - b.atMs);
}

/** The stretches of all steps as absolute [from, to] seconds, overlapping or touching ones merged. */
export function absoluteStretches(steps) {
  const all = steps.flatMap((s) => s.stretches.map((t) => [s.atMs / 1000 + t.startS, s.atMs / 1000 + t.endS]));
  all.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [from, to] of all) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

// ---- the chart ---------------------------------------------------------------------------------------------------

const W = 960;
const H = 540;
const LEFT = 56;
const RIGHT = 14;
const PANELS = {
  film: { top: 12, h: 250 },
  levels: { top: 296, h: 90 },
  bank: { top: 392, h: 20 },
  growth: { top: 446, h: 70 },
};
// hls.js's forward depth (short-buffer-plan.md), drawn under the others only when a step carries `hlsDepthS`.
const DEPTH_PANEL = { top: 530, h: 56 };
const DEPTH_H = 600;
const STATE_CLASS = { off: 'bk-off', armed: 'bk-armed', on: 'bk-on', turningOff: 'bk-turning' };
const r = (n) => Math.round(n * 10) / 10;

// A line through the points, broken where a value is null.
function linePath(points) {
  let d = '';
  let open = false;
  for (const [x, y] of points) {
    if (y === null) {
      open = false;
    } else {
      d += `${open ? 'L' : 'M'}${r(x)} ${r(y)}`;
      open = true;
    }
  }
  return d;
}

// A stepped line (each value holds until the next step), broken where a value is null.
function stepPath(points) {
  const stepped = [];
  points.forEach(([x, y], i) => {
    stepped.push([x, y]);
    if (i + 1 < points.length) stepped.push([points[i + 1][0], y]);
  });
  return linePath(stepped);
}

/** The text of `chart.html` for the steps (at least one). */
export function renderChart(steps) {
  const endS = Math.max(steps[steps.length - 1].atMs / 1000, 1);
  const x = (s) => LEFT + (Math.min(Math.max(s, 0), endS) / endS) * (W - LEFT - RIGHT);
  const bands = absoluteStretches(steps).filter(([from]) => from < endS);
  const hasDepth = steps.some((s) => Number.isFinite(s.hlsDepthS));
  const panels = hasDepth ? { ...PANELS, depth: DEPTH_PANEL } : PANELS;
  const height = hasDepth ? DEPTH_H : H;
  const top = (p) => panels[p].top;
  const bottom = (p) => panels[p].top + panels[p].h;
  const scale = (p, max) => (v) => (v === null ? null : bottom(p) - (v / max) * panels[p].h);
  const filmMax = Math.max(10, ...steps.map((s) => Math.max(s.filmAheadS, s.requiredS))) * 1.08;
  const levelMax = Math.max(1, ...steps.flatMap((s) => [s.rung, s.ceiling ?? 0]));
  // Growth is net, so the panel runs from the least to the greatest of it and 0 (never a span of nothing).
  const growthMin = Math.min(0, ...steps.map((s) => s.growth ?? 0));
  const growthMax = Math.max(0, ...steps.map((s) => s.growth ?? 0)) || (growthMin === 0 ? 1 : 0);
  const yFilm = scale('film', filmMax);
  const yLevel = scale('levels', levelMax);
  const yGrowth = (v) => (v === null ? null
    : bottom('growth') - ((v - growthMin) / (growthMax - growthMin)) * PANELS.growth.h);
  const at = (s) => x(s.atMs / 1000);
  const series = (fn) => steps.map((s) => [at(s), fn(s)]);

  const parts = [];
  for (const [from, to] of bands) {
    const w = r(Math.max(x(to) - x(from), 1));
    parts.push(`<rect class="band" x="${r(x(from))}" y="${top('film')}" width="${w}" height="${PANELS.film.h}"/>`);
    for (const p of ['levels', 'bank', 'growth', ...(hasDepth ? ['depth'] : [])]) {
      parts.push(`<rect class="band-echo" x="${r(x(from))}" y="${top(p)}" width="${w}" height="${panels[p].h}"/>`);
    }
  }
  for (const p of Object.keys(panels)) {
    parts.push(`<rect class="frame" x="${LEFT}" y="${top(p)}" width="${W - LEFT - RIGHT}" height="${panels[p].h}"/>`);
  }
  const every = Math.max(1, Math.ceil(Math.round(endS / 60) / 12));
  for (let m = 0; m * 60 <= endS; m += every) {
    parts.push(`<text class="tick" x="${r(x(m * 60))}" y="${height - 8}" text-anchor="middle">${m}</text>`);
  }
  parts.push(`<text class="tick" x="${W - RIGHT}" y="${height - 22}" text-anchor="end">time, minutes</text>`);
  for (const v of [0, 0.5, 1].map((f) => Math.round((f * filmMax) / 10) * 10)) {
    parts.push(`<text class="tick" x="${LEFT - 6}" y="${r(yFilm(v) + 4)}" text-anchor="end">${v}</text>`);
  }
  parts.push(`<text class="tick" x="4" y="${top('film') + 12}">seconds</text>`);
  for (let v = 0; v <= levelMax; v += 1) {
    parts.push(`<text class="tick" x="${LEFT - 6}" y="${r(yLevel(v) + 4)}" text-anchor="end">${v}</text>`);
  }
  parts.push(`<text class="tick" x="4" y="${top('levels') + 12}">level</text>`);
  parts.push(`<text class="tick" x="${LEFT - 6}" y="${bottom('bank') - 6}" text-anchor="end">bank</text>`);
  parts.push(`<line class="real" x1="${LEFT}" x2="${W - RIGHT}" y1="${r(yGrowth(0))}" y2="${r(yGrowth(0))}"/>`);
  parts.push(`<text class="tick" x="${LEFT - 6}" y="${r(yGrowth(0) + 4)}" text-anchor="end">0</text>`);
  parts.push(`<text class="tick" x="4" y="${top('growth') + 12}">growth</text>`);

  parts.push(`<path class="s-ahead" d="${linePath(series((s) => yFilm(s.filmAheadS)))}"/>`);
  parts.push(`<path class="s-required" d="${linePath(series((s) => yFilm(s.requiredS)))}"/>`);
  parts.push(`<path class="s-ceiling" d="${stepPath(series((s) => yLevel(s.ceiling)))}"/>`);
  parts.push(`<path class="s-rung" d="${stepPath(series((s) => yLevel(s.rung)))}"/>`);
  parts.push(`<path class="s-growth" d="${linePath(series((s) => yGrowth(s.growth)))}"/>`);
  if (hasDepth) {
    const depthMax = Math.max(...steps.map((s) => s.hlsDepthS ?? 0), 1);
    const yDepth = scale('depth', depthMax);
    const depthOrNull = (s) => (Number.isFinite(s.hlsDepthS) ? yDepth(s.hlsDepthS) : null);
    parts.push(`<path class="s-depth" d="${stepPath(series(depthOrNull))}"/>`);
    parts.push(`<text class="tick" x="${LEFT - 6}" y="${r(yDepth(depthMax) + 4)}" text-anchor="end">${depthMax}</text>`);
    parts.push(`<text class="tick" x="${LEFT - 6}" y="${bottom('depth')}" text-anchor="end">0</text>`);
    parts.push(`<text class="tick" x="4" y="${top('depth') + 12}">depth s</text>`);
  }
  steps.forEach((s, i) => {
    const next = steps[i + 1] ? at(steps[i + 1]) : x(endS);
    parts.push(`<rect class="bank ${STATE_CLASS[s.bankState]}" x="${r(at(s))}" y="${top('bank')}" `
      + `width="${r(Math.max(next - at(s), 1))}" height="${PANELS.bank.h}"/>`);
    if (i === 0 || steps[i - 1].bankState !== s.bankState) {
      parts.push(`<text class="bank-label" x="${r(at(s) + 3)}" y="${bottom('bank') - 6}">${s.bankState}</text>`);
    }
  });
  parts.push(`<line id="cursor" class="cursor" x1="0" x2="0" y1="${top('film')}" y2="${bottom(hasDepth ? 'depth' : 'growth')}" visibility="hidden"/>`);

  const data = JSON.stringify(steps.map((s) => ({
    t: s.atMs / 1000, a: s.filmAheadS, r: s.requiredS, c: s.ceiling, u: s.rung, b: s.bankState, g: s.growth,
    ...(hasDepth && { d: Number.isFinite(s.hlsDepthS) ? s.hlsDepthS : null }),
  }))).replace(/</g, '\\u003c');
  return PAGE.replaceAll('{{W}}', String(W)).replaceAll('{{H}}', String(height))
    .replace('{{GEOM}}', () => JSON.stringify({ left: LEFT, right: W - RIGHT, endS }))
    .replace('{{DATA}}', () => data)
    .replace('{{SVG}}', () => parts.join('\n'));
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Buffer curve</title>
<style>
:root { color-scheme: light dark; --bg:#fff; --fg:#1d1d1f; --mute:#6b6b70; --grid:#d8d8dc; --band:#e6a23c33;
  --ahead:#1b6ec2; --req:#b5470a; --ceil:#7a3fb0; --rung:#1d7a4a; --grow:#444; }
@media (prefers-color-scheme: dark) { :root { --bg:#16161a; --fg:#ececf0; --mute:#9a9aa2; --grid:#3a3a42;
  --band:#e6a23c33; --ahead:#6cb2ff; --req:#ff9a5c; --ceil:#c79bff; --rung:#5fd39a; --grow:#bbb; } }
body { margin:16px; background:var(--bg); color:var(--fg); font:14px system-ui, sans-serif; }
svg { width:100%; max-width:960px; height:auto; display:block; }
.frame { fill:none; stroke:var(--grid); } .band { fill:var(--band); } .band-echo { fill:var(--band); }
.tick, .bank-label { fill:var(--mute); font-size:11px; } .bank-label { fill:var(--fg); }
path { fill:none; stroke-width:2; } .real { stroke:var(--grid); stroke-dasharray:2 3; }
.s-ahead { stroke:var(--ahead); } .s-required { stroke:var(--req); stroke-dasharray:7 4; }
.s-ceiling { stroke:var(--ceil); } .s-rung { stroke:var(--rung); stroke-dasharray:2 3; } .s-growth { stroke:var(--grow); stroke-width:1.5; } .s-depth { stroke:var(--ahead); stroke-width:1.5; }
.bank { opacity:.8; } .bk-off { fill:var(--grid); } .bk-armed { fill:#e6a23c88; } .bk-on { fill:var(--ahead); opacity:.45; }
.bk-turning { fill:var(--req); opacity:.45; } .cursor { stroke:var(--fg); stroke-width:1; }
.legend { display:flex; flex-wrap:wrap; gap:4px 18px; margin:8px 0; padding:0; list-style:none; }
.legend svg { width:34px; height:10px; display:inline-block; vertical-align:middle; margin-right:5px; }
.legend path, .legend rect { stroke-width:2; }
#readout { min-height:2.6em; color:var(--fg); font-variant-numeric:tabular-nums; }
</style></head><body>
<h1 style="font-size:18px">Buffer curve</h1>
<ul class="legend">
<li><svg viewBox="0 0 34 10"><path d="M0 5H34" stroke="var(--ahead)"/></svg>film ahead (solid)</li>
<li><svg viewBox="0 0 34 10"><path d="M0 5H34" stroke="var(--req)" stroke-dasharray="7 4"/></svg>R, the film required (dashed)</li>
<li><svg viewBox="0 0 34 10"><path d="M0 5H34" stroke="var(--ceil)"/></svg>ceiling, level (solid, lower panel)</li>
<li><svg viewBox="0 0 34 10"><path d="M0 5H34" stroke="var(--rung)" stroke-dasharray="2 3"/></svg>rung on screen (dotted)</li>
<li><svg viewBox="0 0 34 10"><rect width="34" height="10" fill="var(--band)"/></svg>a stretch ahead (shaded band)</li>
<li>bank strip: off, armed, on, turningOff, labelled where it changes</li>
<li>growth: net film seconds gained per second (dotted line is 0: just keeping up)</li>
</ul>
<svg id="chart" viewBox="0 0 {{W}} {{H}}" role="img" aria-label="Buffer curve: film ahead, film required, ceiling, rung, bank state and link growth against time">
{{SVG}}
</svg>
<div id="readout" aria-live="polite">Move over the chart to read a step.</div>
<script>
(function () {
  var steps = {{DATA}}, g = {{GEOM}};
  var svg = document.getElementById('chart'), cur = document.getElementById('cursor'), out = document.getElementById('readout');
  function show(e) {
    var box = svg.getBoundingClientRect(), vx = (e.clientX - box.left) / box.width * {{W}};
    var s = (vx - g.left) / (g.right - g.left) * g.endS, best = steps[0];
    steps.forEach(function (p) { if (Math.abs(p.t - s) < Math.abs(best.t - s)) best = p; });
    var px = g.left + best.t / g.endS * (g.right - g.left);
    cur.setAttribute('x1', px); cur.setAttribute('x2', px); cur.setAttribute('visibility', 'visible');
    var n = function (v) { return v === null ? 'none' : String(Math.round(v * 100) / 100); };
    out.textContent = 'minute ' + n(best.t / 60) + ': film ahead ' + n(best.a) + ' s, R ' + n(best.r) + ' s, ceiling ' +
      n(best.c) + ', rung ' + n(best.u) + ', bank ' + best.b + ', growth ' + n(best.g) +
      ('d' in best ? ', hls.js depth ' + n(best.d) + ' s' : '');
  }
  svg.addEventListener('mousemove', show);
  svg.addEventListener('mouseleave', function () { cur.setAttribute('visibility', 'hidden'); });
})();
</script></body></html>
`;

/**
 * Writes `chart.html` into `dir` from the `curve.jsonl` there, if there is one holding a step. `readText` reads a
 * path (it throws when there is no file). Returns the chart's path, or null when none was written.
 */
export function writeChart(dir, readText) {
  const path = join(dir, CHART_FILE);
  let steps = [];
  try {
    steps = readSteps(readText(join(dir, CURVE_FILE)));
  } catch {
    // No curve file: no steps.
  }
  if (steps.length === 0) {
    rmSync(path, { force: true }); // a chart of an earlier run of the same name is not this run's
    return null;
  }
  writeFileSync(path, renderChart(steps));
  return path;
}
