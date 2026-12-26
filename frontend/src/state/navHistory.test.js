import { describe, expect, it } from 'vitest';
import {
  EMPTY_HISTORY,
  currentEntry,
  filmIsBehind,
  isPlayerPath,
  isSearchResults,
  nameEntry,
  previousEntry,
  recordMove,
  startHistory,
} from './navHistory.js';

const move = (type, key, address) => {
  const [pathname, query] = address.split('?');
  return { type, key, pathname, search: query ? `?${query}` : '' };
};

/** A history after the moves given, each `[type, key, address]`. */
const after = (...moves) =>
  moves.reduce((history, m) => recordMove(history, move(...m)), EMPTY_HISTORY);

const paths = (history) => history.entries.map((e) => `${e.pathname}${e.search}`);

describe('recording moves', () => {
  const browsed = () =>
    after(['POP', 'a', '/'], ['PUSH', 'b', '/films/1'], ['PUSH', 'c', '/people/2']);

  it('starts with the first entry, whatever the move', () => {
    expect(paths(after(['POP', 'default', '/films/1']))).toEqual(['/films/1']);
  });

  it('PUSH drops what was ahead and adds', () => {
    const back = recordMove(browsed(), move('POP', 'a', '/'));
    const pushed = recordMove(back, move('PUSH', 'd', '/library'));
    expect(paths(pushed)).toEqual(['/', '/library']);
    expect(pushed.index).toBe(1);
  });

  it('REPLACE swaps the entry on screen and keeps what is ahead', () => {
    const back = recordMove(browsed(), move('POP', 'b', '/films/1'));
    const replaced = recordMove(back, move('REPLACE', 'd', '/films/3'));
    expect(paths(replaced)).toEqual(['/', '/films/3', '/people/2']);
    expect(replaced.index).toBe(1);
  });

  it('POP moves to a known entry, forward again included', () => {
    const back = recordMove(browsed(), move('POP', 'a', '/'));
    expect(back.index).toBe(0);
    expect(currentEntry(recordMove(back, move('POP', 'c', '/people/2'))).key).toBe('c');
  });

  it('POP to an unknown key starts afresh', () => {
    expect(paths(recordMove(browsed(), move('POP', 'z', '/films/9')))).toEqual(['/films/9']);
  });

  it('does not take a known key on another path for that entry', () => {
    const history = after(['POP', 'default', '/'], ['PUSH', 'b', '/library']);
    expect(paths(recordMove(history, move('POP', 'default', '/films/4')))).toEqual(['/films/4']);
  });

  it.each(['PUSH', 'REPLACE', 'POP'])('the same %s twice changes nothing', (type) => {
    const once = recordMove(browsed(), move(type, 'd', '/films/5'));
    expect(recordMove(once, move(type, 'd', '/films/5'))).toBe(once);
  });

  it('keeps the name through a REPLACE that keeps the path, and drops it otherwise', () => {
    const named = nameEntry(after(['POP', 'a', '/people/2']), 'a', 'Al Pacino');
    const same = recordMove(named, move('REPLACE', 'b', '/people/2?search=1'));
    expect(currentEntry(same).label).toBe('Al Pacino');
    expect(same.entries).toHaveLength(1);
    const other = recordMove(same, move('REPLACE', 'c', '/people/3'));
    expect(currentEntry(other).label).toBeUndefined();
  });

  it('a new start holds only the entry given', () => {
    expect(paths(startHistory({ key: 'k', pathname: '/library', search: '?q=a' }))).toEqual([
      '/library?q=a',
    ]);
  });

  it('naming an unknown entry, or with the name it has, changes nothing', () => {
    const history = nameEntry(browsed(), 'c', 'Al Pacino');
    expect(nameEntry(history, 'zz', 'x')).toBe(history);
    expect(nameEntry(history, 'c', 'Al Pacino')).toBe(history);
    expect(history.entries[2].label).toBe('Al Pacino');
  });
});

describe('the previous screen', () => {
  const prev = (...addresses) => {
    const found = previousEntry(
      after(...addresses.map((a, i) => [i === 0 ? 'POP' : 'PUSH', `k${i}`, a])),
    );
    return found && [`${found.entry.pathname}${found.entry.search}`, found.steps];
  };

  it.each([
    [[], null],
    [['/'], null],
    [
      ['/', '/films/1'],
      ['/', 1],
    ],
    [
      ['/', '/films/1', '/films/1/play?edition=1', '/films/2'],
      ['/films/1', 2],
    ],
    // Never the player.
    [
      ['/', '/films/1/play', '/films/2'],
      ['/', 2],
    ],
    // Not the screen already shown: the sheet's `search=1` is the screen under it.
    [
      ['/', '/films/1', '/films/1?search=1'],
      ['/', 2],
    ],
    // The Library with a search and without one are two screens; two searches are one.
    [
      ['/library', '/library?q=heat'],
      ['/library', 1],
    ],
    [
      ['/', '/library?q=a', '/library?q=b'],
      ['/', 2],
    ],
    [
      ['/library?q=a', '/library'],
      ['/library?q=a', 1],
    ],
  ])('after %j is %j', (addresses, expected) => {
    expect(prev(...addresses)).toEqual(expected);
  });
});

describe('what a path is', () => {
  it.each([
    ['/films/1/play', true],
    ['/Films/1/Play/', true],
    ['/films/1', false],
  ])('%s is the player: %s', (path, expected) => {
    expect(isPlayerPath(path)).toBe(expected);
  });

  it.each([
    ['/library', '?q=heat', true],
    ['/library/', '?q=heat', true],
    ['/library', '?q=%20', false],
    ['/library', '?genre=crime', false],
    ['/library/collections', '?q=a', false],
  ])('%s%s is search results: %s', (pathname, search, expected) => {
    expect(isSearchResults({ pathname, search })).toBe(expected);
  });
});

describe('leaving the player', () => {
  const player = (...before) =>
    after(...before.map((a, i) => [i === 0 ? 'POP' : 'PUSH', `k${i}`, a]), [
      before.length ? 'PUSH' : 'POP',
      'p',
      '/films/1/play',
    ]);

  it.each([
    [['/', '/films/1'], true],
    [['/films/1'], true],
    [['/'], false],
    [['/films/2'], false],
    [['/films/1', '/'], false],
    [[], false],
  ])('with %j before it, the film page is behind: %s', (before, expected) => {
    expect(filmIsBehind(player(...before), 1)).toBe(expected);
  });

  it('is false with no history at all', () => {
    expect(filmIsBehind(undefined, 1)).toBe(false);
  });
});
