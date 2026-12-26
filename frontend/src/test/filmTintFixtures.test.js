import { describe, expect, it } from 'vitest';
import collection from './fixtures/collection.json';
import blade from './fixtures/film-blade-runner.json';
import heat from './fixtures/film-heat.json';
import wicker from './fixtures/film-wicker-man.json';
import films from './fixtures/films.json';
import home from './fixtures/home.json';
import person from './fixtures/person.json';

const cards = [
  home.hero,
  ...home.continueWatching,
  ...home.recentlyAdded,
  ...home.notWatchedInYears,
  ...home.weeklyTheme.films,
  ...collection.parts.filter((part) => part.owned).map((part) => part.film),
  ...person.films.map((entry) => entry.film),
  heat,
  blade,
  wicker,
];

/** The API contract: film cards and film detail carry `tint`; the Library's cards do not. */
describe('the film tint in the fixtures', () => {
  it('is on every film card and film detail, as a colour or null', () => {
    for (const card of cards) {
      expect(card).toHaveProperty('tint');
      expect(card.tint === null || /^#[0-9A-F]{6}$/i.test(card.tint)).toBe(true);
    }
  });

  it('is not on a Library card', () => {
    expect(films.films.length).toBeGreaterThan(0);
    for (const card of films.films) {
      expect(card).not.toHaveProperty('tint');
    }
  });
});
