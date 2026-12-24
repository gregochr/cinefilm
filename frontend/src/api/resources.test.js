import { afterEach, describe, expect, it, vi } from 'vitest';
import { imageUrl } from './images.js';
import {
  adminApi,
  collectionsApi,
  editionsApi,
  filmsApi,
  healthApi,
  homeApi,
  mediaFilesApi,
  peopleApi,
  sessionApi,
  sessionsApi,
  settingsApi,
} from './resources.js';

afterEach(() => vi.unstubAllGlobals());

// Resources are thin: they must hit the documented path with the documented verb and body.
function stubFetch() {
  const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return () => {
    const [path, init] = fetchMock.mock.calls.at(-1);
    return { path, method: init.method, body: init.body && JSON.parse(init.body) };
  };
}

describe('API resources', () => {
  it('reads the home payload', async () => {
    const last = stubFetch();
    await homeApi.get();
    expect(last()).toMatchObject({ path: '/api/home', method: 'GET' });
  });

  it('lists and reads films, and saves preferences with PUT', async () => {
    const last = stubFetch();
    await filmsApi.list({ q: 'heat', show: '' });
    expect(last()).toMatchObject({ path: '/api/films?q=heat', method: 'GET' });
    await filmsApi.get(6);
    expect(last()).toMatchObject({ path: '/api/films/6', method: 'GET' });
    await filmsApi.savePreferences(6, { quality: 'original' });
    expect(last()).toEqual({
      path: '/api/films/6/preferences',
      method: 'PUT',
      body: { quality: 'original' },
    });
  });

  it('reads people and collections', async () => {
    const last = stubFetch();
    await peopleApi.get(11);
    expect(last()).toMatchObject({ path: '/api/people/11', method: 'GET' });
    await collectionsApi.list();
    expect(last()).toMatchObject({ path: '/api/collections', method: 'GET' });
    await collectionsApi.get(2);
    expect(last()).toMatchObject({ path: '/api/collections/2', method: 'GET' });
  });

  it('streams an edition from its stream URL, reports progress by PUT and watched by POST', async () => {
    const last = stubFetch();
    expect(editionsApi.streamUrl(11)).toBe('/api/editions/11/stream');
    await editionsApi.reportProgress(11, 5000);
    expect(last()).toEqual({
      path: '/api/editions/11/progress',
      method: 'PUT',
      body: { positionMs: 5000 },
    });
    await editionsApi.setWatched(11, false);
    expect(last()).toEqual({
      path: '/api/editions/11/watched',
      method: 'POST',
      body: { watched: false },
    });
    await editionsApi.setHiddenFromContinueWatching(11, true);
    expect(last()).toEqual({
      path: '/api/editions/11/continue-watching',
      method: 'PUT',
      body: { hidden: true },
    });
    const snapshot = {
      positionMs: 5000,
      watched: true,
      watchedAt: '2024-03-01T10:00:00Z',
      hiddenFromContinueWatching: false,
      hiddenAt: null,
    };
    await editionsApi.restoreState(11, snapshot);
    expect(last()).toEqual({
      path: '/api/editions/11/playback-state',
      method: 'PUT',
      body: snapshot,
    });
  });

  it('checks, signs in and signs out through /api/session', async () => {
    const last = stubFetch();
    await sessionApi.status();
    expect(last()).toMatchObject({ path: '/api/session', method: 'GET' });
    await sessionApi.signIn('friend', 'changeme');
    expect(last()).toEqual({
      path: '/api/session',
      method: 'POST',
      body: { name: 'friend', password: 'changeme' },
    });
    await sessionApi.signOut();
    expect(last()).toMatchObject({ path: '/api/session', method: 'DELETE' });
  });

  it('passes an abort signal through to the status request, so a check can be cut short', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { signal } = new AbortController();
    await sessionApi.status({ signal });
    expect(fetchMock.mock.calls[0][1].signal).toBe(signal);
  });
});

