import { describe, expect, it } from 'vitest';
import { BANK_LIMIT_BYTES, KEEP_BEHIND_S, createSegmentBank } from './segmentBank.js';

const TIMINGS = { start: 100, first: 140, end: 300 };

// Segment `seq` is 4 s long: seq 0 is film 0-4 s, seq 1 is 4-8 s.
function seg(seq, { rung = 'r480', size = 10, start = seq * 4, end = start + 4 } = {}) {
  return {
    seq,
    rung,
    start,
    end,
    bytes: new Uint8Array(size).fill(seq + 1).buffer,
    timings: TIMINGS,
  };
}

function bankWith(seqs, options) {
  const bank = createSegmentBank(options);
  for (const s of seqs) bank.putSegment(seg(s));
  return bank;
}

const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);

describe('the bank store (decisions 1 and 9)', () => {
  it('limits the bank to 600 MB and keeps 30 s behind', () => {
    expect(BANK_LIMIT_BYTES).toBe(629_145_600);
    expect(KEEP_BEHIND_S).toBe(30);
  });

  it('holds one copy per sequence number, with its rung, film times, bytes and timings', () => {
    const bank = bankWith([3]);
    const held = bank.getSegment(3);
    expect(held.seq).toBe(3);
    expect(held.rung).toBe('r480');
    expect(held.start).toBe(12);
    expect(held.end).toBe(16);
    expect(new Uint8Array(held.bytes)).toEqual(new Uint8Array(10).fill(4));
    expect(held.timings).toEqual({ start: 100, first: 140, end: 300 });
    expect(bank.hasSegment(3)).toBe(true);
    expect(bank.hasSegment(4)).toBe(false);
    expect(bank.rungOf(3)).toBe('r480');
    expect(bank.rungOf(4)).toBeNull();
    expect(bank.getSegment(4)).toBeNull();
    expect(bank.heldBytes()).toBe(10);
  });

  it('says whether anything is held above a sequence number', () => {
    const bank = createSegmentBank();
    expect(bank.hasSegmentAbove(0)).toBe(false);
    bank.putSegment(seg(5));
    expect(bank.hasSegmentAbove(4)).toBe(true);
    expect(bank.hasSegmentAbove(5)).toBe(false);
  });

  it('replaces a copy on a later put of the same number and recounts the bytes', () => {
    const bank = bankWith([5]);
    bank.putSegment(seg(5, { rung: 'r240', size: 25 }));
    expect(bank.getSegment(5).rung).toBe('r240');
    expect(bank.getSegment(5).bytes.byteLength).toBe(25);
    expect(bank.heldBytes()).toBe(25);
    bank.putSegment(seg(5, { rung: 'r360', size: 4 }));
    expect(bank.heldBytes()).toBe(4);
  });

  it('hands out a fresh copy each time, never the stored buffer, unaffected by a transfer', () => {
    const bank = bankWith([0]);
    const first = bank.getSegment(0);
    structuredClone(first.bytes, { transfer: [first.bytes] });
    expect(first.bytes.byteLength).toBe(0);
    const second = bank.getSegment(0);
    expect(second.bytes.byteLength).toBe(10);
    expect(new Uint8Array(second.bytes)).toEqual(new Uint8Array(10).fill(1));
    expect(bank.getSegment(0).bytes).not.toBe(second.bytes);
    second.timings.end = 0;
    expect(bank.getSegment(0).timings.end).toBe(300);
    expect(bank.heldBytes()).toBe(10);
  });

  it('owns its bytes: detaching the original buffer changes nothing held, and dropping releases the limit', () => {
    const bank = createSegmentBank({ limitBytes: 10 });
    const original = new Uint8Array(10).fill(7).buffer;
    bank.putSegment({ seq: 0, rung: 'r480', start: 0, end: 4, bytes: original, timings: TIMINGS });
    structuredClone(original, { transfer: [original] });
    expect(original.byteLength).toBe(0);
    expect(bank.heldBytes()).toBe(10);
    expect(bank.atLimit()).toBe(true);
    expect(new Uint8Array(bank.getSegment(0).bytes)).toEqual(new Uint8Array(10).fill(7));
    bank.dropBehind(50);
    expect(bank.heldBytes()).toBe(0);
    expect(bank.atLimit()).toBe(false);
  });

  it('holds playlists: held, missing, and all of a list of rungs', () => {
    const bank = createSegmentBank();
    expect(bank.getPlaylist('r240')).toBeNull();
    expect(bank.allPlaylistsHeld(['r240', 'r360'])).toBe(false);
    bank.putPlaylist('r240', '#EXTM3U a');
    expect(bank.allPlaylistsHeld(['r240', 'r360'])).toBe(false);
    bank.putPlaylist('r360', '#EXTM3U b');
    expect(bank.getPlaylist('r240')).toBe('#EXTM3U a');
    expect(bank.allPlaylistsHeld(['r240', 'r360'])).toBe(true);
    expect(bank.allPlaylistsHeld([])).toBe(true);
  });

  describe('the limit', () => {
    it('stops the front at the limit, accepts a put over it, and releases it when film is dropped', () => {
      const bank = createSegmentBank({ limitBytes: 25 });
      bank.putSegment(seg(0));
      bank.putSegment(seg(1));
      expect(bank.atLimit()).toBe(false);
      bank.putSegment(seg(2, { size: 15 }));
      expect(bank.heldBytes()).toBe(35);
      expect(bank.atLimit()).toBe(true);
      expect(bank.hasSegment(2)).toBe(true);
      bank.dropBehind(41);
      expect(bank.heldBytes()).toBe(15);
      bank.dropBehind(43);
      expect(bank.heldBytes()).toBe(0);
      expect(bank.atLimit()).toBe(false);
    });

    it('is at the limit exactly at limitBytes and not one byte under', () => {
      const bank = createSegmentBank({ limitBytes: 20 });
      bank.putSegment(seg(0, { size: 19 }));
      expect(bank.atLimit()).toBe(false);
      bank.putSegment(seg(1, { size: 1 }));
      expect(bank.atLimit()).toBe(true);
    });

    it('is released when a smaller copy replaces a larger one', () => {
      const bank = createSegmentBank({ limitBytes: 20 });
      bank.putSegment(seg(0, { size: 30 }));
      expect(bank.atLimit()).toBe(true);
      bank.putSegment(seg(0, { size: 5 }));
      expect(bank.atLimit()).toBe(false);
    });
  });

  describe('dropping behind the playhead (decision 9)', () => {
    it('keeps a segment ending exactly 30 s before the playhead and drops one just over', () => {
      const bank = bankWith(range(0, 12));
      bank.dropBehind(34);
      expect(bank.hasSegment(0)).toBe(true);
      bank.dropBehind(34.01);
      expect(bank.hasSegment(0)).toBe(false);
      expect(bank.hasSegment(1)).toBe(true);
      expect(bank.heldBytes()).toBe(110);
    });
  });

  describe('seeking', () => {
    it('forward inside what is held drops what ends more than 30 s before the target and keeps the rest', () => {
      const bank = bankWith(range(0, 20));
      expect(bank.seek(50)).toBe('inside');
      // segment 4 ends at 20 s, exactly 30 s before 50: kept; segment 3 ends at 16 s: dropped.
      expect(range(0, 20).filter((n) => bank.hasSegment(n))).toEqual(range(4, 20));
    });

    it('back keeps everything held ahead and drops nothing', () => {
      const bank = bankWith(range(10, 20));
      expect(bank.seek(5)).toBe('inside');
      expect(bank.heldBytes()).toBe(100);
      expect(range(10, 20).every((n) => bank.hasSegment(n))).toBe(true);
    });

    it('beyond what is held says so and leaves it to the caller to clear', () => {
      const bank = bankWith(range(0, 5));
      expect(bank.seek(19.99)).toBe('inside');
      expect(bank.seek(20)).toBe('beyond');
      expect(bank.seek(500)).toBe('beyond');
      expect(bank.heldBytes()).toBe(50);
      bank.clear();
      expect(bank.heldBytes()).toBe(0);
      expect(bank.hasSegment(0)).toBe(false);
    });

    it('is beyond when nothing is held', () => {
      expect(createSegmentBank().seek(0)).toBe('beyond');
    });
  });

  describe('covers (decision 2)', () => {
    it('is true when held segments run without a gap from 30 s behind the playhead to the buffered end', () => {
      const bank = bankWith(range(5, 12));
      // playhead 50 -> from 20 s (start of seq 5); buffered end 48 = end of seq 11.
      expect(bank.covers(50, 48)).toBe(true);
      expect(bank.covers(50, 40)).toBe(true);
    });

    it('is false with a gap in the middle', () => {
      const bank = bankWith([5, 6, 8, 9, 10, 11]);
      expect(bank.covers(50, 48)).toBe(false);
      expect(bank.covers(50, 28)).toBe(true);
    });

    it('is false when the start is not held or the end is past what is held', () => {
      const bank = bankWith(range(6, 12));
      expect(bank.covers(50, 48)).toBe(false);
      expect(bankWith(range(5, 12)).covers(50, 48.5)).toBe(false);
    });

    it('clamps the start at 0 for a playhead under 30 s', () => {
      const bank = bankWith(range(0, 4));
      expect(bank.covers(10, 16)).toBe(true);
      expect(bankWith(range(1, 4)).covers(10, 16)).toBe(false);
    });

    it('is true with the buffered end exactly at a segment boundary', () => {
      const bank = bankWith(range(0, 4));
      expect(bank.covers(0, 16)).toBe(true);
      expect(bank.covers(0, 16.01)).toBe(false);
    });

    it('is false when nothing is held', () => {
      expect(createSegmentBank().covers(0, 0)).toBe(false);
    });
  });

  describe('the front and film ahead', () => {
    it('gives the first number after the contiguous held run holding a position', () => {
      const bank = bankWith([2, 3, 4, 7, 8]);
      expect(bank.nextAfterRun(8)).toBe(5);
      expect(bank.nextAfterRun(17)).toBe(5);
      expect(bank.nextAfterRun(30)).toBe(9);
    });

    it('gives null for a position not held, and a segment end belongs to the next segment', () => {
      const bank = bankWith([2, 3]);
      expect(bank.nextAfterRun(7.99)).toBeNull();
      expect(bank.nextAfterRun(8)).toBe(4);
      expect(bank.nextAfterRun(16)).toBeNull();
    });

    it('gives the rung of the segment holding a position, and null when none does', () => {
      const bank = createSegmentBank();
      bank.putSegment(seg(2, { rung: 'r240' }));
      bank.putSegment(seg(3, { rung: 'r360' }));
      expect([bank.rungAt(8), bank.rungAt(12)]).toEqual(['r240', 'r360']); // an end is the next start
      expect([bank.rungAt(16), bank.rungAt(7.9)]).toEqual([null, null]);
    });

    it('counts film ahead held up to the end of the run, and 0 when not held', () => {
      const bank = bankWith([2, 3, 4, 7]);
      expect(bank.filmAheadHeld(10)).toBe(10);
      expect(bank.filmAheadHeld(8)).toBe(12);
      expect(bank.filmAheadHeld(22)).toBe(0);
      expect(bank.filmAheadHeld(30)).toBe(2);
    });

    it('follows sequence numbers across segments of unequal length', () => {
      const bank = createSegmentBank();
      bank.putSegment(seg(0, { start: 0, end: 4.004 }));
      bank.putSegment(seg(1, { start: 4.004, end: 16.01 }));
      expect(bank.nextAfterRun(1)).toBe(2);
      expect(bank.filmAheadHeld(1)).toBeCloseTo(15.01, 6);
      expect(bank.covers(0, 16.01)).toBe(true);
    });
  });
});

