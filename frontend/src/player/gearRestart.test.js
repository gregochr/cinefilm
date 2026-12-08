import { describe, expect, it } from 'vitest';
import { depthPlan, evaluateRung, fragmentWallS, simulate } from './gear.js';

// The re-bank's options on `simulate` and `evaluateRung` (gear-rebank-plan.md, decision 2): `keepFromHS` and the
// restart schedule. 4 s fragments. The fluid rung F: 1,000 kbit/s on a 2,000 kbit/s link, W 0, so a fragment takes
// w = 2 s, γ = 2, and p (in hand) rises 1 s a second while it fetches.
const rungOf = (id, rateKbps, depthS = 480) => ({ id, deltaS: 4, rateKbps, depthS, bankS: null });
const F = rungOf('480p', 1000);
const FLAT = (kbps, waitS = 0) => [{ fromS: 0, toS: 1e9, waitS, kbps }];
const dead = (fromS, toS, kbps = 2000) => [
  ...(fromS > 0 ? [{ fromS: 0, toS: fromS, waitS: 0, kbps }] : []),
  { fromS, toS, waitS: 0, kbps: 0 },
  { fromS: toS, toS: 1e9, waitS: 0, kbps },
];
const sim = (o) =>
  simulate({
    rung: F,
    depth: depthPlan(F),
    supply: FLAT(2000),
    hS: 300,
    filmLeftS: 100000,
    horizonS: 400,
    ...o,
  });
const landed = (o) => sim(o).landings.map((l) => l.tS);
const near = (actual, expected) => expect(actual).toBeCloseTo(expected, 6);

describe('simulate: the restart schedule is off by default', () => {
  it('restartS alone, or any option left out, changes nothing', () => {
    const plain = sim({});
    expect(sim({ restartS: 20 })).toEqual(plain);
    expect(sim({ restartS: 20, expiryS: Infinity, lastRequestAgeS: 1e6 })).toEqual(plain);
    expect(plain.landings[0].tS).toBe(2);
  });
});

describe('simulate: chargeS and startWallS', () => {
  it('chargeS is paid as wall time before anything is fetched', () => {
    expect(landed({ chargeS: 20 }).slice(0, 2)).toEqual([22, 24]);
    // The first point is 300 - 22: the film in hand fell through the charge and the fragment.
    expect(sim({ chargeS: 20 }).points[0]).toEqual({ tS: 22, pS: 278 });
  });

  it('chargeS is paid from the first live supply instant, not through a dead start', () => {
    expect(landed({ chargeS: 20, supply: dead(0, 50) })[0]).toBe(72);
  });

  it('chargeS goes on through a later dead span', () => {
    // Live at 0, so the charge is 0..20 although the link dies at 5; the fragment then waits for the span's end.
    expect(landed({ chargeS: 20, supply: dead(5, 100) })[0]).toBe(102);
  });

  it('startWallS is one fragment of work after the charge', () => {
    expect(landed({ chargeS: 20, startWallS: 2 }).slice(0, 2)).toEqual([24, 26]);
    expect(landed({ startWallS: 2 }).slice(0, 1)).toEqual([4]);
  });

  it('startWallS goes through the landing: a span stretches it, it is not a wall-time charge', () => {
    // A span from 0.1 to 50: 0.1 s of the start's work is done, the rest (1.9 s) after 50, so it ends at 51.9 and the
    // first fragment lands at 53.9. A wall-time charge would have put it at 50 + 2 = 52 and the landing at 52 + 2.
    const supply = dead(0.1, 50);
    near(landed({ startWallS: 2, supply })[0], 53.9);
    near(landed({ supply })[0], 51.9);
  });

  it('a start that begins in a span waits for its end and then pays the full w', () => {
    expect(landed({ startWallS: 2, supply: dead(0, 200) })[0]).toBe(204);
    expect(landed({ chargeS: 20, startWallS: 2, supply: dead(0, 200) })[0]).toBe(224);
  });

  it('nothing is paid when there is no film to fetch', () => {
    const done = sim({ filmLeftS: 300, chargeS: 20, startWallS: 2 });
    expect(done).toMatchObject({ points: [], doneAtS: 0 });
  });

  it('a link that is never live pays nothing and lands nothing', () => {
    const never = sim({ chargeS: 20, startWallS: 2, supply: FLAT(0) });
    expect(never.landings).toEqual([]);
    expect(never.points).toEqual([{ tS: 400, pS: -100, final: true }]);
  });
});

