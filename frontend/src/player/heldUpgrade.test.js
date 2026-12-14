import { describe, expect, it } from 'vitest';
import { BANK_LIMIT_BYTES } from './segmentBank.js';
import {
  INITIAL_BACKOFF,
  LOOK_AHEAD_S,
  UPGRADE_BACKOFF_MAX_S,
  UPGRADE_BACKOFF_START_S,
  UPGRADE_ENCODER_SPEED,
  UPGRADE_GUARD_S,
  UPGRADE_IDLE_S,
  UPGRADE_MIN_GROWTH,
  UPGRADE_RESTART_S,
  UPGRADE_RESTART_WAIT_S,
  UPGRADE_RESUME_EXPIRY_S,
  UPGRADE_RETRY_S,
  afterPass,
  passCountsAsFailed,
  chooseFilm,
  encoderSpeed,
  expectedWallS,
  gateAllows,
  guardStart,
  guessTransferPerFilmS,
  isRestart,
  mayStartPass,
  memoryAllows,
  passIsOvertaken,
  passLeadS,
  reserveBytes,
  restartCost,
  restartCostS,
  resumePaysRestart,
  runRestartEveryS,
} from './heldUpgrade.js';

describe('the constants of the plan', () => {
  it('are the figures the plan names', () => {
    expect(UPGRADE_IDLE_S).toBe(130);
    expect(UPGRADE_GUARD_S).toBe(120);
    expect(UPGRADE_MIN_GROWTH).toBeCloseTo(1 / 1.5, 12);
    expect(UPGRADE_RETRY_S).toBe(60);
    expect(UPGRADE_RESTART_S).toBe(5);
    expect(UPGRADE_ENCODER_SPEED).toBe(4);
    expect(UPGRADE_BACKOFF_START_S).toBe(120);
    expect(UPGRADE_BACKOFF_MAX_S).toBe(960);
    expect(UPGRADE_RESUME_EXPIRY_S).toBe(540);
    expect(UPGRADE_RESTART_WAIT_S).toBe(2);
    expect(LOOK_AHEAD_S).toBe(180);
  });
});

describe('decision 1: when a pass may start', () => {
  const ready = {
    optionOn: true,
    phase: 'on',
    finishing: false,
    filmAhead: 600,
    need: 600,
    atLimit: false,
    sinceFetchS: 130,
    backoff: INITIAL_BACKOFF,
    sinceFailedPassS: null,
  };

  it('starts when every condition holds, at the edges: film ahead equal to the need, 130 s idle', () => {
    expect(mayStartPass(ready)).toBe(true);
  });

  it('starts when the bank has decided it is off and winds down: the extra input is ignored', () => {
    expect(mayStartPass({ ...ready, offDecided: true })).toBe(true);
  });

  it.each([
    ['the option is off', { optionOn: false }],
    ['the bank is not on', { phase: 'armed' }],
    ['the front is finishing', { finishing: true }],
    ['film ahead is just below the need', { filmAhead: 599.9 }],
    ['the bank is at its limit', { atLimit: true }],
    ['the session had a request just under 130 s ago', { sinceFetchS: 129.9 }],
    ['the session had a request 129 s ago', { sinceFetchS: 129 }],
  ])('does not start when %s', (_name, change) => {
    expect(mayStartPass({ ...ready, ...change })).toBe(false);
  });

  it.each(['filmAhead', 'need', 'sinceFetchS'])(
    'does not start when %s is undefined or NaN',
    (name) => {
      for (const bad of [undefined, NaN]) {
        expect(mayStartPass({ ...ready, [name]: bad })).toBe(false);
      }
    },
  );

  it.each(['optionOn', 'phase', 'finishing', 'atLimit'])(
    'does not start when %s is missing',
    (name) => {
      expect(mayStartPass({ ...ready, [name]: undefined })).toBe(false);
    },
  );

  it('does not start when the backoff or the time since the failed pass is missing or NaN', () => {
    expect(mayStartPass({ ...ready, backoff: undefined, sinceFailedPassS: 500 })).toBe(false);
    expect(mayStartPass({ ...ready, backoff: { waitS: 120 }, sinceFailedPassS: NaN })).toBe(false);
    expect(mayStartPass({ ...ready, backoff: { waitS: 120 }, sinceFailedPassS: undefined })).toBe(
      false,
    );
  });

  it('starts with film ahead just above the need and the session idle just over 130 s', () => {
    expect(mayStartPass({ ...ready, filmAhead: 600.1, sinceFetchS: 130.1 })).toBe(true);
    expect(mayStartPass({ ...ready, sinceFetchS: 131 })).toBe(true);
  });

  it('waits out the backoff after a failed pass: just below not yet, at it yes', () => {
    const backoff = { waitS: 240 };
    expect(mayStartPass({ ...ready, backoff, sinceFailedPassS: 239.9 })).toBe(false);
    expect(mayStartPass({ ...ready, backoff, sinceFailedPassS: 240 })).toBe(true);
    expect(mayStartPass({ ...ready, backoff, sinceFailedPassS: 240.1 })).toBe(true);
  });

  it('is not held back by a backoff when no pass has failed since a landing', () => {
    expect(mayStartPass({ ...ready, backoff: { waitS: 480 }, sinceFailedPassS: null })).toBe(true);
  });
});

