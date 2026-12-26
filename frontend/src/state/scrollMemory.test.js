import { describe, expect, it } from 'vitest';
import {
  arriveByLoad,
  arriveByMove,
  forget,
  holderOf,
  isTheirs,
  parseStored,
  recall,
  remember,
  SCROLL_CAP,
} from './scrollMemory.js';

const at = (key, address) => {
  const [pathname, search] = address.split('?');
  return { key, pathname, search: search ? `?${search}` : '' };
};
const saved = (key, pathname, y) => ({ key, pathname, y });

describe('the positions', () => {
  it('are recalled only on the path they were saved on', () => {
    const list = remember([], 'a', '/library/', 300);
    expect(list).toEqual([saved('a', '/library', 300)]);
    expect(recall(list, 'a', '/library')).toBe(300);
    expect(recall(list, 'a', '/library/')).toBe(300);
    expect(recall(list, 'a', '/films/1')).toBeNull();
    expect(recall(list, 'b', '/library')).toBeNull();
    expect(forget(list, 'a')).toEqual([]);
  });

  it('keeps one for each entry, and drops the longest unused past the cap', () => {
    let list = [];
    for (let i = 0; i < SCROLL_CAP; i += 1) list = remember(list, `k${i}`, '/', i);
    list = remember(list, 'k0', '/', 9);
    expect(list).toHaveLength(SCROLL_CAP);
    list = remember(list, 'new', '/', 1);
    expect(list).toHaveLength(SCROLL_CAP);
    expect(recall(list, 'k0', '/')).toBe(9);
    expect(recall(list, 'k1', '/')).toBeNull();
    expect(recall(list, 'new', '/')).toBe(1);
  });

  it.each([
    ['nothing stored', null],
    ['not JSON', '{'],
    ['no list', '{"holder":"OWNER:o"}'],
    ['a list alone', '[]'],
  ])('reads %s as none', (_, text) => {
    expect(parseStored(text)).toEqual({ holder: null, positions: [] });
  });

  it('leaves out what is not a position, and what is past the cap', () => {
    const good = saved('a', '/', 5);
    const bad = [
      null,
      4,
      { key: 1, pathname: '/', y: 1 },
      { key: 'a', y: 1 },
      saved('b', '/', '9'),
    ];
    const stored = (positions, holder) => parseStored(JSON.stringify({ holder, positions }));
    expect(stored([...bad, good], 7)).toEqual({ holder: null, positions: [good] });
    const many = Array.from({ length: SCROLL_CAP + 3 }, (_, i) => saved(`k${i}`, '/', i));
    expect(stored(many, 'OWNER:o')).toEqual({ holder: 'OWNER:o', positions: many.slice(3) });
  });

  it('are one person’s, by role and name', () => {
    const owner = { name: 'o', role: 'OWNER' };
    const viewer = { name: 'v', role: 'VIEWER' };
    expect(holderOf(viewer)).toBe('VIEWER:v');
    expect(isTheirs('VIEWER:v', viewer)).toBe(true);
    expect(isTheirs('VIEWER:v', owner)).toBe(false);
    expect(isTheirs('VIEWER:w', viewer)).toBe(false);
    // None recorded: the owner's, as for the remembered networks.
    expect(isTheirs(null, owner)).toBe(true);
    expect(isTheirs(null, viewer)).toBe(false);
  });
});

describe('a move', () => {
  // [what, type, from, to, kind, y]
  it.each([
    ['a push to another page', 'PUSH', '/', '/films/1', 'top'],
    ['a replace to another page', 'REPLACE', '/library?search=1', '/films/1', 'top'],
    ['a push that opens the search sheet', 'PUSH', '/', '/?search=1', 'keep'],
    ['a replace for a filter', 'REPLACE', '/library', '/library?show=watched', 'keep'],
    [
      'a replace for a sort on results',
      'REPLACE',
      '/library?q=a',
      '/library?q=a&sort=year',
      'keep',
    ],
    ['the Library’s own search box', 'REPLACE', '/library', '/library?q=a', 'keep'],
    ['its next letter', 'REPLACE', '/library?q=a', '/library?q=ab', 'keep'],
    ['its search cleared', 'REPLACE', '/library?q=a', '/library', 'keep'],
    ['a search from the header', 'PUSH', '/library', '/library?q=a', 'top'],
    ['another from the header', 'PUSH', '/library?q=a', '/library?q=b', 'top'],
    ['the same one from the header', 'PUSH', '/library?q=a', '/library?q=a', 'keep'],
    ['the Library link from results', 'PUSH', '/library?q=a', '/library', 'keep'],
    ['a search from the sheet', 'REPLACE', '/library?search=1', '/library?q=a', 'top'],
    ['another from the sheet', 'REPLACE', '/library?q=a&search=1', '/library?q=b', 'top'],
    ['the sheet cancelled', 'REPLACE', '/library?q=a&search=1', '/library?q=a', 'keep'],
    ['Back to a page with no position', 'POP', '/films/1', '/', 'top'],
    ['Back on one page, with none', 'POP', '/library?search=1', '/library', 'keep'],
  ])('%s', (_, type, from, to, kind) => {
    const before = [saved('a', from.split('?')[0], 400)];
    expect(arriveByMove(before, type, at('a', from), at('b', to)).kind).toBe(kind);
  });

  it('copies the position to the new key when the page is left alone', () => {
    const before = [saved('a', '/library', 400)];
    const out = arriveByMove(before, 'REPLACE', at('a', '/library'), at('b', '/library?sort=year'));
    expect(recall(out.positions, 'b', '/library')).toBe(400);
  });

  it('copies nothing when nothing was saved, or when it starts at the top', () => {
    expect(arriveByMove([], 'REPLACE', at('a', '/'), at('b', '/?search=1')).positions).toEqual([]);
    const before = [saved('a', '/', 400)];
    expect(arriveByMove(before, 'PUSH', at('a', '/'), at('b', '/films/1')).positions).toBe(before);
  });

  it('restores on Back and Forward, matching the path', () => {
    const before = [saved('h', '/', 400)];
    expect(arriveByMove(before, 'POP', at('f', '/films/1'), at('h', '/'))).toMatchObject({
      kind: 'restore',
      y: 400,
    });
    expect(arriveByMove(before, 'POP', at('f', '/films/1'), at('h', '/library')).kind).toBe('top');
  });
});

describe('a page load', () => {
  const before = [saved('default', '/', 100), saved('k', '/library', 200)];

  it.each(['reload', 'back_forward'])('restores after a %s', (type) => {
    expect(arriveByLoad(before, type, at('k', '/library'))).toMatchObject({
      kind: 'restore',
      y: 200,
      positions: before,
    });
    expect(arriveByLoad(before, type, at('default', '/')).y).toBe(100);
    expect(arriveByLoad(before, type, at('k', '/films/1')).kind).toBe('top');
  });

  it.each(['navigate', 'prerender', undefined])(
    'starts at the top after %s, dropping the address entry’s position',
    (type) => {
      const out = arriveByLoad(before, type, at('default', '/'));
      expect(out.kind).toBe('top');
      expect(out.positions).toEqual([saved('k', '/library', 200)]);
    },
  );
});
