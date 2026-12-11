import { describe, expect, it } from 'vitest';
import { deleteFailure, groupViewings } from './playbackViewings.js';

const row = (playbackId, startedAt, viewingId) => ({
  playbackId,
  startedAt,
  ...(viewingId === undefined ? {} : { viewingId }),
});

describe('groupViewings', () => {
  it('makes a viewing of every row that has no viewingId of its own kind', () => {
    const rows = [row('a', '2026-11-14T10:00:00Z'), row('b', '2026-11-13T10:00:00Z', 'b')];
    expect(groupViewings(rows).map((v) => [v.id, v.parts.length, v.newest.playbackId])).toEqual([
      ['a', 1, 'a'],
      ['b', 1, 'b'],
    ]);
  });

  it('joins rows that share a viewingId, oldest part first, the newest part leading the row', () => {
    const rows = [
      row('p2', '2026-11-14T11:00:00Z', 'p1'),
      row('x', '2026-11-14T09:00:00Z', 'x'),
      row('p1', '2026-11-14T10:00:00Z', 'p1'),
    ];
    const viewings = groupViewings(rows);
    expect(viewings.map((v) => v.id)).toEqual(['p1', 'x']);
    expect(viewings[0].parts.map((p) => p.playbackId)).toEqual(['p1', 'p2']);
    expect(viewings[0].newest.playbackId).toBe('p2');
  });

  it('keeps a viewing where its first listed row is, also when an older part comes later in the list', () => {
    const rows = [
      row('p3', '2026-11-14T12:00:00Z', 'p1'),
      row('y', '2026-11-14T11:00:00Z', 'y'),
      row('p1', '2026-11-14T10:00:00Z', 'p1'),
    ];
    expect(groupViewings(rows).map((v) => v.id)).toEqual(['p1', 'y']);
  });

  it('breaks a tie of start times by keeping the later-listed part first', () => {
    const rows = [row('q', '2026-11-14T10:00:00Z', 'v'), row('r', '2026-11-14T10:00:00Z', 'v')];
    expect(groupViewings(rows)[0].parts.map((p) => p.playbackId)).toEqual(['r', 'q']);
  });

  it('reads a start time it cannot parse as the oldest, and does not change the rows', () => {
    const rows = [row('a', '2026-11-14T10:00:00Z', 'v'), row('b', 'nonsense', 'v')];
    const copy = structuredClone(rows);
    expect(groupViewings(rows)[0].parts.map((p) => p.playbackId)).toEqual(['b', 'a']);
    expect(rows).toEqual(copy);
  });

  it('answers no viewings for no rows', () => {
    expect(groupViewings([])).toEqual([]);
  });
});

describe('deleteFailure', () => {
  it.each([
    [401, 'signin'],
    [404, 'gone'],
    [409, 'stillPlaying'],
    [500, 'failed'],
  ])('reads a %s as %s', (status, kind) => {
    expect(deleteFailure({ status })).toEqual({ kind });
  });

  it('reads a lost connection, or no error at all, as a plain failure', () => {
    expect(deleteFailure(new TypeError('offline'))).toEqual({ kind: 'failed' });
    expect(deleteFailure(undefined)).toEqual({ kind: 'failed' });
  });
});
