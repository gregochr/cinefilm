import { render } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import App from '../App.jsx';
import collection from './fixtures/collection.json';
import collections from './fixtures/collections.json';
import filmsEmpty from './fixtures/films-empty.json';
import films from './fixtures/films.json';
import bladeRunner from './fixtures/film-blade-runner.json';
import heat from './fixtures/film-heat.json';
import wickerMan from './fixtures/film-wicker-man.json';
import adminAttention from './fixtures/admin-attention.json';
import adminAttentionMany from './fixtures/admin-attention-many.json';
import adminFullNeedMany from './fixtures/admin-full-need-many.json';
import adminForcedNeedMany from './fixtures/admin-forced-need-many.json';
import { christmasFixture } from './christmasFixture.js';
import adminSummary from './fixtures/admin-summary.json';
import adminScan from './fixtures/admin-scan.json';
import adminGrouping from './fixtures/admin-grouping.json';
import adminEditions from './fixtures/admin-editions.json';
import adminMatch from './fixtures/admin-match.json';
import adminCredits from './fixtures/admin-credits.json';
import adminPlex from './fixtures/admin-plex.json';
import adminPlexCredits from './fixtures/admin-plex-credits.json';
import adminTranscoding from './fixtures/admin-transcoding.json';
import adminPlaybackHealth from './fixtures/admin-playback-health.json';
import adminOpenSubtitles from './fixtures/admin-opensubtitles.json';
import adminPlaybackChart from './fixtures/admin-playback-chart.json';
import adminPlaybackRecord from './fixtures/admin-playback-record.json';
import adminSubtitles from './fixtures/admin-subtitles.json';
import adminForcedNeed from './fixtures/admin-forced-need.json';
import adminFullNeed from './fixtures/admin-full-need.json';
import session from './fixtures/session.json';
import home from './fixtures/home.json';
import person from './fixtures/person.json';

export const fixtures = {
  home,
  films,
  filmsEmpty,
  heat,
  bladeRunner,
  wickerMan,
  person,
  collection,
  collections,
  christmas: christmasFixture(),
  adminScan,
  adminAttention,
  adminAttentionMany,
  adminFullNeedMany,
  adminForcedNeedMany,
  adminSummary,
  adminGrouping,
  adminEditions,
  adminMatch,
  adminCredits,
  adminPlex,
  adminPlexCredits,
  adminTranscoding,
  adminPlaybackHealth,
  adminPlaybackChart,
  adminPlaybackRecord,
  adminSubtitles,
  adminOpenSubtitles,
  adminForcedNeed,
  adminFullNeed,
  session,
};

/** What `/api/session` answers by default: the owner, so the Admin tests see Admin. */
export const owner = { authenticated: true, name: 'owner', role: 'OWNER' };