describe('the segment bank: boundary copies', () => {
  const timings = { start: 1, first: 2, end: 3 };
  const bytes = (n) => new Uint8Array(n).fill(9).buffer;
  const put = (bank, seq, rung = 'r240', size = 10) =>
    bank.putSegment({ seq, rung, start: seq * 4, end: seq * 4 + 4, bytes: bytes(size), timings });

  it('holds one copy at a second rung, a fresh copy each time, counted in the held bytes', () => {
    const bank = createSegmentBank();
    put(bank, 3);
    bank.putBoundary(3, 'r360', bytes(7), timings);
    expect(bank.heldBytes()).toBe(17);
    expect(bank.boundaryRungOf(3)).toBe('r360');
    const copy = bank.getBoundary(3, 'r360');
    expect(copy).toMatchObject({ seq: 3, rung: 'r360', start: 12, end: 16, timings });
    expect(copy.bytes.byteLength).toBe(7);
    expect(copy.bytes).not.toBe(bank.getBoundary(3, 'r360').bytes);
    expect(bank.getBoundary(3, 'r480')).toBeNull();
    expect(bank.getSegment(3).rung).toBe('r240'); // the held copy is untouched
    bank.putBoundary(3, 'r480', bytes(5), timings); // a later one replaces it
    expect(bank.heldBytes()).toBe(15);
    expect(bank.getBoundary(3, 'r360')).toBeNull();
  });

  it('ignores a copy for a segment not held or held at that rung', () => {
    const bank = createSegmentBank();
    bank.putBoundary(3, 'r360', bytes(7), timings);
    put(bank, 3);
    bank.putBoundary(3, 'r240', bytes(7), timings);
    expect(bank.heldBytes()).toBe(10);
    expect(bank.boundaryRungOf(3)).toBeNull();
  });

  it('is dropped with its segment: dropBehind, a replacement and a clear', () => {
    const bank = createSegmentBank();
    for (const n of [0, 1, 20, 21]) {
      put(bank, n);
      bank.putBoundary(n, 'r360', bytes(4), timings);
    }
    expect(bank.heldBytes()).toBe(56);
    bank.dropBehind(100); // 0 and 1 end 90+ s before
    expect(bank.heldBytes()).toBe(28);
    put(bank, 20, 'r360'); // a new copy of the segment drops its old boundary copy
    expect(bank.heldBytes()).toBe(24);
    expect(bank.boundaryRungOf(20)).toBeNull();
    bank.clear();
    expect(bank.heldBytes()).toBe(0);
  });
});

