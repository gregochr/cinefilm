import { describe, expect, it } from 'vitest';
import { BOOK, LAPTOP } from '../test/fakeFold.js';
import { bookFoldSpan, BOOK_QUERY, LAPTOP_QUERY, postureOf } from './posture.js';

const rect = (x, y, width, height) => ({ x, y, width, height });

describe('postureOf', () => {
  it.each([
    ['two halves side by side', BOOK, 'book'],
    ['the same, right half first', [BOOK[1], BOOK[0]], 'book'],
    ['two halves one above the other', LAPTOP, 'laptop'],
    ['the same, lower half first', [LAPTOP[1], LAPTOP[0]], 'laptop'],
    ['halves that touch', [rect(0, 0, 100, 50), rect(100, 0, 100, 50)], 'book'],
    ['stacked halves that touch', [rect(0, 0, 100, 50), rect(0, 50, 100, 50)], 'laptop'],
    ['an empty list', [], 'flat'],
    ['one rect', [BOOK[0]], 'flat'],
    ['three rects', [...BOOK, rect(700, 0, 100, 867)], 'flat'],
    ['rects that overlap', [rect(0, 0, 100, 50), rect(99, 0, 100, 50)], 'flat'],
    ['rects that meet at a corner', [rect(0, 0, 100, 50), rect(100, 50, 100, 50)], 'flat'],
    ['rects apart both ways', [rect(0, 0, 100, 50), rect(120, 70, 100, 50)], 'flat'],
    [
      'rects meeting at a corner, the right one higher',
      [rect(0, 50, 100, 50), rect(100, 0, 100, 50)],
      'flat',
    ],
    [
      'rects apart both ways, the right one higher',
      [rect(0, 70, 100, 50), rect(120, 0, 100, 50)],
      'flat',
    ],
    ['a rect of no width', [rect(0, 0, 0, 50), rect(10, 0, 100, 50)], 'flat'],
    ['a rect of no height', [rect(0, 0, 100, 0), rect(0, 10, 100, 50)], 'flat'],
    ['a rect with no place', [{ width: 10, height: 10 }, BOOK[1]], 'flat'],
    ['a rect with no top', [{ x: 0, width: 10, height: 10 }, BOOK[1]], 'flat'],
    ['a rect infinitely far across', [rect(0, 0, 100, 50), rect(Infinity, 0, 100, 50)], 'flat'],
    ['a rect infinitely far down', [rect(0, 0, 100, 50), rect(0, Infinity, 100, 50)], 'flat'],
    ['an entry that is nothing', [undefined, BOOK[1]], 'flat'],
    ['something that is not a list', { length: 2 }, 'flat'],
  ])('reads %s', (name, segments, posture) => {
    expect(postureOf({ segments, devicePosture: 'folded' })).toBe(posture);
  });

  it('believes the segments over the media queries', () => {
    expect(postureOf({ segments: LAPTOP, bookQuery: true, laptopQuery: false })).toBe('laptop');
    expect(postureOf({ segments: [], bookQuery: true, laptopQuery: false })).toBe('flat');
  });

  it.each([undefined, null])('asks the media queries where segments are %s', (segments) => {
    expect(postureOf({ segments, bookQuery: true, laptopQuery: false })).toBe('book');
    expect(postureOf({ segments, bookQuery: false, laptopQuery: true })).toBe('laptop');
    expect(postureOf({ segments, bookQuery: false, laptopQuery: false })).toBe('flat');
    expect(postureOf({ segments, bookQuery: true, laptopQuery: true })).toBe('flat');
  });

  it('is flat where a browser says nothing at all', () => {
    expect(postureOf({})).toBe('flat');
  });

  it('is flat when the device says it is open, whatever else is said', () => {
    const devicePosture = 'continuous';
    expect(postureOf({ segments: BOOK, devicePosture })).toBe('flat');
    expect(postureOf({ segments: LAPTOP, devicePosture })).toBe('flat');
    expect(postureOf({ bookQuery: true, devicePosture })).toBe('flat');
  });

  it('asks each direction for two segments', () => {
    expect(BOOK_QUERY).toBe('(horizontal-viewport-segments: 2)');
    expect(LAPTOP_QUERY).toBe('(vertical-viewport-segments: 2)');
  });
});

describe('bookFoldSpan', () => {
  const left = { x: 0, y: 0, width: 322, height: 867 };
  const right = { x: 346, y: 0, width: 323, height: 867 };

  it('runs from the left segment’s end to the right one’s start, whichever is listed first', () => {
    expect(bookFoldSpan([left, right], 669)).toEqual({ start: 322, end: 346 });
    expect(bookFoldSpan([right, left], 669)).toEqual({ start: 322, end: 346 });
  });

  it('is the middle of the window where the segments say no book', () => {
    const top = { x: 0, y: 0, width: 669, height: 421 };
    const bottom = { x: 0, y: 445, width: 669, height: 422 };
    for (const segments of [undefined, [], [left], [top, bottom]]) {
      expect(bookFoldSpan(segments, 800)).toEqual({ start: 400, end: 400 });
    }
  });
});