describe('image URLs', () => {
  it('adds a missing leading slash and honours the size', () => {
    expect(imageUrl('abc.jpg', 'w500')).toBe('https://image.tmdb.org/t/p/w500/abc.jpg');
    expect(imageUrl('/abc.jpg')).toBe('https://image.tmdb.org/t/p/w342/abc.jpg');
  });

  it('has no URL for an empty path', () => {
    expect(imageUrl('')).toBeNull();
    expect(imageUrl(undefined)).toBeNull();
  });

  it('reads the scan status and attention list, and starts a scan with POST', async () => {
    const last = stubFetch();
    await adminApi.scan();
    expect(last()).toMatchObject({ path: '/api/admin/scan', method: 'GET' });
    await adminApi.startScan();
    expect(last()).toEqual({ path: '/api/admin/scan', method: 'POST', body: undefined });
    await adminApi.startRatingsRefresh();
    expect(last()).toEqual({ path: '/api/admin/ratings/refresh', method: 'POST', body: undefined });
    await adminApi.attention();
    expect(last()).toMatchObject({ path: '/api/admin/attention', method: 'GET' });
  });

  it('builds the WebVTT url of a subtitle stream from the media file id and stream index', () => {
    expect(mediaFilesApi.subtitleUrl(501, 3)).toBe('/api/media-files/501/subtitles/3.vtt');
  });

  it('builds the edition WebVTT url from the edition id and the stream index of part 1', () => {
    expect(editionsApi.subtitleUrl(11, 3)).toBe('/api/editions/11/subtitles/3.vtt');
  });

  it('builds the still url with the time floored to whole seconds', () => {
    expect(editionsApi.stillUrl(11, 3_590_999)).toBe('/api/editions/11/still?atMs=3590000');
    expect(editionsApi.stillUrl(11, 0)).toBe('/api/editions/11/still?atMs=0');
    expect(editionsApi.stillUrl(11, -5)).toBe('/api/editions/11/still?atMs=0');
  });

  it('reads the Admin summary with GET', async () => {
    const last = stubFetch();
    await adminApi.summary();
    expect(last()).toMatchObject({ path: '/api/admin/summary', method: 'GET' });
  });

  it('leaves a film unmatched with a bodiless POST to its own route', async () => {
    const last = stubFetch();
    await adminApi.leaveUnmatched(34);
    expect(last()).toEqual({
      path: '/api/admin/films/34/leave-unmatched',
      method: 'POST',
      body: undefined,
    });
  });

  it('lists the films left unmatched and puts one back with a bodiless POST', async () => {
    const last = stubFetch();
    await adminApi.leftUnmatched();
    expect(last()).toMatchObject({ path: '/api/admin/films/left-unmatched', method: 'GET' });
    await adminApi.putBack(34);
    expect(last()).toEqual({
      path: '/api/admin/films/34/put-back',
      method: 'POST',
      body: undefined,
    });
  });

  it('reads the transcoding state and stops a session with DELETE', async () => {
    const last = stubFetch();
    await adminApi.transcoding();
    expect(last()).toMatchObject({ path: '/api/admin/transcoding', method: 'GET' });
    await adminApi.stopTranscodingSession('abc');
    expect(last()).toEqual({
      path: '/api/admin/transcoding/sessions/abc',
      method: 'DELETE',
      body: undefined,
    });
    await adminApi.stopTranscodingSession('abc', 'c1000000-0000-4000-8000-000000000001');
    expect(last()).toEqual({
      path: '/api/admin/transcoding/sessions/abc?playbackId=c1000000-0000-4000-8000-000000000001',
      method: 'DELETE',
      body: undefined,
    });
  });

  it('reads the chart from a given instant, or all of it, and one whole record', async () => {
    const last = stubFetch();
    await adminApi.playbackChart('2026-10-16T08:00:00.000Z');
    expect(last()).toMatchObject({
      path: '/api/admin/playback-health/chart?since=2026-10-16T08%3A00%3A00.000Z',
      method: 'GET',
    });
    await adminApi.playbackChart(null);
    expect(last()).toMatchObject({ path: '/api/admin/playback-health/chart', method: 'GET' });
    await adminApi.playbackRecord('3f6c1d2e-8a4b-4c7e-9b15-2d0e6f7a1c34');
    expect(last()).toMatchObject({
      path: '/api/admin/playback-health/3f6c1d2e-8a4b-4c7e-9b15-2d0e6f7a1c34',
      method: 'GET',
    });
  });

  it('reads a page of the playback log with the filter parameters it is given', async () => {
    const last = stubFetch();
    await adminApi.playbackLog({ minWatchedMs: 180_000, page: 1, size: 50 });
    expect(last()).toMatchObject({
      path: '/api/admin/playback-health?minWatchedMs=180000&page=1&size=50',
      method: 'GET',
    });
    await adminApi.playbackLog({ problems: true, page: 0, size: 50 });
    expect(last()).toMatchObject({
      path: '/api/admin/playback-health?problems=true&page=0&size=50',
      method: 'GET',
    });
  });

  it('reads the settings with GET and saves the minimum watch time with PUT', async () => {
    const last = stubFetch();
    await settingsApi.get();
    expect(last()).toMatchObject({ path: '/api/admin/settings', method: 'GET' });
    await settingsApi.update(10);
    expect(last()).toEqual({
      path: '/api/admin/settings',
      method: 'PUT',
      body: { continueWatchingMinMinutes: 10 },
    });
  });

  it('asks for the In progress filter and the Last watched sort by name', async () => {
    const last = stubFetch();
    await filmsApi.list({ show: 'in-progress', sort: 'last-watched' });
    expect(last()).toMatchObject({
      path: '/api/films?show=in-progress&sort=last-watched',
      method: 'GET',
    });
  });

  it('creates a playback session with POST and removes it with DELETE', async () => {
    const last = stubFetch();
    await sessionsApi.create(11, { quality: 'auto', startMs: 5000, probeKbps: 8000 });
    expect(last()).toEqual({
      path: '/api/editions/11/sessions',
      method: 'POST',
      body: { quality: 'auto', startMs: 5000, probeKbps: 8000 },
    });
    await sessionsApi.remove('abc', { keepalive: true });
    expect(last()).toEqual({ path: '/api/sessions/abc', method: 'DELETE', body: undefined });
  });

  it('sends the session DELETE with keepalive and the CSRF header', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await sessionsApi.remove('abc', { keepalive: true });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      keepalive: true,
      headers: expect.objectContaining({ 'X-CineFilm': '1' }),
    });
  });
});