describe('dropAfter and unheldEnd (buffer-curve-plan.md, decision 6)', () => {
  it('drops each segment that starts at or after the time, with its boundary copy, and keeps the one straddling it', () => {
    const bank = bankWith(range(0, 6)); // film 0 to 24 s
    bank.putBoundary(5, 'r360', new ArrayBuffer(4), TIMINGS);
    bank.putBoundary(1, 'r360', new ArrayBuffer(4), TIMINGS);
    bank.dropAfter(14); // seg 3 (12 to 16) straddles it: kept; seg 4 starts at 16: dropped
    expect(range(0, 6).filter((n) => bank.hasSegment(n))).toEqual([0, 1, 2, 3]);
    expect(bank.heldBytes()).toBe(44); // four segments of 10 and the copy of 1
    expect(bank.boundaryRungOf(1)).toBe('r360');
    bank.dropAfter(12); // exactly at a start: that segment goes too
    expect(range(0, 6).filter((n) => bank.hasSegment(n))).toEqual([0, 1, 2]);
    bank.dropAfter(0);
    expect(bank.heldBytes()).toBe(0);
    bank.dropAfter(0); // nothing held: nothing happens
    expect(bank.heldBytes()).toBe(0);
  });

  it('puts the end of the last unheld film at `to` when the film just before it is not held', () => {
    const bank = bankWith([0, 1, 2]); // 0 to 12 s
    expect(bank.unheldEnd(0, 20)).toBe(20); // nothing holds 20
    expect(bank.unheldEnd(0, 40)).toBe(40);
    expect(createSegmentBank().unheldEnd(5, 30)).toBe(30);
  });

  it('puts it at the start of the held run that reaches `to`, or at `from` when held film covers all of it', () => {
    const bank = bankWith([5, 6, 7, 9, 10]); // 20 to 32 s, then 36 to 44 s
    expect(bank.unheldEnd(0, 44)).toBe(36); // 9 and 10 hold the end, a gap before them
    expect(bank.unheldEnd(0, 32)).toBe(20); // the run 5 to 7 reaches 32, with nothing held before it
    expect(bank.unheldEnd(24, 32)).toBe(24); // from inside the run: all of it is held
    expect(bank.unheldEnd(20, 32)).toBe(20); // from the run's own start
    expect(bank.unheldEnd(0, 20)).toBe(20); // 20 is the run's start: the film just before is not held
  });

  it('stops at a gap between two held runs, and treats edges within a millisecond as one', () => {
    const bank = createSegmentBank();
    bank.putSegment(seg(0, { start: 0, end: 4 }));
    bank.putSegment(seg(1, { start: 4.0005, end: 8 })); // joins within the edge tolerance
    bank.putSegment(seg(2, { start: 9, end: 13 })); // a 1 s hole before it
    expect(bank.unheldEnd(0, 8)).toBe(0);
    expect(bank.unheldEnd(0, 13)).toBe(9);
  });
});

