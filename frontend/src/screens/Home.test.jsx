import { readFileSync } from 'node:fs';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, renderApp, respond } from '../test/mockApi.jsx';
import { applyMediaRules } from '../test/mediaRules.js';
import { metaRows, MIDDOT } from '../test/meta.js';

afterEach(() => vi.unstubAllGlobals());

const EMPTY = {
  hero: null,
  continueWatching: [],
  recentlyAdded: [],
  notWatchedInYears: [],
  weeklyTheme: null,
};
const film = (id, title, extra = {}) => ({
  id,
  title,
  year: 2000 + id,
  posterPath: null,
  backdropPath: null,
  watched: false,
  progress: null,
  director: null,
  ...extra,
});

const homeWith = (patch) =>
  installFetch((m, url) => (url === '/api/home' ? respond({ ...EMPTY, ...patch }) : null));

describe('Home hero', () => {
  it('offers Resume to the saved edition, how long is left, and Details', async () => {
    installFetch();
    renderApp('/');
    const hero = await screen.findByRole('region', { name: 'Resume Heat' });
    expect(within(hero).getByText('Continue watching')).toBeInTheDocument();
    expect(within(hero).getByRole('heading', { level: 1, name: 'Heat' })).toBeInTheDocument();
    expect(metaRows(hero)).toEqual([['1995', 'Michael Mann', '2h 50m']]);
    expect(within(hero).getByText('1h 45m left')).toBeInTheDocument();
    expect(within(hero).getByRole('link', { name: 'Resume' })).toHaveAttribute(
      'href',
      '/films/1/play?edition=11',
    );
    expect(within(hero).getByRole('link', { name: 'Details' })).toHaveAttribute('href', '/films/1');
  });

  it('offers a plain Play, with no edition and no time left, for a hero with no progress', async () => {
    homeWith({ hero: film(5, 'Zodiac', { director: 'David Fincher' }) });
    renderApp('/');
    const hero = await screen.findByRole('region', { name: 'Resume Zodiac' });
    expect(within(hero).getByRole('link', { name: 'Play' })).toHaveAttribute(
      'href',
      '/films/5/play',
    );
    expect(metaRows(hero)).toEqual([['2005', 'David Fincher']]);
    expect(within(hero).queryByText(/left$/)).not.toBeInTheDocument();
  });

  it('leaves out an unknown director and does not invent an edition', async () => {
    homeWith({ hero: film(5, 'Zodiac', { progress: { positionMs: 60000, runtimeMs: 600000 } }) });
    renderApp('/');
    const hero = await screen.findByRole('region', { name: 'Resume Zodiac' });
    expect(metaRows(hero)).toEqual([['2005', '10m']]);
    expect(within(hero).getByText('9m left')).toBeInTheDocument();
    expect(within(hero).getByRole('link', { name: 'Resume' })).toHaveAttribute(
      'href',
      '/films/5/play',
    );
  });
});

describe('Home hero with a running time of 0', () => {
  it('leaves the time and what is worked out from it out', async () => {
    homeWith({ hero: film(5, 'Zodiac', { progress: { positionMs: 60000, runtimeMs: 0 } }) });
    renderApp('/');
    const hero = await screen.findByRole('region', { name: 'Resume Zodiac' });
    expect(metaRows(hero)).toEqual([['2005']]);
    expect(within(hero).queryByText(/left$|0m/)).not.toBeInTheDocument();
    expect(within(hero).getByRole('link', { name: 'Resume' })).toBeInTheDocument();
  });
});

describe('Home hero with nothing to say about the film', () => {
  it('has no year, director or time left, and no mark in their place', async () => {
    homeWith({ hero: film(5, 'Zodiac', { year: null }) });
    renderApp('/');
    const hero = await screen.findByRole('region', { name: 'Resume Zodiac' });
    expect(metaRows(hero)).toEqual([[]]);
    expect(hero).not.toHaveTextContent(new RegExp(`${MIDDOT}|null|undefined`));
  });
});

describe('Home hero backdrop crop', () => {
  it('anchors the backdrop at its top edge so heads stay in frame (real stylesheet)', async () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/styles/browse.css', 'utf8');
    document.head.appendChild(style);
    try {
      homeWith({
        hero: film(1, 'Taken', {
          backdropPath: '/taken.jpg',
          progress: { positionMs: 1000, runtimeMs: 6000000 },
        }),
      });
      renderApp('/');
      const hero = await screen.findByRole('region', { name: 'Resume Taken' });
      const backdrop = within(within(hero).getByTestId('art')).getByAltText('');
      expect(getComputedStyle(backdrop).objectPosition).toBe('50% 0%');
    } finally {
      style.remove();
    }
  });
});