describe('the backoff', () => {
  it('starts at 120 s after the first pass that landed nothing and doubles to 960 s', () => {
    let b = INITIAL_BACKOFF;
    const waits = [];
    for (let i = 0; i < 6; i += 1) {
      b = afterPass(b, false);
      waits.push(b.waitS);
    }
    expect(waits).toEqual([120, 240, 480, 960, 960, 960]);
  });

  it('is reset by a pass that landed a segment', () => {
    expect(afterPass({ waitS: 480 }, true)).toEqual({ waitS: 0 });
    expect(afterPass(afterPass(INITIAL_BACKOFF, true), false)).toEqual({ waitS: 120 });
  });

  it('does not change the initial state', () => {
    afterPass(INITIAL_BACKOFF, false);
    expect(INITIAL_BACKOFF).toEqual({ waitS: 0 });
  });
});

describe('decision 3: which film', () => {
  const rungOrder = ['r240', 'r352', 'r360', 'r480'];
  const seg = (seq, rung) => ({ seq, start: seq * 4, duration: 4, rung });
  const held = (rungs, first = 0) => rungs.map((r, i) => seg(first + i, r));
  const choose = (segments, bufferedEnd = 0) =>
    chooseFilm({ held: segments, rungOrder, target: 'r480', bufferedEnd });

  it('guards 120 s past the buffered end', () => {
    expect(guardStart(50)).toBe(170);
  });

  it('picks the first segment below the target beginning at least 120 s past the buffered end', () => {
    const film = held(Array(60).fill('r352'));
    // buffered end 40: from 160 s, that is seq 40
    expect(choose(film, 40).firstSeq).toBe(40);
    // 40.1: seq 40 starts 119.9 s past the end, so seq 41
    expect(choose(film, 40.1).firstSeq).toBe(41);
    expect(choose(film, 39.9).firstSeq).toBe(40);
  });

  it('runs on to the first segment held at the target and reports film and rung', () => {
    const film = held(['r352', 'r352', 'r360', 'r352', 'r480', 'r352']);
    expect(choose(film, -120)).toEqual({
      firstSeq: 0,
      lastSeq: 3,
      seqs: [
        { seq: 0, rung: 'r352' },
        { seq: 1, rung: 'r352' },
        { seq: 2, rung: 'r360' },
        { seq: 3, rung: 'r352' },
      ],
      filmS: 16,
    });
  });

  it('runs on to the end of the held run, and stops at a gap', () => {
    const film = [...held(['r352', 'r360']), ...held(['r352'], 3)];
    expect(choose(film, -120)).toMatchObject({
      seqs: [
        { seq: 0, rung: 'r352' },
        { seq: 1, rung: 'r360' },
      ],
      filmS: 8,
    });
  });

  it('skips segments at the target before the first below it, in any input order', () => {
    const film = held(['r480', 'r480', 'r352', 'r352']).reverse();
    expect(choose(film, -120)).toMatchObject({ firstSeq: 2, lastSeq: 3, filmS: 8 });
  });

  it('never goes above the target: a target below the best rung leaves higher film alone', () => {
    const film = held(['r240', 'r352', 'r360']);
    const found = chooseFilm({ held: film, rungOrder, target: 'r360', bufferedEnd: -120 });
    expect(found).toMatchObject({
      seqs: [
        { seq: 0, rung: 'r240' },
        { seq: 1, rung: 'r352' },
      ],
    });
  });

  it('returns null when everything is at the target, inside the guard, or nothing is held', () => {
    expect(choose(held(['r480', 'r480']), -120)).toBeNull();
    expect(choose(held(['r352', 'r352']), 0)).toBeNull();
    expect(choose([], -120)).toBeNull();
  });
});