describe('imageUrl for artwork stored by the server', () => {
  const stored = `/api/art/${'a'.repeat(64)}.jpg`;

  it.each([
    ['w92', 342],
    ['w185', 342],
    ['w342', 342],
    ['w500', 500],
    ['w780', 780],
    ['w1280', 1280],
  ])('asks the server for the %s size as ?w=%i', (size, width) => {
    expect(imageUrl(stored, size)).toBe(`${stored}?w=${width}`);
  });

  it.each([
    ['w92', 'w92'],
    ['w185', 'w185'],
    ['w342', 'w342'],
    ['w500', 'w500'],
    ['w780', 'w780'],
    ['w1280', 'w1280'],
  ])('builds the TMDB URL at %s for a TMDB path', (size, token) => {
    expect(imageUrl('/p.jpg', size)).toBe(`https://image.tmdb.org/t/p/${token}/p.jpg`);
  });

  it('defaults a stored path to the poster width and a TMDB path to the poster size', () => {
    expect(imageUrl(stored)).toBe(`${stored}?w=342`);
    expect(imageUrl('/p.jpg')).toBe('https://image.tmdb.org/t/p/w342/p.jpg');
  });

  it('serves a stored path whole for a size with no matching width', () => {
    expect(imageUrl(stored, 'original')).toBe(stored);
    expect(imageUrl(stored, 'w999')).toBe(stored);
    expect(imageUrl(stored, 'constructor')).toBe(stored);
  });

  it('gives null for a missing path, stored or not', () => {
    expect(imageUrl(null)).toBeNull();
    expect(imageUrl('')).toBeNull();
    expect(imageUrl(undefined, 'w780')).toBeNull();
  });

  it('adds the leading slash a TMDB path lacks', () => {
    expect(imageUrl('p.jpg', 'w500')).toBe('https://image.tmdb.org/t/p/w500/p.jpg');
  });

  it('still builds TMDB URLs for other paths, including ones that merely contain api/art', () => {
    expect(imageUrl('/x/api/art/a.jpg')).toBe('https://image.tmdb.org/t/p/w342/x/api/art/a.jpg');
    expect(imageUrl('/api/artist.jpg')).toBe('https://image.tmdb.org/t/p/w342/api/artist.jpg');
  });
});

describe('Edit editions resources', () => {
  it('reads a film’s files and the suggestion', async () => {
    const last = stubFetch();
    await adminApi.editions(40);
    expect(last()).toMatchObject({ path: '/api/admin/films/40/editions', method: 'GET' });
  });

  it('saves the arrangement with PUT and its body', async () => {
    const last = stubFetch();
    const request = { editions: [], notThisFilm: [12] };
    await adminApi.saveEditions(40, request);
    expect(last()).toEqual({ path: '/api/admin/films/40/editions', method: 'PUT', body: request });
  });
});