describe('edges within a millisecond are the same edge (playlist times are summed floats)', () => {
  const MS = 1e-3;

  it('lets a segment starting a millisecond after a position hold it, and one ending a millisecond before it not', () => {
    const late = createSegmentBank();
    late.putSegment(seg(0, { start: MS, end: 4 }));
    expect(late.rungAt(0)).toBe('r480');
    const ended = createSegmentBank();
    ended.putSegment(seg(0, { start: 0, end: 4 }));
    expect(ended.rungAt(4 - MS)).toBeNull();
    expect(ended.rungAt(4 - 2 * MS)).toBe('r480');
  });

  it('keeps a segment that ends a millisecond past the 30 s it keeps behind, and drops one beyond that', () => {
    const bank = createSegmentBank();
    bank.putSegment(seg(0, { start: 0, end: 40 - KEEP_BEHIND_S - MS }));
    bank.dropBehind(40);
    expect(bank.hasSegment(0)).toBe(true);
    bank.dropBehind(40 + 2 * MS);
    expect(bank.hasSegment(0)).toBe(false);
  });

  it('says a seek to a millisecond short of the end of everything held is beyond it', () => {
    const bank = bankWith(range(0, 5));
    expect(bank.seek(20 - MS)).toBe('beyond');
    expect(bank.seek(20 - 2 * MS)).toBe('inside');
  });

  it('drops a segment starting a millisecond before the release time along with those after it', () => {
    const bank = bankWith(range(0, 3));
    bank.dropAfter(MS);
    expect(bank.hasSegment(0)).toBe(false);
    expect(bank.hasSegment(1)).toBe(false);
  });

  it('copies the bytes of a boundary copy on the way in, so a detached original changes nothing', () => {
    const bank = bankWith([3]);
    const original = new Uint8Array(7).fill(5).buffer;
    bank.putBoundary(3, 'r360', original, TIMINGS);
    structuredClone(original, { transfer: [original] });
    const held = bank.getBoundary(3, 'r360');
    expect(new Uint8Array(held.bytes)).toEqual(new Uint8Array(7).fill(5));
  });

  it('says a segment that is not held has no boundary copy', () => {
    expect(createSegmentBank().boundaryRungOf(9)).toBeNull();
  });

  it('measures unheld film from a position a millisecond either side of a segment edge', () => {
    const afterTo = createSegmentBank();
    afterTo.putSegment(seg(5, { start: 20 + MS / 2, end: 24 }));
    expect(afterTo.unheldEnd(0, 20)).toBe(20); // starts after `to`: nothing holds the film before it

    const atTo = createSegmentBank();
    atTo.putSegment(seg(0, { start: 0, end: 4 }));
    expect(atTo.unheldEnd(0, MS)).toBe(MS); // a segment starting within a millisecond of `to` does not hold it: the result is `to`

    const endsPast = createSegmentBank();
    endsPast.putSegment(seg(0, { start: 0, end: 4 }));
    expect(endsPast.unheldEnd(0, 4 + MS)).toBe(0); // ends a millisecond before `to`: still the film before it

    const fromEdge = createSegmentBank();
    fromEdge.putSegment(seg(0, { start: MS, end: 4 }));
    expect(fromEdge.unheldEnd(0, 4)).toBe(0); // starts a millisecond after `from`: held from `from`
    const nearFrom = createSegmentBank();
    nearFrom.putSegment(seg(0, { start: MS / 2, end: 4 }));
    expect(nearFrom.unheldEnd(0, 4)).toBe(0);

    const joined = createSegmentBank();
    joined.putSegment(seg(0, { start: 0, end: 4 }));
    joined.putSegment(seg(1, { start: 4 + MS, end: 8 }));
    expect(joined.unheldEnd(0, 8)).toBe(0); // a millisecond between two segments is no gap
  });

  it('covers up to a buffered end a millisecond past the last held segment', () => {
    const bank = bankWith(range(0, 4));
    expect(bank.covers(0, 16 + MS)).toBe(true);
  });
});