const json = (data, status = 200) =>
  new Response(data === null ? null : JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** Default contract-shaped responses for every endpoint the app calls. */
export function defaultRoute(method, url, init = {}) {
  const u = new URL(url, 'http://test.local');
  const path = u.pathname;
  if (path === '/api/home') return json(home);
  if (path === '/api/films') {
    const q = (u.searchParams.get('q') || '').toLowerCase();
    if (q === 'zzz') return json(filmsEmpty);
    const list = films.films.filter((f) => f.title.toLowerCase().includes(q));
    return json({ ...films, total: list.length, films: list });
  }
  if (path === '/api/films/1') return json(heat);
  if (path === '/api/films/6') return json(bladeRunner);
  if (path === '/api/films/8') return json(wickerMan);
  if (/^\/api\/people\//.test(path)) return json(person);
  if (path === '/api/search-index') return json({ films: [], collections: [], people: [] });
  if (path === '/api/collections') return json(collections);
  if (/^\/api\/collections\//.test(path)) return json(collection);
  if (/\/progress$/.test(path)) return json({ positionMs: 0, watched: false });
  if (/\/watched$/.test(path)) {
    return json({
      watched: true,
      previous: {
        positionMs: 3600000,
        watched: false,
        watchedAt: null,
        hiddenFromContinueWatching: false,
        hiddenAt: null,
      },
    });
  }
  if (/\/continue-watching$/.test(path)) return json({ hidden: true });
  if (/\/playback-state$/.test(path)) return json({});
  if (/\/preferences$/.test(path)) return json({});
  if (path === '/api/admin/scan') {
    return method === 'POST' ? json({ ...adminScan, running: true }, 202) : json(adminScan);
  }
  if (path === '/api/admin/ratings/refresh')
    return json({ ...adminScan, ratingsRunning: true }, 202);
  if (path === '/api/admin/attention') return json(adminAttention);
  if (path === '/api/admin/summary') return json(adminSummary);
  if (path === '/api/admin/grouping-report') return json(adminGrouping);
  if (/^\/api\/admin\/films\/\d+\/match$/.test(path)) {
    return method === 'POST' ? json({ filmId: 31, joined: false }) : json(adminMatch);
  }
  if (/^\/api\/admin\/films\/\d+\/leave-unmatched$/.test(path)) return json(null, 204);
  if (/^\/api\/admin\/films\/\d+\/put-back$/.test(path)) return json(null, 204);
  if (path === '/api/admin/films/left-unmatched') return json([]);
  if (/^\/api\/admin\/films\/\d+\/editions$/.test(path)) {
    return method === 'PUT' ? json({ filmId: 40, newFilmIds: [] }) : json(adminEditions);
  }
  if (path === '/api/admin/plex/credits') {
    return json({ running: false, progress: null, lastImport: null });
  }
  if (path === '/api/admin/plex/credits/import') {
    return json({ running: true, progress: { processed: 0, total: 0 }, lastImport: null }, 202);
  }
  if (path === '/api/admin/credits') return json(adminCredits);
  if (path === '/api/admin/plex') {
    return method === 'POST'
      ? json({ ...adminPlex, running: true }, 202)
      : json({
          configured: false,
          reachable: false,
          running: false,
          progress: null,
          lastImport: null,
        });
  }
  if (path === '/api/admin/settings') {
    return json({ continueWatchingMinMinutes: 5, inProgressCount: 3 });
  }
  if (path === '/api/admin/playback-health') {
    // Any filter or paging parameter switches on the paged answer `{ playbacks, total }`, as the server does.
    const paged = ['since', 'minWatchedMs', 'problems', 'source', 'page', 'size'].some((name) =>
      u.searchParams.has(name),
    );
    return json(
      paged
        ? { playbacks: adminPlaybackHealth.playbacks, total: adminPlaybackHealth.playbacks.length }
        : adminPlaybackHealth,
    );
  }
  // Empty on purpose: a served chart would add a column button and a record read to every Admin Playback test that
  // lists the page's buttons; the chart's own tests serve `fixtures.adminPlaybackChart`.
  if (path === '/api/admin/playback-health/chart') return json({ sessions: [] });
  if (path === '/api/admin/christmas') return json(christmasFixture());
  if (path === '/api/admin/subtitles') return json(adminSubtitles);
  // The per-file routes of an Admin or Film detail subtitle row, shaped as the server answers them.
  const subtitleRoute = path.match(/^\/api\/admin\/subtitles\/(\d+)(\/\w+)?$/);
  if (subtitleRoute) {
    const row = adminSubtitles.find((r) => r.id === Number(subtitleRoute[1]));
    if (!row) return json({ error: 'No such subtitle file' }, 404);
    if (method === 'DELETE' && !subtitleRoute[2]) return json(null, 204);
    if (subtitleRoute[2] === '/cues') {
      return json({
        offsetMs: row.offsetMs,
        cues: [{ startMs: 60000, endMs: 62500, text: `A line of ${row.path}` }],
      });
    }
    // The answer is the changed row (`SidecarDto`): the offset is the owner's word and `version` moves on.
    if (subtitleRoute[2] === '/offset' && method === 'PUT') {
      const { offsetMs } = JSON.parse(init.body);
      return json({
        ...row,
        offsetMs,
        offsetSource: 'OWNER',
        version: row.version + 1,
      });
    }
    if (subtitleRoute[2] === '/verify') {
      // As the server answers: a checked file is served, so it no longer reads as replaced by a download.
      const checked = method === 'POST';
      return json({
        ...row,
        verified: checked,
        replacedByDownload: checked ? false : row.replacedByDownload,
      });
    }
    if (subtitleRoute[2] === '/detach') {
      return json({
        ...row,
        ownerAttached: false,
        state: 'unmatched',
        filmId: null,
        filmTitle: null,
        editionId: null,
        editionName: null,
        parts: 0,
        part: null,
        whole: false,
      });
    }
  }
  const openSubtitles = path.match(/^\/api\/admin\/editions\/(\d+)\/opensubtitles(\/download)?$/);
  if (openSubtitles) {
    const editionId = Number(openSubtitles[1]);
    if (openSubtitles[2]) {
      const { fileId, kind } = JSON.parse(init.body);
      const { release } = adminOpenSubtitles[kind].results.find((r) => r.fileId === fileId);
      return json({ editionId, kind, fileId, release, downloadsLeft: 2 });
    }
    return json({ ...adminOpenSubtitles[u.searchParams.get('kind')], editionId });
  }
  if (path === '/api/admin/forced-subtitles/films') return json(adminForcedNeed);
  if (path === '/api/admin/subtitles/full-need') return json(adminFullNeed);
  if (path === '/api/admin/transcoding') return json(adminTranscoding);
  if (/^\/api\/admin\/transcoding\/sessions\//.test(path)) return json(null, 204);
  if (/^\/api\/playback-health\/[^/]+$/.test(path)) return json(null, 204);
  if (path === '/api/admin/journeys' && method === 'GET') return json({ journeys: [] });
  if (path === '/api/session') return json(owner);
  return json(null, 404);
}

/** Installs a fetch mock. `route(method, url, init)` may return a Response, else defaults apply. */
export function installFetch(route) {
  const mock = vi.fn(async (url, init = {}) => {
    const method = init.method || 'GET';
    return (route && route(method, url, init)) || defaultRoute(method, url, init);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

export const respond = json;

/** Shows the current path and hash under `data-testid="location"`, so a test can assert a redirect. */
function LocationProbe() {
  const { pathname, search, hash } = useLocation();
  return <p data-testid="location">{`${pathname}${search}${hash}`}</p>;
}

/** `identity` is who the app already knows it is: the owner, so a screen is there at once. `null`: it has to ask. */
export function renderApp(
  path = '/',
  { showLocation = false, identity = { name: owner.name, role: owner.role } } = {},
) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App initialIdentity={identity} />
      {showLocation ? <LocationProbe /> : null}
    </MemoryRouter>,
  );
}