describe('Forced subtitle resources', () => {
  it('builds the forced subtitle URL with the version only when there is one', () => {
    expect(editionsApi.forcedSubtitleUrl(40, 1700000000000)).toBe(
      '/api/editions/40/forced-subtitles.vtt?v=1700000000000',
    );
    expect(editionsApi.forcedSubtitleUrl(40)).toBe('/api/editions/40/forced-subtitles.vtt');
  });

  it('lists which films need forced subtitles and records the owner’s choice for one', async () => {
    const last = stubFetch();
    await adminApi.forcedNeed();
    expect(last()).toMatchObject({ path: '/api/admin/forced-subtitles/films', method: 'GET' });
    await adminApi.setForcedNeed(7, 'NEEDED');
    expect(last()).toMatchObject({
      path: '/api/admin/films/7/forced-need',
      method: 'PUT',
      body: { choice: 'NEEDED' },
    });
    await adminApi.setForcedNeed(7, null);
    expect(last().body).toEqual({ choice: null });
  });

  it('lists which films need full subtitles and records the owner’s choice for one', async () => {
    const last = stubFetch();
    await adminApi.fullNeed();
    expect(last()).toMatchObject({ path: '/api/admin/subtitles/full-need', method: 'GET' });
    await adminApi.setFullNeed(7, 'NOT_NEEDED');
    expect(last()).toMatchObject({
      path: '/api/admin/films/7/full-need',
      method: 'PUT',
      body: { choice: 'NOT_NEEDED' },
    });
    await adminApi.setFullNeed(7, null);
    expect(last().body).toEqual({ choice: null });
  });

  it('searches OpenSubtitles for an edition by kind and downloads the file the owner picked', async () => {
    const last = stubFetch();
    await adminApi.searchOpenSubtitles(40, 'forced');
    expect(last()).toMatchObject({
      path: '/api/admin/editions/40/opensubtitles?kind=forced',
      method: 'GET',
    });
    await adminApi.searchOpenSubtitles(40, 'full');
    expect(last().path).toBe('/api/admin/editions/40/opensubtitles?kind=full');
    await adminApi.downloadOpenSubtitles(40, { fileId: 5011, kind: 'forced' });
    expect(last()).toMatchObject({
      path: '/api/admin/editions/40/opensubtitles/download',
      method: 'POST',
      body: { fileId: 5011, kind: 'forced' },
    });
  });

  it('lists the files and reads one file’s cues', async () => {
    const last = stubFetch();
    await adminApi.subtitles();
    expect(last()).toMatchObject({ path: '/api/admin/subtitles', method: 'GET' });
    await adminApi.subtitleCues(5);
    expect(last()).toMatchObject({ path: '/api/admin/subtitles/5/cues', method: 'GET' });
  });

  it('attaches by POST with the edition and the part, detaches by POST', async () => {
    const last = stubFetch();
    await adminApi.attachSubtitle(5, { editionId: 70, part: null });
    expect(last()).toEqual({
      path: '/api/admin/subtitles/5/attach',
      method: 'POST',
      body: { editionId: 70, part: null },
    });
    await adminApi.attachSubtitle(5, { editionId: 70, part: 2 });
    expect(last().body).toEqual({ editionId: 70, part: 2 });
    await adminApi.detachSubtitle(5);
    expect(last()).toMatchObject({ path: '/api/admin/subtitles/5/detach', method: 'POST' });
  });

  it('sets the offset by PUT and checks and unchecks with POST and DELETE', async () => {
    const last = stubFetch();
    await adminApi.setSubtitleOffset(5, -250);
    expect(last()).toEqual({
      path: '/api/admin/subtitles/5/offset',
      method: 'PUT',
      body: { offsetMs: -250 },
    });
    await adminApi.retimeSubtitle(5, false);
    expect(last()).toEqual({
      path: '/api/admin/subtitles/5/retime',
      method: 'PUT',
      body: { retime: false },
    });
    await adminApi.retimeSubtitle(5, true);
    expect(last()).toEqual({
      path: '/api/admin/subtitles/5/retime',
      method: 'PUT',
      body: { retime: true },
    });
    await adminApi.undoSubtitleDrift(5);
    expect(last()).toMatchObject({ path: '/api/admin/subtitles/5/drift-undo', method: 'POST' });
    await adminApi.verifySubtitle(5);
    expect(last()).toMatchObject({ path: '/api/admin/subtitles/5/verify', method: 'POST' });
    await adminApi.unverifySubtitle(5);
    expect(last()).toMatchObject({ path: '/api/admin/subtitles/5/verify', method: 'DELETE' });
  });
});

