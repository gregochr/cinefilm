import { describe, expect, it } from 'vitest';
import { createSegmentBank } from './segmentBank.js';

const T = { start: 1, first: 2, end: 3 };

// Segment `seq` is 4 s long, 10 bytes.
function seg(seq, rung, size = 10) {
  return {
    seq,
    rung,
    start: seq * 4,
    end: seq * 4 + 4,
    bytes: new Uint8Array(size).fill(seq + 1).buffer,
    timings: T,
  };
}

const copy = (rung, size = 100, fill = 9) => ({
  rung,
  bytes: new Uint8Array(size).fill(fill).buffer,
  timings: { start: 5, first: 6, end: 7 },
});

const cut = (size, rung, fill = 7) => ({
  rung,
  bytes: new Uint8Array(size).fill(fill).buffer,
  timings: { start: 8, first: 9, end: 10 },
});

// seqs 10, 11, ... at the given rungs
function bankOf(rungs) {
  const bank = createSegmentBank();
  rungs.forEach((r, i) => bank.putSegment(seg(10 + i, r)));
  return bank;
}

const OPTIONS = { fromRung: 'r352', notBefore: 0 };

describe('replaceHeld: the swap (decision 6)', () => {
  it('swaps the copy, keeps its film times, and counts the new bytes and the old copy as boundary', () => {
    const bank = bankOf(['r352', 'r352', 'r352']);
    expect(bank.replaceHeld(10, copy('r480'), OPTIONS)).toEqual({ landed: true });
    const held = bank.getSegment(10);
    expect(held.rung).toBe('r480');
    expect(held.start).toBe(40);
    expect(held.end).toBe(44);
    expect(held.timings).toEqual({ start: 5, first: 6, end: 7 });
    expect(new Uint8Array(held.bytes)).toEqual(new Uint8Array(100).fill(9));
    expect(bank.heldBytes()).toBe(100 + 10 + 10 + 10);
  });

  it('does not keep the caller buffer', () => {
    const bank = bankOf(['r352', 'r352']);
    const c = copy('r480', 4, 9);
    bank.replaceHeld(10, c, OPTIONS);
    new Uint8Array(c.bytes).fill(0);
    expect(new Uint8Array(bank.getSegment(10).bytes)).toEqual(new Uint8Array(4).fill(9));
  });

  it('refuses a seq that is not held, changing nothing', () => {
    const bank = bankOf(['r352']);
    expect(bank.replaceHeld(99, copy('r480'), OPTIONS)).toEqual({
      landed: false,
      reason: 'not-held',
    });
    expect(bank.heldBytes()).toBe(10);
  });

  it('refuses when the held rung is not the one the pass started from', () => {
    const bank = bankOf(['r360']);
    expect(bank.replaceHeld(10, copy('r480'), OPTIONS)).toEqual({
      landed: false,
      reason: 'rung-changed',
    });
    expect(bank.rungOf(10)).toBe('r360');
    expect(bank.heldBytes()).toBe(10);
  });

  it('refuses a replacement at the rung already held', () => {
    const bank = bankOf(['r352']);
    expect(bank.replaceHeld(10, copy('r352'), OPTIONS).reason).toBe('rung-changed');
    expect(bank.heldBytes()).toBe(10);
  });

  it('refuses after clear(), when nothing is held, storing nothing', () => {
    const bank = bankOf(['r352', 'r352']);
    bank.clear();
    expect(bank.replaceHeld(10, copy('r480'), OPTIONS)).toEqual({
      landed: false,
      reason: 'not-held',
    });
    expect(bank.hasSegment(10)).toBe(false);
    expect(bank.heldBytes()).toBe(0);
  });

  it('refuses a seq dropped by dropBehind or dropAfter mid-pass', () => {
    const behind = bankOf(['r352', 'r352']);
    behind.dropBehind(100);
    expect(behind.replaceHeld(10, copy('r480'), OPTIONS).reason).toBe('not-held');
    const after = bankOf(['r352', 'r352']);
    after.dropAfter(40);
    expect(after.replaceHeld(10, copy('r480'), OPTIONS).reason).toBe('not-held');
    expect(after.heldBytes()).toBe(0);
  });

  it('refuses a seq overwritten by a fetch at an asked rung mid-pass', () => {
    const bank = bankOf(['r352', 'r352']);
    bank.putSegment(seg(10, 'r360', 30));
    expect(bank.replaceHeld(10, copy('r480'), OPTIONS).reason).toBe('rung-changed');
    expect(bank.getSegment(10).rung).toBe('r360');
    expect(bank.heldBytes()).toBe(30 + 10);
  });

  it('guards the film second: a seq starting just before notBefore is refused, at it is stored', () => {
    const bank = bankOf(['r352', 'r352']);
    expect(bank.replaceHeld(10, copy('r480'), { ...OPTIONS, notBefore: 40.01 }).reason).toBe(
      'guard',
    );
    expect(bank.rungOf(10)).toBe('r352');
    expect(bank.heldBytes()).toBe(20);
    expect(bank.replaceHeld(10, copy('r480'), { ...OPTIONS, notBefore: 40 }).landed).toBe(true);
  });

  it('allows a seq that starts exactly one epsilon (1 ms) before notBefore', () => {
    const bank = bankOf(['r352', 'r352']);
    expect(bank.replaceHeld(10, copy('r480'), { ...OPTIONS, notBefore: 40 + 1e-3 })).toEqual({
      landed: true,
    });
    expect(bank.rungOf(10)).toBe('r480');
  });
});