describe('simulate: the further restarts', () => {
  const further = { restartS: 20, firstRestartFilmS: 180, restartEveryFilmS: 180 };

  it('the first falls due on the landing that brings the film to firstRestartFilmS', () => {
    // 4 s fragments: the 45th landing (t = 90) fetches the 180th second; the next fragment waits 20 s, then 2 s.
    const times = landed(further);
    expect(times[44]).toBe(90);
    expect(times[45]).toBe(112);
    expect(times[46]).toBe(114);
    // 180.1 is not reached by 45 landings: the 46th is the one (t = 92), the next one starts after the pause.
    const later = landed({ ...further, firstRestartFilmS: 180.1 });
    expect(later[44]).toBe(90);
    expect(later[45]).toBe(92);
    expect(later[46]).toBe(114);
  });

  it('then every restartEveryFilmS of film', () => {
    const times = landed({ ...further, hS: 100, horizonS: 800, filmLeftS: 100000 });
    // Restarts after the 45th and the 90th landing (360 s of film): 22 s each time.
    expect(times[45] - times[44]).toBe(22);
    expect(times[46] - times[45]).toBe(2);
    expect(times[90] - times[89]).toBe(22);
  });

  it('is paid from the first live supply instant at or after it falls due', () => {
    // The 45th landing is at 90, exactly where a span begins: the restart is paid from the span's end (140).
    expect(landed({ ...further, supply: dead(90, 140) })[45]).toBe(162);
    // A span that begins just after it: the restart runs on into it (90 + 20 = 110 is inside 91..140).
    expect(landed({ ...further, supply: dead(91, 140) })[45]).toBe(142);
  });

  it('a restart due on the landing where p reaches D is not charged', () => {
    // h 160, D 200: p is 160 + 4n - 2n after n landings, so 200 on the 20th (80 s of film); the restart due there
    // is not paid, the 19th (76 s of film) is paid.
    const near200 = { depth: depthPlan(rungOf('480p', 1000, 200)), hS: 160, restartS: 20 };
    expect(landed({ ...near200, firstRestartFilmS: 80 })[20]).toBe(42);
    expect(landed({ ...near200, firstRestartFilmS: 76 })[19]).toBe(60);
  });

  it('none after p first reaches D, even if a span takes it under D and it climbs again', () => {
    const shallow = depthPlan(rungOf('480p', 1000, 200));
    const base = { depth: shallow, hS: 190, supply: dead(60, 200), restartS: 20, horizonS: 600 };
    const withRestart = sim({ ...base, firstRestartFilmS: 100 });
    // p reached D (200) on the 5th landing; the span drops it to about 90; later film passes 100 s: no restart.
    expect(withRestart).toEqual(sim({ ...base, restartS: 0, firstRestartFilmS: 100 }));
    // The same link with a deep buffer never reaches D, so the restart is paid.
    const deep = { ...base, depth: depthPlan(F), hS: 190 };
    expect(sim({ ...deep, firstRestartFilmS: 100 })).not.toEqual(
      sim({ ...deep, restartS: 0, firstRestartFilmS: 100 }),
    );
  });
});