describe('API resources: an id is one segment of the path', () => {
  const HOSTILE = '7/../x?y#z';
  const SAFE = '7%2F..%2Fx%3Fy%23z';

  // Each case: the name, a call made with the id, the exact path for a segment.
  const requestCases = [
    ['filmsApi.get', (id) => filmsApi.get(id), (segment) => `/api/films/${segment}`],
    [
      'filmsApi.savePreferences',
      (id) => filmsApi.savePreferences(id, {}),
      (segment) => `/api/films/${segment}/preferences`,
    ],
    ['peopleApi.get', (id) => peopleApi.get(id), (segment) => `/api/people/${segment}`],
    [
      'collectionsApi.get',
      (id) => collectionsApi.get(id),
      (segment) => `/api/collections/${segment}`,
    ],
    [
      'editionsApi.reportProgress',
      (id) => editionsApi.reportProgress(id, 5),
      (segment) => `/api/editions/${segment}/progress`,
    ],
    [
      'editionsApi.setWatched',
      (id) => editionsApi.setWatched(id, true),
      (segment) => `/api/editions/${segment}/watched`,
    ],
    [
      'editionsApi.setHiddenFromContinueWatching',
      (id) => editionsApi.setHiddenFromContinueWatching(id, true),
      (segment) => `/api/editions/${segment}/continue-watching`,
    ],
    [
      'editionsApi.restoreState',
      (id) => editionsApi.restoreState(id, {}),
      (segment) => `/api/editions/${segment}/playback-state`,
    ],
    [
      'sessionsApi.create',
      (id) => sessionsApi.create(id, {}),
      (segment) => `/api/editions/${segment}/sessions`,
    ],
    ['sessionsApi.remove', (id) => sessionsApi.remove(id), (segment) => `/api/sessions/${segment}`],
    [
      'healthApi.report',
      (id) => healthApi.report(id, {}),
      (segment) => `/api/playback-health/${segment}`,
    ],
    [
      'adminApi.matchSearch',
      (id) => adminApi.matchSearch(id, { query: 'q' }),
      (segment) => `/api/admin/films/${segment}/match?query=q`,
    ],
    [
      'adminApi.applyMatch',
      (id) => adminApi.applyMatch(id, 3),
      (segment) => `/api/admin/films/${segment}/match`,
    ],
    [
      'adminApi.leaveUnmatched',
      (id) => adminApi.leaveUnmatched(id),
      (segment) => `/api/admin/films/${segment}/leave-unmatched`,
    ],
    [
      'adminApi.putBack',
      (id) => adminApi.putBack(id),
      (segment) => `/api/admin/films/${segment}/put-back`,
    ],
    [
      'adminApi.editions',
      (id) => adminApi.editions(id),
      (segment) => `/api/admin/films/${segment}/editions`,
    ],
    [
      'adminApi.saveEditions',
      (id) => adminApi.saveEditions(id, {}),
      (segment) => `/api/admin/films/${segment}/editions`,
    ],
    [
      'adminApi.setCredits',
      (id) => adminApi.setCredits(id, 1000),
      (segment) => `/api/admin/editions/${segment}/credits`,
    ],
    [
      'adminApi.clearCredits',
      (id) => adminApi.clearCredits(id),
      (segment) => `/api/admin/editions/${segment}/credits`,
    ],
    [
      'adminApi.stopTranscodingSession',
      (id) => adminApi.stopTranscodingSession(id),
      (segment) => `/api/admin/transcoding/sessions/${segment}`,
    ],
    [
      'adminApi.playbackRecord',
      (id) => adminApi.playbackRecord(id),
      (segment) => `/api/admin/playback-health/${segment}`,
    ],
    [
      'adminApi.subtitleCues',
      (id) => adminApi.subtitleCues(id),
      (segment) => `/api/admin/subtitles/${segment}/cues`,
    ],
    [
      'adminApi.attachSubtitle',
      (id) => adminApi.attachSubtitle(id, { editionId: 1, part: null }),
      (segment) => `/api/admin/subtitles/${segment}/attach`,
    ],
    [
      'adminApi.detachSubtitle',
      (id) => adminApi.detachSubtitle(id),
      (segment) => `/api/admin/subtitles/${segment}/detach`,
    ],
    [
      'adminApi.setSubtitleOffset',
      (id) => adminApi.setSubtitleOffset(id, 500),
      (segment) => `/api/admin/subtitles/${segment}/offset`,
    ],
    [
      'adminApi.retimeSubtitle',
      (id) => adminApi.retimeSubtitle(id, false),
      (segment) => `/api/admin/subtitles/${segment}/retime`,
    ],
    [
      'adminApi.undoSubtitleDrift',
      (id) => adminApi.undoSubtitleDrift(id),
      (segment) => `/api/admin/subtitles/${segment}/drift-undo`,
    ],
    [
      'adminApi.verifySubtitle',
      (id) => adminApi.verifySubtitle(id),
      (segment) => `/api/admin/subtitles/${segment}/verify`,
    ],
    [
      'adminApi.unverifySubtitle',
      (id) => adminApi.unverifySubtitle(id),
      (segment) => `/api/admin/subtitles/${segment}/verify`,
    ],
    [
      'adminApi.removeSubtitle',
      (id) => adminApi.removeSubtitle(id),
      (segment) => `/api/admin/subtitles/${segment}`,
    ],
    [
      'adminApi.setForcedNeed',
      (id) => adminApi.setForcedNeed(id, 'NEEDED'),
      (segment) => `/api/admin/films/${segment}/forced-need`,
    ],
    [
      'adminApi.setFullNeed',
      (id) => adminApi.setFullNeed(id, 'NEEDED'),
      (segment) => `/api/admin/films/${segment}/full-need`,
    ],
    [
      'adminApi.searchOpenSubtitles',
      (id) => adminApi.searchOpenSubtitles(id, 'full'),
      (segment) => `/api/admin/editions/${segment}/opensubtitles?kind=full`,
    ],
    [
      'adminApi.downloadOpenSubtitles',
      (id) => adminApi.downloadOpenSubtitles(id, { fileId: 9, kind: 'full' }),
      (segment) => `/api/admin/editions/${segment}/opensubtitles/download`,
    ],
  ];

  const urlCases = [
    [
      'editionsApi.streamUrl',
      (id) => editionsApi.streamUrl(id),
      (segment) => `/api/editions/${segment}/stream`,
    ],
    [
      'editionsApi.subtitleUrl (edition)',
      (id) => editionsApi.subtitleUrl(id, 2),
      (segment) => `/api/editions/${segment}/subtitles/2.vtt`,
    ],
    [
      'editionsApi.subtitleUrl (index)',
      (id) => editionsApi.subtitleUrl(4, id),
      (segment) => `/api/editions/4/subtitles/${segment}.vtt`,
    ],
    [
      'editionsApi.forcedSubtitleUrl',
      (id) => editionsApi.forcedSubtitleUrl(id),
      (segment) => `/api/editions/${segment}/forced-subtitles.vtt`,
    ],
    [
      'editionsApi.fullSubtitleUrl',
      (id) => editionsApi.fullSubtitleUrl(id),
      (segment) => `/api/editions/${segment}/full-subtitles.vtt`,
    ],
    [
      'editionsApi.stillUrl',
      (id) => editionsApi.stillUrl(id, 0),
      (segment) => `/api/editions/${segment}/still?atMs=0`,
    ],
    [
      'mediaFilesApi.subtitleUrl (file)',
      (id) => mediaFilesApi.subtitleUrl(id, 2),
      (segment) => `/api/media-files/${segment}/subtitles/2.vtt`,
    ],
    [
      'mediaFilesApi.subtitleUrl (index)',
      (id) => mediaFilesApi.subtitleUrl(4, id),
      (segment) => `/api/media-files/4/subtitles/${segment}.vtt`,
    ],
  ];

  it.each(requestCases)('%s sends the id as one segment', async (_name, call, path) => {
    const last = stubFetch();
    await call(HOSTILE);
    expect(last().path).toBe(path(SAFE));
  });

  it.each(requestCases)('%s refuses a dot segment and sends nothing', (_name, call) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(() => call('..')).toThrow(RangeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(urlCases)('%s builds the id as one segment', (_name, build, path) => {
    expect(build(HOSTILE)).toBe(path(SAFE));
  });

  it.each(urlCases)('%s refuses a dot segment', (_name, build) => {
    expect(() => build('..')).toThrow(RangeError);
  });

  it('encodes the version of the forced subtitle URL', () => {
    expect(editionsApi.forcedSubtitleUrl(1, 'a&b')).toBe(
      '/api/editions/1/forced-subtitles.vtt?v=a%26b',
    );
  });

  it('encodes the version of the full subtitle URL', () => {
    expect(editionsApi.fullSubtitleUrl(1, 'a&b')).toBe(
      '/api/editions/1/full-subtitles.vtt?v=a%26b',
    );
  });
});