describe('replaceHeld: the guard value and atomicity', () => {
  it('refuses when notBefore is not a finite number', () => {
    const bank = bankOf(['r352', 'r352']);
    for (const notBefore of [undefined, NaN, Infinity]) {
      expect(bank.replaceHeld(10, copy('r480'), { fromRung: 'r352', notBefore })).toEqual({
        landed: false,
        reason: 'guard',
      });
    }
    expect(bank.rungOf(10)).toBe('r352');
    expect(bank.heldBytes()).toBe(20);
  });

  it('changes nothing when a call with a valid end cut fails on the start cut', () => {
    const bank = bankOf(['r360', 'r352', 'r360']);
    bank.putBoundary(10, 'r352', new Uint8Array(40).buffer, T);
    const before = bank.heldBytes();
    const result = bank.replaceHeld(11, copy('r480'), {
      ...OPTIONS,
      endCut: cut(15, 'r360'),
    });
    expect(result).toEqual({ landed: false, reason: 'no-start-cut' });
    expect(bank.heldBytes()).toBe(before);
    expect(before).toBe(10 + 10 + 10 + 40);
    expect(bank.rungOf(11)).toBe('r352');
    expect(bank.boundaryRungOf(10)).toBe('r352');
    expect(bank.boundaryRungOf(11)).toBeNull();
  });
});

