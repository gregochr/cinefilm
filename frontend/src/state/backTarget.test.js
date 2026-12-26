import { describe, expect, it } from 'vitest';
import { NAME_LIMIT, backTarget, labelFor, shortName } from './backTarget.js';
import { EMPTY_HISTORY, nameEntry, recordMove } from './navHistory.js';

const after = (...addresses) =>
  addresses.reduce((history, address, i) => {
    const [pathname, query] = address.split('#')[0].split('?');
    const search = query ? `?${query}` : '';
    return recordMove(history, { type: i ? 'PUSH' : 'POP', key: `k${i}`, pathname, search });
  }, EMPTY_HISTORY);

describe('which screens have a back button', () => {
  it.each([
    '/',
    '/library',
    '/library/collections',
    '/library?genre=crime',
    '/admin',
    '/admin/subtitles',
    '/admin/library',
    '/admin/christmas',
    '/admin/playback',
    '/admin/people',
    '/admin/settings',
    '/nowhere',
    '/films/1/play',
  ])('%s has none', (address) => {
    expect(backTarget(after('/', address))).toBeNull();
  });

  it.each(['/films/1', '/people/2', '/collections/3', '/library?q=heat', '/Films/1/'])(
    '%s opened directly reads Library, and opens it in its place',
    (address) => {
      expect(backTarget(after(address))).toEqual({ label: 'Library', to: '/library' });
    },
  );

  it('goes back by as many entries as the screen it names is behind', () => {
    expect(backTarget(after('/', '/films/1', '/films/1/play', '/films/1?search=1'))).toEqual({
      label: 'Home',
      steps: 3,
    });
  });

  it('has none before anything is recorded', () => {
    expect(backTarget(EMPTY_HISTORY)).toBeNull();
  });
});

describe('Admin’s sub-pages', () => {
  it.each([
    ['/admin/library/files/protected', 'Library', '/admin/library'],
    ['/admin/library/files/needs-conversion', 'Library', '/admin/library'],
    ['/admin/library/files/unreadable', 'Library', '/admin/library'],
    ['/admin/library/credits', 'Library', '/admin/library'],
    ['/admin/playback/journeys', 'Playback', '/admin/playback'],
  ])('%s names %s, and opens it in its place when it is not behind', (address, label, to) => {
    expect(backTarget(after(address))).toEqual({ label, to, ownerOnly: true });
    expect(backTarget(after('/admin', address))).toEqual({ label, to, ownerOnly: true });
  });

  it('goes back to its section when that is behind', () => {
    expect(backTarget(after('/admin/library#scan', '/admin/library/credits'))).toEqual({
      label: 'Library',
      steps: 1,
      ownerOnly: true,
    });
    expect(backTarget(after('/admin/library', '/admin/library/credits'))).toEqual({
      label: 'Library',
      steps: 1,
      ownerOnly: true,
    });
  });
});

describe('the label names the screen gone back to', () => {
  const label = (address, name) => {
    const history = after(address);
    const named = name ? nameEntry(history, 'k0', name) : history;
    return labelFor(named.entries[0]);
  };

  it.each([
    ['/', undefined, 'Home'],
    ['/library', undefined, 'Library'],
    ['/library?genre=crime', undefined, 'Library'],
    ['/library?q=heat', undefined, 'Search'],
    ['/library/collections', undefined, 'Collections'],
    ['/admin', undefined, 'To do'],
    ['/admin/christmas', undefined, 'Christmas films'],
    ['/films/1', 'Heat', 'Back'],
    ['/admin/library/credits', undefined, 'Back'],
    ['/people/2', 'Denis Villeneuve', 'Villeneuve'],
    ['/people/2', undefined, 'Back'],
    ['/collections/3', 'Alien Collection', 'Alien Collection'],
    ['/collections/3', 'x'.repeat(NAME_LIMIT), 'x'.repeat(NAME_LIMIT)],
    ['/collections/3', 'x'.repeat(NAME_LIMIT + 1), 'Back'],
    ['/people/2', `A ${'y'.repeat(NAME_LIMIT + 1)}`, 'Back'],
    ['/collections/3', undefined, 'Back'],
  ])('%s named %s reads %s', (address, name, expected) => {
    expect(label(address, name)).toBe(expected);
  });

  it.each([
    ['Robert De Niro', 'De Niro'],
    ['Ana de Armas', 'de Armas'],
    ['Lars von Trier', 'von Trier'],
    ['Jan De Bont', 'De Bont'],
    ['Robert Downey Jr.', 'Downey'],
    ['Cher', 'Cher'],
    ['  Al   Pacino ', 'Pacino'],
    ['Van Morrison', 'Morrison'],
  ])('%s is %s', (name, expected) => {
    expect(shortName(name)).toBe(expected);
  });
});