describe('decision 3: the gate', () => {
  const base = { filmS: 100, d: 0.5, w: 0, restartS: 5, vE: 4, resumeRestart: false };

  it('counts the transfer, one restart at the start and one per L s of film', () => {
    // vF = 2, L = 180 * 4 / 2 = 360: 100/360 of a restart
    expect(runRestartEveryS(4, 2)).toBe(360);
    expect(expectedWallS(base)).toBeCloseTo(50 + (1 + 100 / 360) * 5, 10);
  });

  it('adds the wait for the first byte per film second', () => {
    expect(expectedWallS({ ...base, d: 0.4, w: 0.1 })).toBeCloseTo(expectedWallS(base), 10);
  });

  it('adds one restart for the front resume', () => {
    expect(expectedWallS({ ...base, resumeRestart: true }) - expectedWallS(base)).toBeCloseTo(
      5,
      10,
    );
  });

  it('has no run restarts when the pass is as fast as the encoder or faster, and then costs at least film / v_e', () => {
    expect(runRestartEveryS(4, 4)).toBe(Infinity);
    expect(runRestartEveryS(4, 5)).toBe(Infinity);
    // vF = 5 > vE = 4: transfer 20 + one restart 5 = 25, floor film / vE = 25
    expect(expectedWallS({ ...base, d: 0.2 })).toBe(25);
    // a slow encoder lifts the wall time to film / vE
    expect(expectedWallS({ ...base, d: 0.2, vE: 2 })).toBe(50);
    // vF == vE: transfer 25 + 5 = 30 over the floor 25
    expect(expectedWallS({ ...base, d: 0.25 })).toBe(30);
  });

  it('allows a pass at exactly 1.5 times the film, refuses just above', () => {
    // vF >= vE, so no run restarts: wall = 100 d + 5 = 150 at d = 1.45
    expect(expectedWallS({ ...base, d: 1.45, vE: 0.68 })).toBeCloseTo(150, 9);
    const edge = { filmS: 100, d: 1.45, w: 0, restartS: 5, vE: 0.68, resumeRestart: false };
    expect(gateAllows(edge)).toBe(true);
    expect(gateAllows({ ...edge, d: 1.4501 })).toBe(false);
    expect(gateAllows({ ...edge, d: 1.4499 })).toBe(true);
  });

  it('refuses a dead link and a restart that costs more than the film is worth', () => {
    expect(gateAllows({ ...base, d: Infinity })).toBe(false);
    expect(gateAllows({ ...base, filmS: 4, d: 0.5, restartS: 5 })).toBe(false);
  });

  it('guesses d from the last ordinary fetch rate scaled to the target bitrate', () => {
    // 1 Mbit/s of video over 250 kB/s: 125 kB per film s over 250 kB/s = 0.5
    expect(guessTransferPerFilmS(250_000, 1_000_000)).toBe(0.5);
    expect(guessTransferPerFilmS(0, 1_000_000)).toBe(Infinity);
    expect(guessTransferPerFilmS(-250_000, 1_000_000)).toBe(Infinity);
  });

  it('uses the measured restart figure when there is one, else 5 s', () => {
    expect(restartCost(null)).toBe(5);
    expect(restartCost(undefined)).toBe(5);
    expect(restartCost(3.2)).toBe(3.2);
    expect(restartCost(0)).toBe(0);
  });

  it('charges the resume restart when the idle spell is under 540 s', () => {
    expect(resumePaysRestart(539.9)).toBe(true);
    expect(resumePaysRestart(540)).toBe(false);
    expect(resumePaysRestart(540.1)).toBe(false);
  });
});