describe('replaceHeld: the end cut', () => {
  it('stops at a mixed rung (352p run then 360p): keeps the existing 360p boundary copy, drops the old copy', () => {
    const bank = bankOf(['r352', 'r352', 'r360']);
    bank.putBoundary(11, 'r360', new Uint8Array(20).buffer, T);
    expect(bank.heldBytes()).toBe(10 + 10 + 10 + 20);
    bank.replaceHeld(10, copy('r480'), { ...OPTIONS });
    expect(bank.replaceHeld(11, copy('r480'), { ...OPTIONS })).toEqual({
      landed: true,
    });
    expect(bank.boundaryRungOf(11)).toBe('r360');
    expect(bank.getBoundary(11, 'r360').bytes.byteLength).toBe(20);
    expect(bank.getBoundary(11, 'r352')).toBeNull();
    expect(bank.boundaryRungOf(10)).toBeNull();
    expect(bank.heldBytes()).toBe(100 + 100 + 20 + 10);
  });

  it('with no 360p boundary copy and none passed, refuses the swap of the last 352p seq', () => {
    const bank = bankOf(['r352', 'r352', 'r360']);
    bank.replaceHeld(10, copy('r480'), OPTIONS);
    expect(bank.replaceHeld(11, copy('r480'), OPTIONS)).toEqual({
      landed: false,
      reason: 'no-end-cut',
    });
    expect(bank.rungOf(11)).toBe('r352');
    expect(bank.heldBytes()).toBe(100 + 10 + 10 + 10);
  });

  it('commits an end-cut copy passed with the swap as the boundary copy at the next rung', () => {
    const bank = bankOf(['r480', 'r352', 'r360']);
    const result = bank.replaceHeld(11, copy('r480'), {
      ...OPTIONS,
      endCut: cut(15, 'r360'),
    });
    expect(result.landed).toBe(true);
    expect(bank.getBoundary(11, 'r360').bytes.byteLength).toBe(15);
    expect(bank.heldBytes()).toBe(10 + 100 + 15 + 10);
  });

  it('does not keep the caller end-cut buffer', () => {
    const bank = bankOf(['r480', 'r352', 'r360']);
    const end = cut(4, 'r360', 7);
    bank.replaceHeld(11, copy('r480'), { ...OPTIONS, endCut: end });
    new Uint8Array(end.bytes).fill(0);
    expect(new Uint8Array(bank.getBoundary(11, 'r360').bytes)).toEqual(new Uint8Array(4).fill(7));
  });

  it('refuses an end-cut copy at a rung other than the next seq', () => {
    const bank = bankOf(['r480', 'r352', 'r360']);
    const result = bank.replaceHeld(11, copy('r480'), {
      ...OPTIONS,
      endCut: cut(15, 'r240'),
    });
    expect(result.reason).toBe('no-end-cut');
    expect(bank.heldBytes()).toBe(30);
  });

  it('keeps no boundary copy when the next seq is at the target (a 480p patch): no dead bytes', () => {
    const bank = bankOf(['r480', 'r352', 'r480']);
    bank.putBoundary(11, 'r480', new Uint8Array(20).buffer, T);
    expect(bank.heldBytes()).toBe(10 + 10 + 20 + 10);
    expect(bank.replaceHeld(11, copy('r480'), OPTIONS).landed).toBe(true);
    expect(bank.boundaryRungOf(11)).toBeNull();
    expect(bank.heldBytes()).toBe(10 + 100 + 10);
  });

  it('keeps no boundary copy at the end of the held run, and drops the old one', () => {
    const bank = bankOf(['r352']);
    bank.replaceHeld(10, copy('r480'), OPTIONS);
    expect(bank.boundaryRungOf(10)).toBeNull();
    expect(bank.heldBytes()).toBe(100);
  });

  it('answers the end cut wherever the pass stops: the old copy serves the asked rung', () => {
    const bank = bankOf(['r352', 'r352', 'r352']);
    bank.replaceHeld(10, copy('r480'), { ...OPTIONS });
    bank.replaceHeld(11, copy('r480'), { ...OPTIONS });
    // the pass stops here: 12 is still r352, so hls.js re-asks 11 at r352
    expect(new Uint8Array(bank.getBoundary(11, 'r352').bytes)).toEqual(new Uint8Array(10).fill(12));
    expect(bank.boundaryRungOf(10)).toBeNull();
  });
});