describe('isHeld and cutsAnswered (short-buffer-plan.md, decision 3)', () => {
  const timings = { start: 1, first: 2, end: 3 };
  const bytes = new ArrayBuffer(4);
  const put = (bank, seq, rung) =>
    bank.putSegment({ seq, rung, start: seq * 4, end: seq * 4 + 4, bytes, timings });
  // Segments 0 to 9 at 480p, except 5 and 6 at 360p: the cuts are after 4 and after 6.
  const held = () => {
    const bank = createSegmentBank();
    for (let seq = 0; seq < 10; seq += 1) put(bank, seq, seq === 5 || seq === 6 ? '360p' : '480p');
    return bank;
  };

  it('is true with no cut in the range', () => {
    const bank = createSegmentBank();
    for (let seq = 0; seq < 10; seq += 1) put(bank, seq, '480p');
    expect(bank.cutsAnswered(0, 40)).toBe(true);
  });

  it('is false while a cut in the range has no boundary copy at the next rung', () => {
    const bank = held();
    expect(bank.cutsAnswered(0, 40)).toBe(false);
    bank.putBoundary(4, '360p', bytes, timings); // the first cut only
    expect(bank.cutsAnswered(0, 40)).toBe(false);
    bank.putBoundary(6, '480p', bytes, timings);
    expect(bank.cutsAnswered(0, 40)).toBe(true);
  });

  it('does not take a boundary copy at another rung as the answer', () => {
    const bank = held();
    bank.putBoundary(4, '240p', bytes, timings);
    bank.putBoundary(6, '480p', bytes, timings);
    expect(bank.cutsAnswered(0, 40)).toBe(false);
  });

  it('counts the cut at `from` itself: the segment ending there is asked again at the new rung', () => {
    const bank = held(); // segment 4 ends at 20 and the next one is at another rung
    expect(bank.cutsAnswered(20, 40)).toBe(false); // segment 4's copy is missing (and segment 6's)
    bank.putBoundary(6, '480p', bytes, timings);
    expect(bank.cutsAnswered(20, 40)).toBe(false); // segment 4's copy is still missing
    bank.putBoundary(4, '360p', bytes, timings);
    expect(bank.cutsAnswered(20, 40)).toBe(true);
  });

  it('ignores a cut in a segment that ends before `from` and one that starts at or after `to`', () => {
    const bank = held(); // segment 4 ends at 20, segment 6 starts at 24
    bank.putBoundary(4, '360p', bytes, timings);
    expect(bank.cutsAnswered(20.5, 40)).toBe(false); // segment 6's cut counts
    expect(bank.cutsAnswered(20.5, 24)).toBe(true); // segment 4 ended before `from`; segment 6 starts at `to`
    expect(bank.cutsAnswered(19.5, 24)).toBe(true); // segment 4 counts and has its copy
    expect(held().cutsAnswered(19.5, 24)).toBe(false);
  });

  it('isHeld is true only inside a held segment', () => {
    const bank = createSegmentBank();
    put(bank, 1, '480p'); // 4 to 8
    put(bank, 3, '480p'); // 12 to 16
    expect([3.9, 4, 7.9, 8, 10, 12, 15.9, 16].map((t) => bank.isHeld(t))).toEqual([
      false,
      true,
      true,
      false,
      false,
      true,
      true,
      false,
    ]);
  });

  it('counts a segment with no next one held as answerable', () => {
    const bank = createSegmentBank();
    put(bank, 0, '480p');
    put(bank, 2, '360p');
    expect(bank.cutsAnswered(0, 40)).toBe(true);
  });
});