describe('simulate: the session expiry', () => {
  const expiry = { restartS: 20, expiryS: 540, horizonS: 1000 };

  it('a fetch begun in a span that ends at 540 s of idle pays a restart from the span end', () => {
    // 340 s since the last request and a 200 s span starting now: the fetch (begun in it) lands at 200 + 20 + 2.
    expect(landed({ ...expiry, lastRequestAgeS: 340, supply: dead(0, 200) })[0]).toBe(222);
    expect(landed({ ...expiry, lastRequestAgeS: 339.9, supply: dead(0, 200) })[0]).toBe(202);
  });

  it('a fetch begun live just before a span and landing after it pays at 540 s after its send, not at 539.9', () => {
    // It begins at 0 (its send); 1 s of its 2 s is done by the span at 1; the rest follows the span's end.
    expect(landed({ ...expiry, supply: dead(1, 540) })[0]).toBe(561);
    expect(landed({ ...expiry, supply: dead(1, 539.9) })[0]).toBeCloseTo(540.9, 9);
  });

  it('idle counts from the last fetch begun on live supply: an old request time no longer matters', () => {
    // Age 1,000 s, but a fetch begins live at 0: the idle at the span's end (300) is 300 s.
    const times = landed({ ...expiry, lastRequestAgeS: 1000, supply: dead(10, 300) });
    expect(times.slice(0, 5)).toEqual([2, 4, 6, 8, 10]);
    expect(times[5]).toBe(302);
  });

  it('is still charged after p has reached D, which stops the further restarts', () => {
    // h 200 at D 200: p reaches D on the first landing. A 600 s span from 100 ends 540+ s after the last send.
    const full = { depth: depthPlan(rungOf('480p', 1000, 200)), hS: 200, horizonS: 900 };
    const supply = dead(100, 700);
    const free = sim({ ...full, supply, firstRestartFilmS: 8, restartS: 20, expiryS: Infinity });
    const charged = sim({ ...full, supply, firstRestartFilmS: 8, ...expiry });
    const [before, after] = [free, charged].map((s) => s.landings.filter((l) => l.tS < 100));
    expect(after).toEqual(before);
    const [freeNext, chargedNext] = [free, charged].map((s) => s.landings.find((l) => l.tS > 100));
    expect(chargedNext.tS - freeNext.tS).toBe(20);
  });

  it('a span right after a restart pause counts from the time the restart fell due', () => {
    // The 45th landing is at 90, the restart is paid 90..110 and the span begins at 110: it ends 540 s after 90 at 630
    // (a span of 520 s) and charges the fetch begun at 110; at 629.9 (519.9 s) it does not.
    const further = { firstRestartFilmS: 180, ...expiry };
    expect(landed({ ...further, supply: dead(110, 630) })[45]).toBe(652);
    expect(landed({ ...further, supply: dead(110, 629.9) })[45]).toBeCloseTo(631.9, 9);
  });

  it('fetches begun live between two spans reset the send for the second', () => {
    // Spans 0..200 (age 340, charged) and 300..740: the fetches begun live from 222 on are the last sends, the
    // second span ends only 442 s after the last of them (298), so it is not charged.
    const supply = [
      { fromS: 0, toS: 200, waitS: 0, kbps: 0 },
      { fromS: 200, toS: 300, waitS: 0, kbps: 2000 },
      { fromS: 300, toS: 740, waitS: 0, kbps: 0 },
      { fromS: 740, toS: 1e9, waitS: 0, kbps: 2000 },
    ];
    const times = landed({ ...expiry, lastRequestAgeS: 340, supply });
    expect(times[0]).toBe(222);
    expect(times.find((t) => t > 300)).toBe(742);
  });
});