describe('Home and the header', () => {
  const app = () => screen.getByTestId('app');

  it('lays the header over the hero', async () => {
    installFetch();
    renderApp('/');
    await screen.findByRole('region', { name: 'Resume Heat' });
    expect(app()).toHaveClass('app--hero');
  });

  it('keeps the solid header while loading', () => {
    installFetch(() => new Promise(() => {}));
    renderApp('/');
    expect(app()).not.toHaveClass('app--hero');
  });

  it('keeps the solid header on an error', async () => {
    installFetch((m, url) => (url === '/api/home' ? respond(null, 500) : null));
    renderApp('/');
    await screen.findByRole('alert');
    expect(app()).not.toHaveClass('app--hero');
  });

  it('keeps the solid header when there is nothing to resume or feature', async () => {
    homeWith({ recentlyAdded: [film(7, 'Zodiac')] });
    renderApp('/');
    await screen.findByRole('region', { name: 'Recently added' });
    expect(app()).not.toHaveClass('app--hero');
  });

  it('gives the header back when the hero film is removed, and takes it again on Undo', async () => {
    const moon = film(5, 'Moon', {
      progress: { positionMs: 60000, runtimeMs: 600000, editionId: 50 },
    });
    homeWith({ hero: moon, continueWatching: [moon] });
    renderApp('/');
    await screen.findByRole('region', { name: 'Resume Moon' });
    await userEvent.click(screen.getByRole('button', { name: 'More options for Moon' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove from Continue watching' }));
    expect(app()).not.toHaveClass('app--hero');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(app()).toHaveClass('app--hero');
  });

  it('leaves the header solid again on leaving Home', async () => {
    installFetch();
    renderApp('/');
    await screen.findByRole('region', { name: 'Resume Heat' });
    // Not the film page, which has a hero of its own.
    const nav = within(screen.getByRole('navigation', { name: 'Primary' }));
    await userEvent.click(nav.getByRole('link', { name: 'Library' }));
    await screen.findByRole('heading', { name: 'Library' });
    expect(app()).not.toHaveClass('app--hero');
  });
});

describe('Home rows’ spacing, from the real stylesheet', () => {
  const themeGrid = () =>
    within(screen.getByRole('region', { name: 'Recently added' })).getByTestId('row-grid');

  it.each([
    ['(min-width: 601px)', '24px 16px'],
    ['(max-width: 600px)', '12px'],
  ])('under %s has a gap of %s', async (query, gap) => {
    const remove = applyMediaRules(query);
    try {
      installFetch();
      renderApp('/');
      await screen.findByRole('region', { name: 'Recently added' });
      expect(getComputedStyle(themeGrid()).gap).toBe(gap);
    } finally {
      remove();
    }
  });

  it('keeps Home’s own gap out of a phone’s way', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/styles/browse.css', 'utf8');
    document.head.appendChild(style);
    try {
      const outside = [...style.sheet.cssRules].filter((rule) =>
        rule.selectorText?.startsWith('.home '),
      );
      expect(outside).toEqual([]);
    } finally {
      style.remove();
    }
  });
});

describe('Home on a phone, from the real stylesheet', () => {
  it('lays the theme row out three across and hides the hero details line', async () => {
    const remove = applyMediaRules('(max-width: 600px)');
    try {
      installFetch();
      renderApp('/');
      const hero = await screen.findByRole('region', { name: 'Resume Heat' });
      const theme = screen.getByRole('region', { name: 'This week: the 1970s' });
      const grid = within(theme).getByTestId('row-grid');
      expect(getComputedStyle(grid).gridTemplateColumns).toBe('repeat(3, minmax(0px, 1fr))');
      expect(
        getComputedStyle(
          within(screen.getByRole('region', { name: 'Recently added' })).getByTestId('row-grid'),
        ).display,
      ).toBe('flex');
      expect(getComputedStyle(within(hero).getByTestId('meta')).display).toBe('none');
    } finally {
      remove();
    }
  });
});

describe('Home rows', () => {
  it('shows every row with its sub-line and See all destination', async () => {
    installFetch();
    renderApp('/');
    await screen.findByRole('region', { name: 'Resume Heat' });
    const continueRow = screen.getByRole('region', { name: 'Continue watching' });
    expect(within(continueRow).getByText('5 in progress')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Continue watching',
      'This week: the 1970s',
      'Recently added',
      'Not watched in years',
    ]);
    expect(within(continueRow).queryByRole('link', { name: /See all/ })).not.toBeInTheDocument();
    const recent = screen.getByRole('region', { name: 'Recently added' });
    expect(within(recent).getByText('Last 30 days')).toBeInTheDocument();
    expect(within(recent).getByRole('link', { name: 'See all: Recently added' })).toHaveAttribute(
      'href',
      '/library?sort=added',
    );
    const old = screen.getByRole('region', { name: 'Not watched in years' });
    expect(within(old).getByText('Five years or more')).toBeInTheDocument();
    expect(
      within(old).getByRole('link', { name: 'See all: Not watched in years' }),
    ).toHaveAttribute('href', '/library?show=watched&sort=title');
    const theme = screen.getByRole('region', { name: 'This week: the 1970s' });
    expect(within(theme).getByText('A new theme each week')).toBeInTheDocument();
    expect(within(theme).getByRole('link', { name: /See all/ })).toHaveAttribute(
      'href',
      '/library',
    );
    expect(screen.queryByRole('region', { name: 'Collections' })).not.toBeInTheDocument();
  });

  it('continue-watching cards link to the film and say how much is left', async () => {
    installFetch();
    renderApp('/');
    expect(await screen.findByRole('link', { name: 'Arrival, 56m left' })).toHaveAttribute(
      'href',
      '/films/2',
    );
  });

  it.each([
    ['continueWatching', 'Continue watching'],
    ['recentlyAdded', 'Recently added'],
    ['notWatchedInYears', 'Not watched in years'],
  ])('omits the %s row when it is empty', async (key, heading) => {
    const full = { ...EMPTY, hero: fixtures.home.hero, [key]: [] };
    for (const other of ['continueWatching', 'recentlyAdded', 'notWatchedInYears']) {
      if (other !== key) full[other] = [film(9, `In ${other}`)];
    }
    installFetch((m, url) => (url === '/api/home' ? respond(full) : null));
    renderApp('/');
    await screen.findByRole('region', { name: 'Resume Heat' });
    expect(screen.queryByRole('region', { name: heading })).not.toBeInTheDocument();
  });

  it('shows a holiday theme like any other: its title as the row heading and its films', async () => {
    const home = structuredClone(fixtures.home);
    home.weeklyTheme = {
      title: 'This week: Christmas',
      caption: 'A new theme each week',
      kind: 'holiday',
      value: 'christmas',
      films: [film(21, 'Die Hard'), film(22, 'Gremlins')],
    };
    installFetch((m, url) => (url === '/api/home' ? respond(home) : null));
    renderApp('/');
    const row = await screen.findByRole('region', { name: 'This week: Christmas' });
    expect(within(row).getByText('A new theme each week')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: /Die Hard/ })).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: /Gremlins/ })).toBeInTheDocument();
  });

  it('omits the theme row when the theme has no films', async () => {
    homeWith({
      hero: film(5, 'Zodiac'),
      weeklyTheme: { title: 'This week: noir', caption: 'x', films: [] },
    });
    renderApp('/');
    await screen.findByRole('region', { name: 'Resume Zodiac' });
    expect(screen.queryByRole('region', { name: 'This week: noir' })).not.toBeInTheDocument();
  });

  it('shows a lone theme row for a library with nothing else', async () => {
    homeWith({
      weeklyTheme: { title: 'This week: noir', caption: 'Mondays', films: [film(3, 'Laura')] },
    });
    renderApp('/');
    expect(await screen.findByRole('region', { name: 'This week: noir' })).toBeInTheDocument();
    expect(screen.queryByText('The house lights are up')).not.toBeInTheDocument();
  });

  it('tolerates a payload missing its optional lists', async () => {
    installFetch((m, url) => (url === '/api/home' ? respond({ hero: film(5, 'Zodiac') }) : null));
    renderApp('/');
    expect(await screen.findByRole('region', { name: 'Resume Zodiac' })).toBeInTheDocument();
  });
});

describe('Home states', () => {
  it('shows a Loading status while the first response is on its way', async () => {
    installFetch(() => new Promise(() => {}));
    renderApp('/');
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
  });

  it('shows the projector-jammed error, and Try again loads the page', async () => {
    let fail = true;
    installFetch((m, url) => (url === '/api/home' && fail ? respond(null, 500) : null));
    renderApp('/');
    expect(await screen.findByRole('alert')).toHaveTextContent('The projector jammed');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Resume Heat' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows nothing for a successful but empty (null) response', async () => {
    installFetch((m, url) => (url === '/api/home' ? respond(null, 204) : null));
    renderApp('/');
    await vi.waitFor(() =>
      expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('main')).toBeEmptyDOMElement();
  });
});
