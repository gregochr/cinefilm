import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, renderApp, respond } from '../test/mockApi.jsx';
import { metaRows } from '../test/meta.js';

afterEach(() => vi.unstubAllGlobals());

// A film whose year is unknown comes from the API with `year: null`: no year, no separator, no "null".
const noYear = (film) => ({ ...film, year: null });

describe('a film with an unknown year', () => {
  it('is a poster captioned with the title alone, named for screen readers without a year', async () => {
    installFetch((m, url) =>
      url.startsWith('/api/films?') || url === '/api/films'
        ? respond({ ...fixtures.films, films: [noYear(fixtures.films.films[0])], total: 1 })
        : null,
    );
    renderApp('/library');
    const link = await screen.findByRole('link', { name: 'Heat' });
    expect(metaRows(link)).toEqual([['Heat']]);
    expect(link).not.toHaveTextContent(/null|undefined/);
  });

  it('shows no year or gap in the Home hero meta', async () => {
    installFetch((m, url) =>
      url === '/api/home' ? respond({ ...fixtures.home, hero: noYear(fixtures.home.hero) }) : null,
    );
    renderApp('/');
    const hero = await screen.findByRole('region', { name: 'Resume Heat' });
    expect(metaRows(hero)).toEqual([['Michael Mann', '2h 50m']]);
    expect(within(hero).getByText('1h 45m left')).toBeInTheDocument();
    expect(hero).not.toHaveTextContent(/null|undefined/);
  });

  it('shows the detail meta and each edition line without a year', async () => {
    const film = structuredClone(fixtures.bladeRunner);
    film.year = null;
    film.editions.forEach((e) => {
      e.year = null;
    });
    installFetch((m, url) => (url === '/api/films/6' ? respond(film) : null));
    renderApp('/films/6');
    await screen.findByRole('heading', { name: 'Blade Runner' });
    expect(screen.queryByText('1982')).not.toBeInTheDocument();
    const genres = film.genres.join(', ');
    expect(metaRows()).toContainEqual([
      '1h 57m',
      genres,
      ...(film.collection ? [expect.stringMatching(/ collection$/)] : []),
    ]);
    const buttons = within(screen.getByRole('group', { name: 'Edition' })).getAllByRole('button');
    expect(buttons[0]).toHaveAccessibleName(
      'The Final Cut, Default, 1h 57m, Restored; the definitive version, Not started',
    );
    expect(buttons[1]).toHaveAccessibleName("Director's Cut, 1h 56m, No voice-over, 1h 36m left");
    expect(buttons[2]).toHaveAccessibleName('Theatrical Cut, 1h 58m, Not started');
    buttons.forEach((button) => expect(button).not.toHaveAccessibleName(/null|undefined/));
  });

  it('still shows the year when there is one', async () => {
    installFetch();
    renderApp('/films/6');
    await screen.findByRole('heading', { name: 'Blade Runner' });
    expect(metaRows()).toContainEqual(expect.arrayContaining(['1982', '1h 57m']));
    expect(screen.getByRole('button', { name: /^The Final Cut/ })).toHaveAccessibleName(
      'The Final Cut, Default, 2007, 1h 57m, Restored; the definitive version, Not started',
    );
  });

  it('has no year in the player header', async () => {
    const film = structuredClone(fixtures.heat);
    film.year = null;
    film.editions.forEach((e) => {
      e.year = null;
    });
    installFetch((m, url) => (url === '/api/films/1' ? respond(film) : null));
    renderApp('/films/1/play?edition=11');
    const video = await screen.findByTestId('player-video');
    fireEvent.loadedMetadata(video);
    const player = screen.getByRole('region', { name: 'Video player' });
    expect(within(player).getByText('Heat')).toBeInTheDocument();
    expect(within(player).queryByText(/^\d{4}$/)).not.toBeInTheDocument();
  });

  it('keeps the year in the player header when there is one', async () => {
    installFetch();
    renderApp('/films/1/play?edition=11');
    const video = await screen.findByTestId('player-video');
    fireEvent.loadedMetadata(video);
    expect(
      within(screen.getByRole('region', { name: 'Video player' })).getByText('1995'),
    ).toBeInTheDocument();
  });

  it('a missing collection part with no year reads as the title alone', async () => {
    const collection = structuredClone(fixtures.collection);
    collection.parts.find((p) => p.title === 'Aliens').year = null;
    installFetch((m, url) => (/^\/api\/collections\//.test(url) ? respond(collection) : null));
    renderApp('/collections/1');
    const tile = await screen.findByRole('group', { name: 'Aliens, not in your library' });
    expect(metaRows(tile)).toEqual([['Aliens']]);
    expect(tile.textContent).not.toMatch(/null/);
  });

  it('a missing collection part with a year keeps it', async () => {
    installFetch();
    renderApp('/collections/1');
    const tile = await screen.findByRole('group', { name: 'Aliens, 1986, not in your library' });
    expect(metaRows(tile)).toEqual([['Aliens', '1986']]);
  });
});