describe('simulate: how the charges set the send of the fetches after them', () => {
  const ex = { restartS: 20, expiryS: 540, horizonS: 1000 };
  const firstAfter = (times, afterS) => times.find((t) => t > afterS);

  it('a fetch begun live after a charged first one is a send of its own', () => {
    // Charged 0..20, fetches from 20 on; the last begun live before the span (100..560) is the one at 98, so the span
    // ends 462 s after a send: no charge, the fetch begun at 100 lands at 562. Were the sends all the first's (0),
    // 560 s of idle would charge it (582).
    expect(firstAfter(landed({ ...ex, chargeS: 20, supply: dead(100, 560) }), 100)).toBe(562);
  });

  it("the start's fragment begun live is a send: an old request age does not count", () => {
    // Age 600, a span 1..300 right after the start begins at 0 (its send): idle at 300 is 300 s, not 900.
    // The start has 1 s of its 2 s left at 300 and ends at 301; the fragments land at 303 and 305.
    const times = landed({ ...ex, startWallS: 2, lastRequestAgeS: 600, supply: dead(1, 300) });
    expect(times.slice(0, 2)).toEqual([303, 305]);
  });

  it('a charged start is a send at 0, not at the time its fragment begins', () => {
    // Charged 0..20, the start's fragment begins at 20 and the span 21..550 ends 550 s after the send at 0: charged,
    // the fragment ends at 550 + 20 + 1 = 571 and the landings are 573 and 575. A send at 20 (530 s) would not charge.
    const times = landed({ ...ex, chargeS: 20, startWallS: 2, supply: dead(21, 550) });
    expect(times.slice(0, 2)).toEqual([573, 575]);
  });

  it('the first fetch after a charged start is a send of its own', () => {
    // Charged 0..20 and the start's fragment 20..22; the first fetch begins at 22 (its send) and the span 23..560 ends
    // 538 s later: no charge, it lands at 561. Were it taken for a restarted one (send 0), 560 s would charge it (581).
    const times = landed({ ...ex, chargeS: 20, startWallS: 2, supply: dead(23, 560) });
    expect(times[0]).toBe(561);
  });

  it('a charged start is a send at 0 even when the request age is old and no start fragment follows', () => {
    // Charged 0..20 (send 0), the fetch begins at 20; the span 21..300 ends 300 s after 0: no charge, it lands at 301.
    // Were the send the age's (600 s before 0), 900 s would charge it (321).
    expect(landed({ ...ex, chargeS: 20, lastRequestAgeS: 600, supply: dead(21, 300) })[0]).toBe(
      301,
    );
  });

  it("a start's fragment begun in a span is not a send: the age counts to the span's end", () => {
    // Age 340 and a span 0..200: the start's fragment begins in it, so idle is 340 + 200 = 540 at its end: charged
    // 200..220, the fragment ends at 222 and the first landing is 224. Taken for a send at 0, it would not charge (204).
    expect(landed({ ...ex, startWallS: 2, lastRequestAgeS: 340, supply: dead(0, 200) })[0]).toBe(
      224,
    );
  });

  it('a first restart due at 0 film is not paid twice when chargeS pays it', () => {
    const due = { ...ex, firstRestartFilmS: 0, restartEveryFilmS: 180 };
    expect(landed({ ...due, chargeS: 20 })[0]).toBe(22);
    // The charge is chargeS whatever restartS is, and restartS only when chargeS is 0.
    expect(landed({ ...due, chargeS: 20, restartS: 30 })[0]).toBe(22);
    expect(landed({ ...due, chargeS: 30, restartS: 20 })[0]).toBe(32);
    expect(landed({ ...due, restartS: 30 })[0]).toBe(32);
  });

  it('one fetch across two spans: the charge at the first end is the send for the second', () => {
    // The fetch begins at 0 (send 0); the span 1..540 ends 540 s after it: charged, it resumes at 560 with 1 s left and
    // lands at 561, exactly where the span 561..900 begins. The next fetch begins in it: its idle is 900 - 540 = 360 s,
    // so no charge and it lands at 902. Were the charge not the new send (still 0), 900 s would charge it (922).
    const span = (fromS, toS, kbps) => ({ fromS, toS, waitS: 0, kbps });
    const supply = [
      span(0, 1, 2000),
      span(1, 540, 0),
      span(540, 561, 2000),
      span(561, 900, 0),
      span(900, 1e9, 2000),
    ];
    expect(landed({ ...ex, supply }).slice(0, 2)).toEqual([561, 902]);
  });
});

describe('simulate: a first restart due at 0 film is the charged cut', () => {
  it('firstRestartFilmS 0 is the same as chargeS with the first restart at 180', () => {
    const base = { restartS: 20, startWallS: 2, restartEveryFilmS: 180 };
    const zero = sim({ ...base, firstRestartFilmS: 0 });
    expect(zero).toEqual(sim({ ...base, chargeS: 20, firstRestartFilmS: 180 }));
    // 300 - (20 + 2 + 2) = 276 at the first landing.
    expect(zero.points[0]).toEqual({ tS: 24, pS: 276 });
  });

  it('the next restart is then restartEveryFilmS on', () => {
    const times = landed({ restartS: 20, firstRestartFilmS: 0, restartEveryFilmS: 180 });
    expect(times[0]).toBe(22);
    expect(times[45] - times[44]).toBe(22);
  });
});