describe('decision 3: measuring', () => {
  it('detects a restart as a 503 or a first byte after more than 2 s', () => {
    expect(isRestart({ status: 503, firstByteS: 0.1 })).toBe(true);
    expect(isRestart({ status: 200, firstByteS: 2 })).toBe(false);
    expect(isRestart({ status: 200, firstByteS: 2.01 })).toBe(true);
    expect(isRestart({ status: 200, firstByteS: 1.99 })).toBe(false);
  });

  it('takes the restart cost from the stopwatch as time to first byte, in seconds', () => {
    expect(restartCostS({ startedMs: 1000, firstByteMs: 5200 })).toBe(4.2);
  });

  it('measures v_e = L v_f / (L - 180) from the film between two restarts', () => {
    expect(encoderSpeed(360, 2)).toBe(4);
    expect(encoderSpeed(540, 3)).toBe(4.5);
    expect(runRestartEveryS(encoderSpeed(360, 2), 2)).toBe(360);
  });

  it('has no measurement (null) until L is above 180 s, and when L is not a finite number', () => {
    expect(encoderSpeed(180, 2)).toBeNull();
    expect(encoderSpeed(100, 2)).toBeNull();
    expect(encoderSpeed(undefined, 2)).toBeNull();
    expect(encoderSpeed(NaN, 2)).toBeNull();
    expect(encoderSpeed(Infinity, 2)).toBeNull();
    expect(encoderSpeed(180.01, 2)).toBeCloseTo((180.01 * 2) / 0.01, 3);
  });

  it('has no measurement when v_f is not a finite number above 0', () => {
    for (const vF of [0, -1, NaN, undefined, Infinity]) expect(encoderSpeed(360, vF)).toBeNull();
  });

  it('uses the first guess of 4 for v_e in the gate when v_e is 0, negative, NaN or missing', () => {
    const base = { filmS: 100, d: 0.5, w: 0, restartS: 5, resumeRestart: false };
    const guess = expectedWallS({ ...base, vE: 4 });
    for (const vE of [0, -2, NaN, undefined, Infinity]) {
      expect(expectedWallS({ ...base, vE })).toBe(guess);
    }
  });
});

describe('decision 4: memory', () => {
  it('has no reserve with an empty curve or a curve within the film held', () => {
    expect(reserveBytes({ curve: [], filmAhead: 100, bitrateBps: 1_000_000 })).toBe(0);
    expect(reserveBytes({ curve: [{ t: 0, r: 100 }], filmAhead: 100, bitrateBps: 1_000_000 })).toBe(
      0,
    );
    expect(reserveBytes({ curve: [{ t: 0, r: 50 }], filmAhead: 100, bitrateBps: 1_000_000 })).toBe(
      0,
    );
  });

  it('reserves the furthest film the curve asks for beyond the film ahead, at the current rung', () => {
    const curve = [
      { t: 0, r: 300 },
      { t: 10, r: 700 },
      { t: 20, r: 500 },
    ];
    // 600 s at 800 kbit/s = 60 MB
    expect(reserveBytes({ curve, filmAhead: 100, bitrateBps: 800_000 })).toBe(60_000_000);
  });

  it('allows held + in flight + reserve strictly under the bank limit', () => {
    const at = { heldBytes: BANK_LIMIT_BYTES - 30, inFlightBytes: 20, reserve: 10 };
    expect(memoryAllows(at)).toBe(false);
    expect(memoryAllows({ ...at, reserve: 9 })).toBe(true);
    expect(memoryAllows({ ...at, reserve: 11 })).toBe(false);
  });

  it('takes the limit from the argument when given', () => {
    expect(memoryAllows({ heldBytes: 5, inFlightBytes: 2, reserve: 2, limitBytes: 10 })).toBe(true);
    expect(memoryAllows({ heldBytes: 5, inFlightBytes: 2, reserve: 3, limitBytes: 10 })).toBe(
      false,
    );
  });
});

