// scripts/replay/curve.mjs: the step's checks, the driver's binding and its file, and the chart, all from invented
// steps (no place, position or train).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import * as stepFile from '../../../frontend/src/player/curveStep.js';
import {
  absoluteStretches, collectCurve, CURVE_BINDING, BANK_STATES, MAX_STEPS, MAX_STRETCHES, parseCall, parseStep, readSteps, renderChart, writeChart, writeCurve,
} from '../../replay/curve.mjs';
import { startStandIn } from '../../replay/standin.mjs';
import { FILM_PATH, makeTemplate } from './support.mjs';

const dist = mkdtempSync(join(tmpdir(), 'curve-dist-'));
writeFileSync(join(dist, 'index.html'), '<!doctype html><title>the app</title>');
after(() => rmSync(dist, { recursive: true, force: true }));

const step = (atMs, more = {}) => ({
  atMs, filmAheadS: 40, requiredS: 30, ceiling: 4, rung: 4, bankState: 'off', growth: 1.5, stretches: [], ...more,
});

const tmp = mkdtempSync(join(tmpdir(), 'curve-test-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('parseStep and parseCall', () => {
  test('the step reader and its limits are the very ones in the frontend (curveStep.js)', () => {
    assert.equal(parseStep, stepFile.parseStep);
    assert.equal(BANK_STATES, stepFile.BANK_STATES);
    assert.equal(MAX_STRETCHES, stepFile.MAX_STRETCHES);
  });

  test('a call is the step as JSON text; text that is not JSON is no step', () => {
    assert.deepEqual(parseCall(JSON.stringify(step(2))), step(2));
    assert.equal(parseCall('{nope'), null);
  });
});

describe('collectCurve and writeCurve', () => {
  function fakePage() {
    const listeners = new Map();
    const sent = [];
    return {
      sent,
      send: async (method, params) => { sent.push([method, params]); },
      on: (method, fn) => listeners.set(method, fn),
      call: (params) => listeners.get('Runtime.bindingCalled')(params),
    };
  }

  test('binds the name and keeps the steps called, in order; other bindings and bad payloads are dropped', async () => {
    const page = fakePage();
    const steps = [];
    await collectCurve(page, steps);
    assert.deepEqual(page.sent, [['Runtime.addBinding', { name: CURVE_BINDING }]]);
    page.call({ name: CURVE_BINDING, payload: JSON.stringify(step(0)) });
    page.call({ name: 'other', payload: JSON.stringify(step(1)) });
    page.call({ name: CURVE_BINDING, payload: 'garbage' });
    page.call({ name: CURVE_BINDING, payload: JSON.stringify(step(5000)) });
    assert.deepEqual(steps.map((s) => s.atMs), [0, 5000]);
  });

  test('at most MAX_STEPS steps are kept: 99,999 and 100,000 are all kept, 100,001 keeps 100,000', async () => {
    const payload = JSON.stringify(step(0));
    for (const [calls, kept] of [[MAX_STEPS - 1, MAX_STEPS - 1], [MAX_STEPS, MAX_STEPS], [MAX_STEPS + 1, MAX_STEPS]]) {
      const page = fakePage();
      const steps = [];
      await collectCurve(page, steps);
      for (let i = 0; i < calls; i += 1) page.call({ name: CURVE_BINDING, payload });
      assert.equal(steps.length, kept, String(calls));
    }
  });

  test('saved again with no steps, a folder that held an earlier run\'s curve.jsonl and chart.html ends with neither', () => {
    const dir = mkdtempSync(join(tmp, 's-'));
    writeCurve(dir, [step(0), step(5000)]);
    const read = (path) => readFileSync(path, 'utf8');
    assert.ok(writeChart(dir, read));
    assert.equal(writeCurve(dir, []), false);
    assert.equal(existsSync(join(dir, 'curve.jsonl')), false);
    assert.equal(writeChart(dir, read), null);
    assert.equal(existsSync(join(dir, 'chart.html')), false);
    assert.equal(writeCurve(dir, []), false); // nothing there: no error
  });

  test('curve.jsonl is one step a line; with no steps there is no file', () => {
    const dir = mkdtempSync(join(tmp, 'w-'));
    assert.equal(writeCurve(dir, []), false);
    assert.equal(existsSync(join(dir, 'curve.jsonl')), false);
    assert.equal(writeCurve(dir, [step(0), step(5000)]), true);
    const lines = readFileSync(join(dir, 'curve.jsonl'), 'utf8').trim().split('\n');
    assert.deepEqual(lines.map((l) => JSON.parse(l).atMs), [0, 5000]);
  });
});