describe('replaceHeld: the start cut', () => {
  it('commits the s - 1 copy at the target as its boundary copy with the swap of s (360p before 352p)', () => {
    const bank = bankOf(['r360', 'r352', 'r352']);
    const result = bank.replaceHeld(11, copy('r480'), {
      ...OPTIONS,
      startCut: cut(25, 'r480'),
    });
    expect(result.landed).toBe(true);
    const before = bank.getBoundary(10, 'r480');
    expect(before.bytes.byteLength).toBe(25);
    expect(before.timings).toEqual({ start: 8, first: 9, end: 10 });
    expect(bank.heldBytes()).toBe(10 + 25 + 100 + 10 + 10);
  });

  it('does not keep the caller start-cut buffer', () => {
    const bank = bankOf(['r360', 'r352', 'r352']);
    const start = cut(4, 'r480', 7);
    bank.replaceHeld(11, copy('r480'), { ...OPTIONS, startCut: start });
    new Uint8Array(start.bytes).fill(0);
    expect(new Uint8Array(bank.getBoundary(10, 'r480').bytes)).toEqual(new Uint8Array(4).fill(7));
  });

  it('replaces a boundary copy s - 1 already had, only in the same step as the swap', () => {
    const bank = bankOf(['r360', 'r352']);
    bank.putBoundary(10, 'r352', new Uint8Array(40).buffer, T);
    bank.replaceHeld(11, copy('r480'), { ...OPTIONS, notBefore: 1000, startCut: cut(25, 'r480') });
    expect(bank.boundaryRungOf(10)).toBe('r352');
    bank.replaceHeld(11, copy('r480'), { ...OPTIONS, startCut: cut(25, 'r480') });
    expect(bank.boundaryRungOf(10)).toBe('r480');
    expect(bank.heldBytes()).toBe(10 + 25 + 100);
  });

  it('refuses, changing nothing, when s - 1 is at another rung with no copy at the target and none passed', () => {
    const bank = bankOf(['r360', 'r352']);
    expect(bank.replaceHeld(11, copy('r480'), OPTIONS)).toEqual({
      landed: false,
      reason: 'no-start-cut',
    });
    expect(bank.rungOf(11)).toBe('r352');
    expect(bank.heldBytes()).toBe(20);
  });

  it('needs no start cut when s - 1 already has a boundary copy at the target', () => {
    const bank = bankOf(['r360', 'r352']);
    bank.putBoundary(10, 'r480', new Uint8Array(30).buffer, T);
    expect(bank.replaceHeld(11, copy('r480'), OPTIONS).landed).toBe(true);
    expect(bank.heldBytes()).toBe(10 + 30 + 100);
  });

  it('needs no start cut when s - 1 is at the target, and a stray start cut is not stored', () => {
    const bank = bankOf(['r480', 'r352']);
    const result = bank.replaceHeld(11, copy('r480'), { ...OPTIONS, startCut: cut(25, 'r480') });
    expect(result.landed).toBe(true);
    expect(bank.boundaryRungOf(10)).toBeNull();
    expect(bank.heldBytes()).toBe(10 + 100);
  });

  it('works with nothing held before s', () => {
    const bank = bankOf(['r352']);
    expect(bank.replaceHeld(10, copy('r480'), OPTIONS).landed).toBe(true);
    expect(bank.hasSegment(9)).toBe(false);
  });

  it('drops the boundary copy of s - 1 when both are at the target, landed by this pass', () => {
    const bank = bankOf(['r352', 'r352', 'r352']);
    bank.replaceHeld(10, copy('r480'), OPTIONS);
    expect(bank.boundaryRungOf(10)).toBe('r352');
    bank.replaceHeld(11, copy('r480'), OPTIONS);
    expect(bank.boundaryRungOf(10)).toBeNull();
    expect(bank.heldBytes()).toBe(100 + 100 + 10 + 10);
  });

  it('drops a 352p boundary copy of an s - 1 already at 480p, whoever landed it, and the bytes with it', () => {
    const bank = bankOf(['r480', 'r352']);
    bank.putBoundary(10, 'r352', new Uint8Array(40).buffer, T);
    expect(bank.heldBytes()).toBe(10 + 10 + 40);
    expect(bank.replaceHeld(11, copy('r480'), OPTIONS).landed).toBe(true);
    expect(bank.boundaryRungOf(10)).toBeNull();
    expect(bank.heldBytes()).toBe(10 + 100);
  });

  it('leaves an s - 1 at another rung with a boundary copy at the target alone', () => {
    const bank = bankOf(['r360', 'r352']);
    bank.putBoundary(10, 'r480', new Uint8Array(30).buffer, T);
    bank.replaceHeld(11, copy('r480'), OPTIONS);
    expect(bank.boundaryRungOf(10)).toBe('r480');
  });
});