describe("simulate: the start's work is one fragment of the rung", () => {
  it('startWallS is the switch: a link that changes gain is followed, not the first live gain', () => {
    // 1,000 kbit/s (gain 1) to 30 s, then 2,000. The start's fragment takes 4 s there, the first fragment 4 more: 8.
    const supply = [
      { fromS: 0, toS: 30, waitS: 0, kbps: 1000 },
      { fromS: 30, toS: 1e9, waitS: 0, kbps: 2000 },
    ];
    expect(landed({ startWallS: 2, supply })[0]).toBe(8);
    expect(landed({ startWallS: 99, supply })[0]).toBe(8);
  });
});

// A flat link of the fluid rung, an optional candidate and the lowest rung as one entry.
const entryOf = (rung, supply, estimate = { waitS: 0, kbps: 2000 }) => ({
  rung,
  depth: depthPlan(rung),
  supply,
  estimate,
});

describe('evaluateRung: the options', () => {
  const base = (supply = FLAT(2000)) => ({
    ...entryOf(F, supply),
    lowest: entryOf(F, supply),
    kS: 90,
    filmLeftS: 100000,
    horizonS: 300,
  });

  describe('keepFromHS', () => {
    // 360p-like rungs on a link slower than the film (γ 0.8: p falls 0.2 s a second while it fetches).
    const slow = rungOf('360p', 750);
    const supply = FLAT(600);
    const lowOnly = {
      ...entryOf(slow, supply, { waitS: 0, kbps: 600 }),
      lowest: entryOf(slow, supply, { waitS: 0, kbps: 600 }),
      kS: 90,
      filmLeftS: 100000,
      horizonS: 300,
    };

    it('a lowest-rung candidate is simulated from h-prime, not from the lowest path of h', () => {
      // From h 400 the plan holds 340 at T (feasible); from h-prime 60 it falls to about 0 (refused).
      expect(evaluateRung({ ...lowOnly, hS: 400 }).feasible).toBe(true);
      const cut = evaluateRung({ ...lowOnly, hS: 60, keepFromHS: 400 });
      expect(cut.feasible).toBe(false);
      expect(cut.points[0]).toMatchObject({ tS: 5, pS: 55 });
      expect(cut.firstFailS).toBe(5);
      // The lowest path, M and the keep come from h: M is near 400, so the keep is K itself.
      expect(cut.mS).toBeGreaterThan(300);
      expect(cut.points[0].keepS).toBe(90);
    });

    it('the lowest path from h-prime would have given another M and keep', () => {
      const alone = evaluateRung({ ...lowOnly, hS: 60 });
      expect(alone.mS).toBeLessThan(60);
      expect(alone.points[0].keepS).toBeLessThan(90);
    });

    it('with neither option the result is the same as before, and keepFromHS equal to hS changes nothing', () => {
      const ladder = { ...base(), rung: rungOf('720p', 2000), lowest: entryOf(F, FLAT(2000)) };
      const plain = evaluateRung({ ...ladder, hS: 200 });
      expect(evaluateRung({ ...ladder, hS: 200, keepFromHS: 200 })).toEqual(plain);
      expect(evaluateRung({ ...ladder, hS: 200, keepFromHS: null })).toEqual(plain);
      expect(evaluateRung({ ...lowOnly, hS: 200, keepFromHS: 200 })).toEqual(
        evaluateRung({ ...lowOnly, hS: 200 }),
      );
    });

    it('only the candidate starts from h-prime: its p is from h-prime, the keep from h', () => {
      const upper = { ...base(), rung: rungOf('720p', 1000), hS: 100, keepFromHS: 300 };
      const out = evaluateRung(upper);
      // The candidate: 100 - 2 = 98 at the first landing. The lowest path (F, from 300): M 298, keep K = 90.
      expect(out.points[0]).toMatchObject({ pS: 98, keepS: 90 });
      expect(out.mS).toBe(298);
    });
  });

  describe('chargeS and the keep', () => {
    it('a lowest-rung candidate is charged by the schedule alone, with no keepFromHS', () => {
      const out = evaluateRung({ ...base(), hS: 300, chargeS: 20, restartS: 20 });
      expect(out.points[0]).toMatchObject({ tS: 22, pS: 278 });
    });

    const run = (o) => evaluateRung({ ...base(), hS: 100, keepFromHS: 100, restartS: 20, ...o });

    it('is feasible without the charge and refused with it', () => {
      // 98 at the first landing against the keep 90; charged 20 s from h-prime 100: 78.
      expect(run({}).feasible).toBe(true);
      const charged = run({ chargeS: 20 });
      expect(charged.feasible).toBe(false);
      expect(charged.points[0]).toMatchObject({ tS: 22, pS: 78, keepS: 90 });
    });

    it('the charge is on the candidate only: the keep from h is not lowered by it', () => {
      // M comes from h uncharged: 98, so the keep is min(90, 98 - 2) = 90, whatever the charge.
      expect(run({ chargeS: 20 }).points[0].keepS).toBe(90);
      expect(run({ chargeS: 20 }).mS).toBe(98);
    });

    it('a keep the charged candidate falls under passes if M had been charged as well (the mutant)', () => {
      // K 290 from h 300: the keep is 290. h-prime 299 charged: 299 - 22 = 277 < 290, refused. With M charged as well
      // the lowest path is 300 - 22 = 278, the keep 278 - 2 = 276: 277 passes. That is what `lowSim` charged gives.
      const tight = { hS: 299, keepFromHS: 300, kS: 290, chargeS: 20 };
      const real = run(tight);
      expect(real.feasible).toBe(false);
      expect(real.points[0]).toMatchObject({ pS: 277, keepS: 290 });
      const chargedLow = simulate({
        rung: F,
        depth: depthPlan(F),
        supply: FLAT(2000),
        hS: 300,
        filmLeftS: 100000,
        horizonS: 300,
        chargeS: 20,
        restartS: 20,
      });
      const mutant = run({ ...tight, lowSim: chargedLow });
      expect(mutant.points[0].keepS).toBe(276);
      expect(mutant.points[0].ok).toBe(true);
    });
  });

  describe('a restart after the first 180 s of film', () => {
    it('is feasible with the first charge alone and refused with one more 20 s', () => {
      // A span from 91 s (just after the 45th landing at 90) to 241 s. Without the restart the next fragment begins
      // at 90, has 1 s left at the span's end and lands at 242 (p 238); with it the fragment begins at 110, inside the
      // span, and lands at 243 (p 237), a second lower. K 238 sits between them.
      const supply = dead(91, 241);
      const run = (o) =>
        evaluateRung({
          ...base(supply),
          lowest: entryOf(rungOf('240p', 250), supply),
          hS: 300,
          keepFromHS: 300,
          kS: 238,
          horizonS: 500,
          restartS: 20,
          ...o,
        });
      const without = run({});
      expect(without.feasible).toBe(true);
      const withRestart = run({ firstRestartFilmS: 180 });
      expect(withRestart.feasible).toBe(false);
      expect(withRestart.points.find((pt) => !pt.ok)).toMatchObject({ tS: 243, pS: 237 });
    });

    it('an uncharged cut restarts after its own film: feasible at 180, refused at the stopped run end', () => {
      // A span from 60 to 160 s. A restart after 64 s of film (t = 32) loses 20 s of fetching before the span; the
      // one after 180 s of film falls due after it, so the first point after the span is higher.
      const supply = dead(60, 160);
      const run = (firstRestartFilmS) =>
        evaluateRung({
          ...base(supply),
          lowest: entryOf(rungOf('240p', 250), supply),
          hS: 100,
          keepFromHS: 100,
          kS: 40,
          horizonS: 500,
          restartS: 20,
          firstRestartFilmS,
        });
      const late = run(180);
      const early = run(64);
      expect(late.feasible).toBe(true);
      expect(early.feasible).toBe(false);
      expect(early.points.find((pt) => !pt.ok).pS).toBeLessThan(40);
    });
  });

  describe("example G's link: the start's w and a restart due inside a span that starts now", () => {
    // 240p, 360p and 480p of the plan's example G: 4 s fragments, W 1 s, B 4,000 kbit/s after caution, D 480.
    const [r240, r480] = [rungOf('240p', 324), rungOf('480p', 1220)];
    const estimate = { waitS: 1, kbps: 4000 };
    const supply = [
      { fromS: 0, toS: 200, waitS: 0, kbps: 0 },
      { fromS: 200, toS: 1100, waitS: 1, kbps: 4000 },
    ];
    const w = fragmentWallS(estimate, r480);
    const g = (o) =>
      evaluateRung({
        ...entryOf(r480, supply, estimate),
        lowest: entryOf(r240, supply, estimate),
        kS: 180,
        filmLeftS: 3000,
        horizonS: 1100,
        restartS: 20,
        startWallS: w,
        ...o,
      });

    it('a charged cut at h-prime 300: the restart is paid from the span end (first points 75.56, 77.34)', () => {
      const out = g({ hS: 300, keepFromHS: 480, chargeS: 20, firstRestartFilmS: 180 });
      near(w, 2.22);
      near(out.points[0].tS, 224.44);
      near(out.points[0].pS, 75.56);
      // Not the 95.56 / 97.34 of a restart that overlapped the span.
      near(out.points[1].pS, 77.34);
    });

    it('the start w is paid on the candidate, and never on the path from h', () => {
      const out = g({ hS: 360, keepFromHS: 480, restartEveryFilmS: 180, firstRestartFilmS: 116 });
      // The lowest path from h 480: 480 - 200 - 1.32 = 278.68, so the keep is K 180.
      near(out.mS, 278.676);
      expect(out.points[0].keepS).toBe(180);
      // The candidate: 360 - (200 + w + w) = 155.56, short of 180 by 24.4.
      near(out.points[0].pS, 155.56);
      expect(out.feasible).toBe(false);
      expect(out.firstFailS).toBeCloseTo(204.44, 6);
    });

    it('the mutant that ignores keepFromHS gets a keep of 156.5 and fails only by 0.9 s', () => {
      // evaluateRung from h-prime 360 alone: the lowest path is then uncharged and starts at 360, not 480.
      const mutant = g({ hS: 360, firstRestartFilmS: 116, restartEveryFilmS: 180 });
      near(mutant.points[0].keepS, 156.456);
      near(mutant.points[0].pS, 155.56);
      expect(mutant.points[0].keepS - mutant.points[0].pS).toBeCloseTo(0.896, 6);
      // So the verdict is the same as the real one's; the keep is what shows it (180 against 156.5).
      expect(mutant.feasible).toBe(false);
      const real = g({ hS: 360, keepFromHS: 480, firstRestartFilmS: 116, restartEveryFilmS: 180 });
      expect(real.points[0].keepS).toBe(180);
    });

    it('an uncharged cut: five further restarts, p first at D after about 831 s', () => {
      const s = simulate({
        rung: r480,
        depth: depthPlan(r480),
        supply,
        hS: 360,
        filmLeftS: 3000,
        horizonS: 1100,
        restartS: 20,
        startWallS: w,
        firstRestartFilmS: 116,
        restartEveryFilmS: 180,
      });
      const gaps = s.landings
        .map((l, i) => ({ i, dt: l.tS - (s.landings[i - 1]?.tS ?? 0) }))
        .filter(({ i, dt }) => i > 0 && dt > 2 * w);
      expect(gaps.slice(0, 5).map(({ i }) => i * 4)).toEqual([116, 296, 476, 656, 836]);
      near(gaps[0].dt, 20 + w);
      const atD = s.landings.find((l) => l.afterS >= 480);
      expect(atD.tS).toBeGreaterThan(830);
      expect(atD.tS).toBeLessThan(831);
      expect(s.points.at(-1).pS).toBe(480);
    });
  });

  // The lowest path dips at 10 + `dipS`; the candidate's landing is at 10 (its keep there is read from that path).
  const keepAtTen = (dipS) =>
    evaluateRung({
      rung: F,
      depth: depthPlan(F),
      supply: FLAT(2000),
      estimate: { waitS: 0, kbps: 2000 },
      lowest: { rung: F },
      lowSim: { points: [{ tS: 10 + dipS, pS: 20 }] },
      hS: 300,
      keepFromHS: 300,
      kS: 100,
      filmLeftS: 100000,
      horizonS: 20,
    }).points.find((pt) => pt.tS === 10).keepS;

  it('reads the lowest path within rounding noise of a step, not the step before', () => {
    near(keepAtTen(1e-10), 20 - fragmentWallS({ waitS: 0, kbps: 2000 }, F)); // M 20 less w 2, not K 100
  });

  it('but not a real later dip: 0.0001 s after the point the keep stays K', () => {
    expect(keepAtTen(1e-4)).toBe(100);
  });
});