describe('rigMs, the stand-in clock stamp', () => {
  const fakePage = () => {
    const listeners = new Map();
    return {
      send: async () => {},
      on: (method, fn) => listeners.set(method, fn),
      call: (payload) => listeners.get('Runtime.bindingCalled')({ name: CURVE_BINDING, payload: JSON.stringify(payload) }),
    };
  };

  test('each step is stamped with the stand-in clock at its own binding call', async () => {
    const page = fakePage();
    const steps = [];
    let clock = 1200;
    await collectCurve(page, steps, { clockMs: () => clock });
    page.call(step(0));
    clock = 6234;
    page.call(step(5000));
    clock = 0;
    page.call(step(10000));
    assert.deepEqual(steps.map((s) => s.rigMs), [1200, 6234, 0]);
    assert.deepEqual(steps[0], { ...step(0), rigMs: 1200 });
  });

  test('a real stand-in\'s clock: null before it starts (no stamp), then each stamp lies between the readings around its call', async () => {
    const standIn = await startStandIn({
      port: 0, distDir: dist, filmPath: FILM_PATH, template: makeTemplate(), trace: [4000], rttMs: 0,
    });
    try {
      const page = fakePage();
      const steps = [];
      await collectCurve(page, steps, standIn);
      page.call(step(0));
      assert.deepEqual(steps, [step(0)]);
      standIn.startClock();
      const marks = [];
      for (let i = 0; i < 3; i += 1) {
        const before = standIn.clockMs();
        page.call(step(5000 * (i + 1)));
        marks.push([before, standIn.clockMs()]);
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      const stamps = steps.slice(1).map((s) => s.rigMs);
      stamps.forEach((stamp, i) => assert.ok(stamp >= marks[i][0] && stamp <= marks[i][1], `${i}: ${marks[i]} ${stamp}`));
      assert.ok(stamps[1] > stamps[0] && stamps[2] > stamps[1]);
      assert.ok(stamps[1] - stamps[0] >= 10, 'the clock runs on between calls');
    } finally {
      await standIn.stop();
    }
  });

  test('the parse drops it, so it is attached after: a step with it parses without it', () => {
    assert.equal(Object.hasOwn(parseStep({ ...step(0), rigMs: 5 }), 'rigMs'), false);
    assert.equal(parseCall(JSON.stringify({ ...step(0), rigMs: 5 })).rigMs, 5);
  });

  test('a clock that has not started (null) or reads under 0 or not a number leaves the step with no stamp', async () => {
    for (const reading of [null, -1, Number.NaN, Infinity, undefined]) {
      const page = fakePage();
      const steps = [];
      await collectCurve(page, steps, { clockMs: () => reading });
      page.call(step(0));
      assert.deepEqual(steps, [step(0)], String(reading));
    }
    const page = fakePage();
    const steps = [];
    await collectCurve(page, steps);
    page.call(step(0));
    assert.deepEqual(steps, [step(0)]);
  });

  test('a rigMs the page sent is never believed: the clock\'s reading replaces it, or it is dropped', async () => {
    const page = fakePage();
    const steps = [];
    let clock = 777;
    await collectCurve(page, steps, { clockMs: () => clock });
    page.call({ ...step(0), rigMs: 99 });
    clock = null;
    page.call({ ...step(5000), rigMs: 99 });
    assert.deepEqual(steps.map((s) => s.rigMs), [777, undefined]);
    assert.equal(Object.hasOwn(steps[1], 'rigMs'), false);
  });

  test('a stamp survives the write and the read back, and a line with a bad stamp keeps the step without one', () => {
    const dir = mkdtempSync(join(tmp, 'r-'));
    writeCurve(dir, [{ ...step(0), rigMs: 1200 }, { ...step(5000), rigMs: 6234 }, step(10000)]);
    const read = readSteps(readFileSync(join(dir, 'curve.jsonl'), 'utf8'));
    assert.deepEqual(read, [{ ...step(0), rigMs: 1200 }, { ...step(5000), rigMs: 6234 }, step(10000)]);
    const text = [{ ...step(0), rigMs: -1 }, { ...step(5000), rigMs: '7' }, { ...step(10000), rigMs: null }]
      .map((s) => JSON.stringify(s)).join('\n');
    assert.deepEqual(readSteps(text), [step(0), step(5000), step(10000)]);
  });
});

describe('readSteps and absoluteStretches', () => {
  test('steps come back in time order, and a line that is not a step is skipped', () => {
    const text = `${JSON.stringify(step(5000))}\n\nnot json\n${JSON.stringify(step(0))}\n`;
    assert.deepEqual(readSteps(text).map((s) => s.atMs), [0, 5000]);
  });

  test('a stretch is at atMs/1000 + its seconds; overlapping and touching ones merge, apart ones do not', () => {
    const steps = [
      step(10000, { stretches: [{ startS: 20, endS: 40 }] }),
      step(15000, { stretches: [{ startS: 15, endS: 30 }, { startS: 100, endS: 110 }] }),
    ];
    assert.deepEqual(absoluteStretches(steps), [[30, 50], [115, 125]]);
  });
});

describe('renderChart and writeChart', () => {
  // Invented: 5 s steps over two minutes, two stretches ahead, the bank going through its states.
  const run = [];
  // The stretches are at 30 to 50 s and 80 to 100 s of the run, seen from each step as seconds from now.
  const ahead = (i) => [[30, 50], [80, 100]].filter(([, to]) => to > i * 5).map(([from, to]) => (
    { startS: Math.max(from - i * 5, 0), endS: to - i * 5 }));
  for (let i = 0; i <= 24; i += 1) {
    run.push(step(i * 5000, {
      filmAheadS: 20 + i, requiredS: 30, ceiling: i < 12 ? 5 : 3, rung: i < 12 ? 5 : 4,
      bankState: i < 6 ? 'off' : i < 12 ? 'armed' : i < 18 ? 'on' : 'turningOff',
      stretches: ahead(i),
    }));
  }
  const count = (html, text) => html.split(text).length - 1;

  test('one path for each series, one band for each merged stretch, a bank block for each step', () => {
    const html = renderChart(run);
    for (const name of ['s-ahead', 's-required', 's-ceiling', 's-rung', 's-growth']) {
      assert.equal(count(html, `<path class="${name}"`), 1, name);
    }
    // Each step sees the same two stretches from where it is, so they merge into two bands in all.
    assert.equal(count(html, '<rect class="band"'), 2);
    assert.equal(count(html, '<rect class="bank '), run.length);
    for (const state of ['off', 'armed', 'on', 'turningOff']) assert.ok(html.includes(`>${state}</text>`), state);
  });

  test('it reaches for nothing outside the file, and has both colour schemes, a dashed R and a hover readout', () => {
    const html = renderChart(run);
    assert.doesNotMatch(html, /https?:\/\/|<link|src=/);
    assert.match(html, /prefers-color-scheme: dark/);
    assert.match(html, /\.s-required \{[^}]*stroke-dasharray/);
    assert.match(html, /addEventListener\('mousemove'/);
    for (const word of ['film ahead', 'R, the film required', 'ceiling', 'rung on screen', 'stretch', 'bank', 'growth']) {
      assert.ok(html.includes(word), word);
    }
  });

  test('a step with null growth and null ceiling is drawn: the line breaks there, the chart has no NaN', () => {
    const steps = [step(0), step(5000, { ceiling: null, growth: null }), step(10000)];
    const html = renderChart(steps);
    assert.doesNotMatch(html, /NaN|undefined/);
    const growth = /<path class="s-growth" d="([^"]*)"/.exec(html)[1];
    assert.equal(count(growth, 'M'), 2);
    assert.equal(count(/<path class="s-ceiling" d="([^"]*)"/.exec(html)[1], 'M'), 2);
  });

  test('the hover cursor starts hidden by its visibility, and the script shows and hides it by visibility', () => {
    const html = renderChart(run);
    assert.match(html, /<line id="cursor"[^>]*visibility="hidden"/);
    assert.doesNotMatch(html, /<line id="cursor"[^>]*\shidden\b/);
    assert.ok(html.includes("cur.setAttribute('visibility', 'visible')"));
    assert.ok(html.includes("cur.setAttribute('visibility', 'hidden')"));
    assert.doesNotMatch(html, /(set|remove)Attribute\('hidden'/);
  });

  test('with no step carrying hlsDepthS the chart is the same size, with no depth panel, path or readout', () => {
    const html = renderChart(run);
    assert.ok(html.includes('viewBox="0 0 960 540"'));
    assert.equal(count(html, '<path class="s-depth"'), 0);
    assert.equal(count(html, '<rect class="frame"'), 4);
    assert.equal(count(html, 'depth s</text>'), 0);
    assert.match(html, /<line id="cursor"[^>]*y2="516"/);
    assert.equal(html.includes('"d":'), false);
  });

  test('with hlsDepthS on a step the chart gains a taller frame, a depth panel, an exact stepped path and a depth readout', () => {
    const steps = [step(0, { hlsDepthS: 480 }), step(5000, { hlsDepthS: 120 }), step(10000, { hlsDepthS: 120 })];
    const html = renderChart(steps);
    assert.ok(html.includes('viewBox="0 0 960 600"'));
    assert.equal(count(html, '<rect class="frame"'), 5);
    assert.ok(html.includes('<rect class="frame" x="56" y="530" width="890" height="56"/>'));
    // 480 s is the top of the panel (y 530), 120 s a quarter of its 56 px above its foot (y 586): 586 - 14 = 572.
    assert.equal(attr(html, 's-depth', 'd'), 'M56 530L501 530L501 572L946 572L946 572');
    assert.ok(html.includes('<text class="tick" x="4" y="542">depth s</text>'));
    assert.ok(html.includes('<text class="tick" x="50" y="534" text-anchor="end">480</text>'));
    assert.match(html, /<line id="cursor"[^>]*y2="586"/);
    assert.ok(html.includes('"d":480') && html.includes('"d":120'));
    assert.match(html, /hls\.js depth/);
    assert.doesNotMatch(html, /NaN|undefined/);
  });

  test('a step with no depth among steps that have one breaks the depth line there and reads as none', () => {
    const html = renderChart([step(0, { hlsDepthS: 480 }), step(5000), step(10000, { hlsDepthS: 120 })]);
    assert.equal(count(attr(html, 's-depth', 'd'), 'M'), 2);
    assert.ok(html.includes('"d":null'));
    assert.doesNotMatch(html, /NaN|undefined/);
  });

  // Plot: x from 56 to 946 for 0 to 10 s; film panel y from 262 (0) up by 250 for the top of 108 s (100 x 1.08).
  const pair = (more0 = {}, more1 = {}) => [
    step(0, { filmAheadS: 0, requiredS: 0, ...more0 }), step(10000, { filmAheadS: 100, requiredS: 0, ...more1 }),
  ];
  const attr = (html, cls, name) => new RegExp(`class="${cls}"[^>]*? ${name}="([^"]*)"`).exec(html)?.[1];

  test('the film-ahead line runs from the bottom left to the top right: exact path', () => {
    assert.equal(attr(renderChart(pair()), 's-ahead', 'd'), 'M56 262L946 30.5');
  });

  test('a stepped series holds its value to the next step, then moves: horizontal, then vertical', () => {
    const html = renderChart(pair({ ceiling: 1 }, { ceiling: 3 }));
    // Levels panel: y 386 at level 0, 90 high for levels 0 to 4 (the rung of 4 sets the top): 22.5 a level.
    assert.equal(attr(html, 's-ceiling', 'd'), 'M56 363.5L946 363.5L946 318.5');
  });

  test('a band sits at its absolute time: x and width in the plot', () => {
    const html = renderChart(pair({ stretches: [{ startS: 2, endS: 6 }] }));
    assert.equal(attr(html, 'band', 'x'), '234');
    assert.equal(attr(html, 'band', 'width'), '356');
  });

  test('a stretch that starts after the last step draws no band, and one that starts at it draws none', () => {
    assert.equal(count(renderChart(pair({}, { stretches: [{ startS: 5, endS: 9 }] })), '<rect class="band"'), 0);
    assert.equal(count(renderChart(pair({}, { stretches: [{ startS: 0, endS: 9 }] })), '<rect class="band"'), 0);
    assert.equal(count(renderChart(pair({ stretches: [{ startS: 9, endS: 12 }] })), '<rect class="band"'), 1);
  });

  test('growth is net: -0.9 and 0.5 fill the growth panel exactly, and the dotted line is at 0', () => {
    const html = renderChart(pair({ growth: -0.9 }, { growth: 0.5 }));
    // Growth panel: y 446 to 516, from -0.9 (bottom) to 0.5 (top): 0 is at 516 - 45.
    assert.equal(attr(html, 's-growth', 'd'), 'M56 516L946 446');
    assert.equal(attr(html, 'real', 'y1'), '471');
    assert.equal(attr(html, 'real', 'y2'), '471');
    for (const y of /class="s-growth" d="([^"]*)"/.exec(html)[1].match(/[\d.]+ ([\d.]+)/g).map((p) => Number(p.split(' ')[1]))) {
      assert.ok(y >= 446 && y <= 516, String(y));
    }
  });

  test('growth that is never above 0, or never below it, or always 0, still has a panel with the zero line in it', () => {
    assert.equal(attr(renderChart(pair({ growth: -1 }, { growth: -0.5 })), 'real', 'y1'), '446');
    assert.equal(attr(renderChart(pair({ growth: 1 }, { growth: 2 })), 'real', 'y1'), '516');
    const flat = renderChart(pair({ growth: 0 }, { growth: null }));
    assert.equal(attr(flat, 'real', 'y1'), '516');
    assert.doesNotMatch(flat, /NaN|Infinity/);
  });

  test('a single step is drawn', () => {
    const html = renderChart([step(0)]);
    assert.doesNotMatch(html, /NaN/);
    assert.equal(count(html, '<rect class="bank '), 1);
  });

  test('writeChart writes chart.html from curve.jsonl, and nothing when the file is missing or holds no step', () => {
    const dir = mkdtempSync(join(tmp, 'c-'));
    const read = (path) => readFileSync(path, 'utf8');
    assert.equal(writeChart(dir, read), null);
    assert.equal(existsSync(join(dir, 'chart.html')), false);
    writeFileSync(join(dir, 'curve.jsonl'), 'junk\n');
    assert.equal(writeChart(dir, read), null);
    writeCurve(dir, run);
    assert.equal(writeChart(dir, read), join(dir, 'chart.html'));
    assert.equal(count(readFileSync(join(dir, 'chart.html'), 'utf8'), '<rect class="band"'), 2);
  });
});