describe('passCountsAsFailed', () => {
  it.each([
    'network',
    'timeout',
    'status',
    'unavailable',
    'retry-limit',
    'gate',
    'not-stored',
    'error',
    'session-lost',
    'stopped',
    'stall',
    'overtaken',
    'reconnect',
    'network-change',
    'fetch',
    'boundary',
    'forced',
    'playlist',
  ])('counts %s as a failed pass: it doubles the backoff when nothing landed', (reason) => {
    expect(passCountsAsFailed(reason)).toBe(true);
  });

  it.each([
    'seek',
    'start',
    'move',
    'admin-stop',
    'session-ended',
    'phase-change',
    'stop',
    'finish',
    'abandon',
    'pause',
    'done',
  ])('does not count %s: the viewer or the session ended it', (reason) => {
    expect(passCountsAsFailed(reason)).toBe(false);
  });
});

describe('the lead of a pass over the guard', () => {
  const rungOrder = ['r352', 'r480'];
  const film = Array.from({ length: 60 }, (_, seq) => ({
    seq,
    start: seq * 4,
    duration: 4,
    rung: 'r352',
  }));
  const first = (leadS) =>
    chooseFilm({ held: film, rungOrder, target: 'r480', bufferedEnd: 0, leadS })?.firstSeq;

  it.each([
    [1, 11],
    [2, 13],
    [3, 15],
  ])(
    'is the restart, %s fetches before the swap at the measured transfer, and a segment of slack',
    (fetchesBeforeSwap, lead) => {
      expect(
        passLeadS({ restartS: 5, segmentS: 4, transferPerFilmS: 0.5, fetchesBeforeSwap }),
      ).toBe(lead);
    },
  );

  it.each([
    [1, 15],
    [2, 21],
    [3, 27],
  ])(
    'caps the transfer at 1.5 wall seconds per film second: %s fetches',
    (fetchesBeforeSwap, lead) => {
      expect(
        passLeadS({ restartS: 5, segmentS: 4, transferPerFilmS: 1.5, fetchesBeforeSwap }),
      ).toBe(lead);
      expect(passLeadS({ restartS: 5, segmentS: 4, transferPerFilmS: 3, fetchesBeforeSwap })).toBe(
        lead,
      );
    },
  );

  it.each([Infinity, NaN, null])('counts a transfer of %s as that cap', (transferPerFilmS) => {
    expect(passLeadS({ restartS: 5, segmentS: 4, transferPerFilmS, fetchesBeforeSwap: 2 })).toBe(
      21,
    );
  });

  it('takes the first segment starting exactly at the guard plus the lead, and not one 0.001 s short', () => {
    expect(first(16)).toBe(34); // 120 + 16 = 136 s: segment 34 starts there
    expect(first(16.001)).toBe(35);
    expect(first(15.999)).toBe(34);
  });

  it("leaves today's choice alone with no lead", () => {
    expect(first(undefined)).toBe(30);
  });

  it('calls a segment overtaken when it starts before the guard, the wait to fetch it and a segment of slack', () => {
    const base = { bufferedEnd: 10, expectedWallS: 8, segmentS: 4 }; // 130 + 8 + 4 = 142
    expect(passIsOvertaken({ ...base, nextStartS: 142 })).toBe(false);
    expect(passIsOvertaken({ ...base, nextStartS: 141.999 })).toBe(true);
  });
});
