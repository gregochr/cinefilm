import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtures, installFetch, renderApp, respond } from '../test/mockApi.jsx';
import { findMeta, metaRows, MIDDOT } from '../test/meta.js';
import { applyStylesheetAt } from '../test/mediaRules.js';
import { QUERIES } from '../state/tiers.js';

afterEach(() => vi.unstubAllGlobals());

// Serves film `fixture` (changed by `mutate`) at /api/films/<id>.
function filmServer(id, fixture, mutate = () => {}) {
  const film = structuredClone(fixture);
  mutate(film);
  return installFetch((method, url) => (url === `/api/films/${id}` ? respond(film) : null));
}

const putsTo = (fetchMock, path) =>
  fetchMock.mock.calls
    .filter((c) => c[1]?.method === 'PUT' && c[0] === path)
    .map((c) => JSON.parse(c[1].body));

describe('FilmDetail preferences', () => {
  it('picking a quality saves it, and unavailable qualities are disabled', async () => {
    const fetchMock = filmServer(1, fixtures.heat);
    renderApp('/films/1');
    const quality = await screen.findByLabelText('Quality');
    expect(within(quality).getByRole('option', { name: 'Auto — Original at home' })).toBeEnabled();
    expect(within(quality).getByRole('option', { name: '1080p' })).toBeDisabled();
    await userEvent.selectOptions(quality, 'Original');
    expect(quality).toHaveDisplayValue('Original');
    expect(putsTo(fetchMock, '/api/films/1/preferences')).toEqual([{ quality: 'original' }]);
  });

  it('labels a pre-made quality', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].qualities.find((q) => q.id === '720p').premade = true;
    });
    renderApp('/films/1');
    expect(await screen.findByRole('option', { name: '720p, pre-made' })).toBeInTheDocument();
  });

  it('picking a subtitle saves its stream id, and Off saves "off"', async () => {
    const fetchMock = filmServer(1, fixtures.heat);
    renderApp('/films/1');
    const subtitles = await screen.findByLabelText('Subtitles');
    await userEvent.selectOptions(subtitles, 'English (forced)');
    expect(subtitles).toHaveDisplayValue('English (forced)');
    await userEvent.selectOptions(subtitles, 'Off, forced when needed');
    expect(putsTo(fetchMock, '/api/films/1/preferences')).toEqual([
      { subtitle: 114 },
      { subtitle: 'off' },
    ]);
  });

  it('offers "English (full)" after Off, and picking it saves "full"', async () => {
    const fetchMock = filmServer(1, fixtures.heat, (f) => {
      f.editions[0].fullSubtitle = { source: 'SIDECAR', version: 1 };
    });
    renderApp('/films/1');
    const subtitles = await screen.findByLabelText('Subtitles');
    expect(
      within(subtitles)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Off, forced when needed', 'English (full)', 'English', 'English (forced)']);

    await userEvent.selectOptions(subtitles, 'English (full)');

    expect(subtitles).toHaveDisplayValue('English (full)');
    expect(putsTo(fetchMock, '/api/films/1/preferences')).toEqual([{ subtitle: 'full' }]);
  });

  it('a film with only a full subtitle file still has a Subtitles picker', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].subtitleStreams = [];
      f.editions[0].fullSubtitle = { source: 'SIDECAR', version: 1 };
    });
    renderApp('/films/1');

    expect(await screen.findByLabelText('Subtitles')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Find subtitles in Admin' })).not.toBeInTheDocument();
  });

  it('shows the full subtitle as selected for a foreign film nobody has chosen subtitles for', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.fullNeed = 'NEEDED';
      f.editions[0].fullSubtitle = { source: 'SIDECAR', version: 1 };
      f.editions[0].audioStreams[0].language = 'French';
      f.preferences.subtitle = null;
    });
    renderApp('/films/1');

    expect(await screen.findByLabelText('Subtitles')).toHaveDisplayValue('English (full)');
  });

  it('shows Off for that film once Off was saved', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.fullNeed = 'NEEDED';
      f.editions[0].fullSubtitle = { source: 'SIDECAR', version: 1 };
      f.editions[0].audioStreams[0].language = 'French';
      f.preferences.subtitle = 'off';
    });
    renderApp('/films/1');

    expect(await screen.findByLabelText('Subtitles')).toHaveDisplayValue('Off, forced when needed');
  });

  it('the Off subtitle reads plainly when no stream is forced', async () => {
    filmServer(1, fixtures.heat, (f) => {
      for (const s of f.editions[0].subtitleStreams) s.forced = false;
    });
    renderApp('/films/1');
    const subtitles = await screen.findByLabelText('Subtitles');
    expect(within(subtitles).getByRole('option', { name: 'Off' })).toBeInTheDocument();
  });

  it('does not say forced when needed once the owner marked the film not needed', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].forcedNotNeeded = true;
    });
    renderApp('/films/1');
    const subtitles = await screen.findByLabelText('Subtitles');
    expect(within(subtitles).getByRole('option', { name: 'Off' })).toBeInTheDocument();
    expect(
      within(subtitles).queryByRole('option', { name: 'Off, forced when needed' }),
    ).not.toBeInTheDocument();
  });

  it('an edition with only a forced sidecar still has a Subtitles picker, Off, forced when needed', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].subtitleStreams = [];
      f.editions[0].forcedSubtitle = { source: 'SIDECAR', ownerVerified: false, version: 1 };
    });
    renderApp('/films/1');
    const subtitles = await screen.findByLabelText('Subtitles');
    expect(
      within(subtitles).getByRole('option', { name: 'Off, forced when needed' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('None for this film')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Find subtitles in Admin' })).not.toBeInTheDocument();
  });

  it('streams with no forced one plus a forced sidecar still say forced when needed', async () => {
    filmServer(1, fixtures.heat, (f) => {
      for (const s of f.editions[0].subtitleStreams) s.forced = false;
      f.editions[0].forcedSubtitle = { source: 'SIDECAR', ownerVerified: true, version: 1 };
    });
    renderApp('/films/1');
    const subtitles = await screen.findByLabelText('Subtitles');
    expect(
      within(subtitles).getByRole('option', { name: 'Off, forced when needed' }),
    ).toBeInTheDocument();
  });

  it('with no streams and no sidecar it still says None for this film', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].subtitleStreams = [];
    });
    renderApp('/films/1');
    expect(await screen.findByText('None for this film')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Find subtitles in Admin' })).toBeInTheDocument();
  });

  it('picking an audio track saves its stream id', async () => {
    const fetchMock = filmServer(1, fixtures.heat);
    renderApp('/films/1');
    const audio = await screen.findByLabelText('Audio');
    expect(audio).toHaveDisplayValue('English 5.1, DTS');
    await userEvent.selectOptions(audio, 'Commentary — Michael Mann, AAC');
    expect(audio).toHaveDisplayValue('Commentary — Michael Mann, AAC');
    expect(putsTo(fetchMock, '/api/films/1/preferences')).toEqual([{ audioStreamId: 112 }]);
  });

  it('shows a single audio track as plain text, not a picker', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].audioStreams.length = 1;
    });
    renderApp('/films/1');
    await screen.findByRole('heading', { name: 'Heat' });
    expect(screen.queryByLabelText('Audio')).not.toBeInTheDocument();
    expect(screen.getByText('English 5.1, DTS')).toBeInTheDocument();
  });

  it('shows a dash when the film has no audio track at all', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].audioStreams = [];
    });
    renderApp('/films/1');
    await screen.findByRole('heading', { name: 'Heat' });
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('falls back to the default audio track when the remembered one is gone', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.preferences.audioStreamId = 999;
    });
    renderApp('/films/1');
    expect(await screen.findByLabelText('Audio')).toHaveDisplayValue('English 5.1, DTS');
  });

  it('falls back to the first audio track when none is marked default', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.preferences.audioStreamId = 999;
      for (const s of f.editions[0].audioStreams) s.isDefault = false;
    });
    renderApp('/films/1');
    expect(await screen.findByLabelText('Audio')).toHaveDisplayValue('English 5.1, DTS');
  });

  it('shows remembered quality and subtitle choices', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.preferences.quality = 'original';
      f.preferences.subtitle = 113;
    });
    renderApp('/films/1');
    expect(await screen.findByLabelText('Quality')).toHaveDisplayValue('Original');
    expect(screen.getByLabelText('Subtitles')).toHaveDisplayValue('English');
  });

  it('works for a film with no saved preferences at all', async () => {
    filmServer(1, fixtures.heat, (f) => {
      delete f.preferences;
    });
    renderApp('/films/1');
    expect(await screen.findByLabelText('Quality')).toHaveDisplayValue('Auto — Original at home');
    expect(screen.getByRole('link', { name: /Resume from 1:04:31/ })).toBeInTheDocument();
  });

  it('a failed preference save changes nothing on screen', async () => {
    installFetch((method, url) => (url === '/api/films/1/preferences' ? respond(null, 500) : null));
    renderApp('/films/1');
    await userEvent.selectOptions(await screen.findByLabelText('Quality'), 'Original');
    expect(screen.getByLabelText('Quality')).toHaveDisplayValue('Original');
  });
});

describe('FilmDetail watched state', () => {
  it('a watched edition with no position offers Play, not Resume, and can be marked unwatched', async () => {
    const fetchMock = filmServer(1, fixtures.heat, (f) => {
      f.editions[0].watched = true;
      f.editions[0].positionMs = 0;
    });
    renderApp('/films/1');
    expect(await screen.findByRole('link', { name: 'Play' })).toHaveAttribute(
      'href',
      '/films/1/play?edition=11',
    );
    expect(screen.queryByRole('link', { name: /Play from the start/ })).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Mark as unwatched' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(toggle);
    expect(await screen.findByRole('button', { name: 'Mark as watched' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    const post = fetchMock.mock.calls.find((c) => c[0] === '/api/editions/11/watched');
    expect(JSON.parse(post[1].body)).toEqual({ watched: false });
  });

  it('a watched edition being re-watched offers Resume and Play from the start', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].watched = true;
    });
    renderApp('/films/1');
    expect(await screen.findByRole('link', { name: /Resume from 1:04:31/ })).toHaveAttribute(
      'href',
      '/films/1/play?edition=11',
    );
    expect(screen.getByRole('link', { name: /Play from the start/ })).toHaveAttribute(
      'href',
      '/films/1/play?edition=11&start=0',
    );
    expect(screen.getByRole('button', { name: 'Mark as unwatched' })).toBeInTheDocument();
  });

  it('marking a re-watched film as watched flips Resume to Play at once', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].watched = true;
    });
    renderApp('/films/1');
    await screen.findByRole('link', { name: /Resume from 1:04:31/ });
    await userEvent.click(screen.getByRole('button', { name: 'Mark as unwatched' }));
    expect(await screen.findByRole('link', { name: 'Play' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mark as watched' }));
    expect(await screen.findByRole('link', { name: 'Play' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Resume/ })).not.toBeInTheDocument();
  });

  it('marking a half-watched film as watched hides Resume and the time left', async () => {
    installFetch();
    renderApp('/films/1');
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as watched' }));
    expect(await screen.findByRole('link', { name: 'Play' })).toBeInTheDocument();
    expect(screen.queryByText('1h 45m left')).not.toBeInTheDocument();
  });

  it('marking unwatched restarts the film from the beginning', async () => {
    installFetch();
    renderApp('/films/1');
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as watched' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as unwatched' }));
    expect(await screen.findByRole('link', { name: 'Play' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Resume/ })).not.toBeInTheDocument();
  });

  it('the Resume link and Play from the start carry the edition and the dim choice', async () => {
    installFetch();
    renderApp('/films/1');
    expect(await screen.findByRole('link', { name: /Resume from 1:04:31/ })).toHaveAttribute(
      'href',
      '/films/1/play?edition=11',
    );
    expect(screen.getByRole('link', { name: /Play from the start/ })).toHaveAttribute(
      'href',
      '/films/1/play?edition=11&start=0',
    );
    await userEvent.click(screen.getByRole('switch', { name: 'Dim the lights' }));
    expect(screen.getByRole('link', { name: /Play from the start/ })).toHaveAttribute(
      'href',
      '/films/1/play?edition=11&dim=0&start=0',
    );
  });
});

// The closed iPhone Duo's two equal buttons have no room for the full words (iphone-duo-plan.md decision 6).
describe('FilmDetail button words', () => {
  const CLOSED = QUERIES.closed;
  let remove = () => {};
  afterEach(() => remove());

  it.each([
    ['Resume from 1:04:31', 'Resume'],
    ['Play from the start', 'From the start'],
  ])('shows “%s” as “%s” on the closed screen only, under the full name', async (full, short) => {
    installFetch();
    renderApp('/films/1');
    // Another query's: the sheet as it stands anywhere but on the closed screen.
    remove = applyStylesheetAt('(hover: none)', 'detail.css');
    const link = await screen.findByRole('link', { name: full });
    const words = within(link).getByText(short, { exact: true });
    expect(words).not.toBeVisible();
    remove();
    remove = applyStylesheetAt(CLOSED, 'detail.css');
    expect(words).toBeVisible();
    // What is seen is part of what is said (WCAG 2.5.3), and the name has not changed.
    expect(link).toHaveAccessibleName(full);
    expect(full.toLowerCase()).toContain(short.toLowerCase());
  });

  it('shows “Play” for an edition with nothing to resume, named in full', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.editions[0].positionMs = 0;
    });
    renderApp('/films/1');
    remove = applyStylesheetAt(CLOSED, 'detail.css');
    const link = await screen.findByRole('link', { name: 'Play' });
    // The short word, shown here, and the full one, which for this film is the same.
    const [short, full] = within(link).getAllByText('Play', { exact: true });
    expect(short).toBeVisible();
    expect(short).toHaveAttribute('aria-hidden', 'true');
    expect(full).not.toHaveAttribute('aria-hidden');
    expect(within(link).queryByText('Resume')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Play from the start' })).not.toBeInTheDocument();
  });
});

describe('FilmDetail content', () => {
  it('shows year, director, genres, runtime, story, and the director and cast as links', async () => {
    installFetch();
    renderApp('/films/1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Heat' })).toBeInTheDocument();
    expect(metaRows()).toContainEqual(['1995', 'Michael Mann', 'Crime, Thriller']);
    expect(screen.getByText('2h 50m')).toBeInTheDocument();
    expect(screen.getByText(/A meticulous crew of professional thieves/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Story' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Cast' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Michael Mann' })).toHaveAttribute('href', '/people/1');
    expect(screen.getByRole('link', { name: 'Al Pacino' })).toHaveAttribute('href', '/people/10');
  });

  it('leaves out genres, plot and collection a film does not have', async () => {
    filmServer(8, fixtures.wickerMan, (f) => {
      f.genres = [];
      f.overview = '';
      f.collection = null;
    });
    renderApp('/films/8');
    await screen.findByRole('heading', { name: 'The Wicker Man' });
    expect(screen.queryByText(/A devout policeman/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /collection$/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Horror')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Story' })).not.toBeInTheDocument();
  });

  it('labels a letterboxed 1920x796 file 1080p, not 796p', async () => {
    filmServer(8, fixtures.wickerMan, (f) => {
      f.editions[0].file = { width: 1920, height: 796, videoCodec: 'H.264', audioSummary: '5.1' };
    });
    renderApp('/films/8');
    await findMeta('Original file', '1080p H.264', '5.1');
  });

  it('shows no resolution when the file width is unknown, never the height', async () => {
    filmServer(8, fixtures.wickerMan, (f) => {
      f.editions[0].file = { height: 796, videoCodec: 'H.264' };
    });
    renderApp('/films/8');
    await findMeta('Original file', 'H.264');
  });

  it('describes the original file, leaving out what is unknown', async () => {
    filmServer(8, fixtures.wickerMan, (f) => {
      f.editions[0].file = { width: 1280, height: 536 };
    });
    renderApp('/films/8');
    await findMeta('Original file', '720p');
  });

  it('describes an edition split across several files as one: name, part count, runtime, picture', async () => {
    filmServer(8, fixtures.wickerMan, (f) => {
      Object.assign(f.editions[0], { name: 'Extended Edition', parts: 2, runtimeMs: 14_100_000 });
      f.editions[0].file = {
        id: 9,
        width: 1920,
        height: 800,
        videoCodec: 'HEVC',
        audioSummary: '5.1',
      };
    });
    renderApp('/films/8');
    await findMeta('Extended Edition', '2 parts', '3h 55m', '1080p HEVC');
    expect(screen.queryByText(/Original file/)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/part\s*\d|pt\s*\d|cd\s*\d/i);
  });

  it('copes with an edition that has no file details', async () => {
    filmServer(8, fixtures.wickerMan, (f) => {
      delete f.editions[0].file;
    });
    renderApp('/films/8');
    await findMeta('Original file');
  });

  it('leaves out the added date when it is missing or not a date', async () => {
    filmServer(8, fixtures.wickerMan, (f) => {
      f.editions[0].file.addedAt = 'not a date';
    });
    renderApp('/films/8');
    await findMeta('Original file', '1080p HEVC', '2.0');
  });

  it('describes a cast link with the character played', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.cast[0].character = 'Neil McCauley';
    });
    renderApp('/films/1');
    await screen.findByRole('heading', { name: 'Heat' });
    expect(
      screen.getByRole('link', { name: fixtures.heat.cast[0].person.name }),
    ).toHaveAccessibleDescription('Neil McCauley');
  });
});

describe('FilmDetail states', () => {
  it('shows a Loading status, then the film', async () => {
    installFetch();
    renderApp('/films/1');
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Heat' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
  });

  it('shows the error state and Try again loads the film', async () => {
    let fail = true;
    installFetch((m, url) => (url === '/api/films/1' && fail ? respond(null, 500) : null));
    renderApp('/films/1');
    expect(await screen.findByRole('alert')).toHaveTextContent('The projector jammed');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Heat' })).toBeInTheDocument();
  });

  it('offers the remembered edition first', async () => {
    filmServer(6, fixtures.bladeRunner, (f) => {
      f.preferences.editionId = 62;
    });
    renderApp('/films/6');
    expect(await screen.findByRole('button', { name: /^Director's Cut/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      screen.getByRole('link', { name: "Resume Director's Cut from 20:00" }),
    ).toBeInTheDocument();
  });

  it('tags the remembered edition as the default, and keeps the tag there when another is picked', async () => {
    filmServer(6, fixtures.bladeRunner, (f) => {
      f.preferences.editionId = 62;
    });
    renderApp('/films/6');
    const directors = await screen.findByRole('button', { name: /^Director's Cut/ });
    const final = screen.getByRole('button', { name: /^The Final Cut/ });
    expect(directors).toHaveTextContent('Default');
    expect(final).not.toHaveTextContent('Default');

    const theatrical = screen.getByRole('button', { name: /^Theatrical Cut/ });
    await userEvent.click(theatrical);
    expect(theatrical).toHaveAttribute('aria-pressed', 'true');
    expect(theatrical).not.toHaveTextContent('Default');
    expect(directors).toHaveTextContent('Default');
  });

  it('shows no bar and no time left for a part-watched edition of unknown length', async () => {
    filmServer(6, fixtures.bladeRunner, (f) => {
      f.preferences.editionId = 62;
      f.editions[1].runtimeMs = 0;
    });
    renderApp('/films/6');
    expect(
      await screen.findByRole('link', { name: "Resume Director's Cut from 20:00" }),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/\bleft\b|\b0m\b/);
    expect(screen.queryByTestId('film-progress')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Director's Cut/ })).toHaveTextContent('Started');
  });

  it('shows an edition note and falls back to the first edition for an unknown remembered one', async () => {
    filmServer(6, fixtures.bladeRunner, (f) => {
      f.preferences.editionId = 999;
    });
    renderApp('/films/6');
    expect(await screen.findByRole('button', { name: /^The Final Cut/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByText('Restored; the definitive version')).toBeInTheDocument();
  });
});

describe('FilmDetail edition choices', () => {
  it('names each button by its visible parts, comma-joined, leaving missing ones out', async () => {
    filmServer(6, fixtures.bladeRunner, (f) => {
      f.editions[2].runtimeMs = null;
    });
    renderApp('/films/6');

    expect(
      await screen.findByRole('button', {
        name: 'The Final Cut, Default, 2007, 1h 57m, Restored; the definitive version, Not started',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: "Director's Cut, 1992, 1h 56m, No voice-over, 1h 36m left",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Theatrical Cut, 1982, Not started' }),
    ).toBeInTheDocument();
  });

  it('says so on the edition once it is marked as watched', async () => {
    installFetch();
    renderApp('/films/6');
    await userEvent.click(await screen.findByRole('button', { name: /^Director's Cut/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Mark as watched' }));
    expect(screen.getByRole('button', { name: /^Director's Cut/ })).toHaveAccessibleName(
      /, Watched$/,
    );
  });

  it('gives a film with one edition no chooser', async () => {
    installFetch();
    renderApp('/films/1');
    await screen.findByRole('heading', { name: 'Heat' });
    expect(screen.queryByRole('group', { name: 'Edition' })).not.toBeInTheDocument();
  });
});

describe('FilmDetail metadata with parts missing', () => {
  it('leaves out an unknown running time, genres and collection, with no gap or mark', async () => {
    filmServer(8, fixtures.wickerMan, (f) => {
      f.genres = [];
      f.collection = null;
      f.director = null;
      f.editions[0].runtimeMs = null;
    });
    renderApp('/films/8');
    await screen.findByRole('heading', { level: 1 });
    expect(metaRows()).toContainEqual([String(fixtures.wickerMan.year)]);
    expect(screen.queryByText('Runtime')).not.toBeInTheDocument();
    expect(screen.queryByText('Genre')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(new RegExp(`${MIDDOT}|null|undefined|\\b0m\\b`));
  });

  it('leaves an unknown running time out of its edition button, never showing 0m', async () => {
    filmServer(6, fixtures.bladeRunner, (f) => {
      // The server sends 0 for a running time it does not know.
      f.editions[1].runtimeMs = 0;
    });
    renderApp('/films/6');
    const editions = await screen.findByRole('group', { name: 'Edition' });
    expect(metaRows(editions)).toEqual([['2007', '1h 57m'], ['1992'], ['1982', '1h 58m']]);
    expect(editions).not.toHaveTextContent(/\b0m\b/);
  });
});

// The columns are CSS alone (detail.css): the page's own order is what a screen reader and Tab follow at every width.
describe('FilmDetail reading order', () => {
  it('goes from what plays the film to what is read about it, the details last', async () => {
    filmServer(6, fixtures.bladeRunner);
    renderApp('/films/6');
    const inOrder = [
      await screen.findByRole('heading', { level: 1, name: 'Blade Runner' }),
      screen.getByRole('link', { name: 'Play The Final Cut' }),
      screen.getByRole('switch', { name: 'Dim the lights' }),
      screen.getByRole('group', { name: 'Edition' }),
      screen.getByLabelText('Quality'),
      screen.getByRole('heading', { name: 'Story' }),
      screen.getByRole('heading', { name: 'Cast' }),
      screen.getByRole('region', { name: 'Details' }),
    ];
    inOrder.slice(1).forEach((element, at) => {
      expect(inOrder[at].compareDocumentPosition(element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(screen.getByRole('complementary')).toContainElement(inOrder.at(-1));
  });
});

describe('FilmDetail artwork and header', () => {
  // The hero's foot fades into the backdrop's tint and the page starts at its own: two would show as a line.
  it('gives the backdrop and the page under it the same tint', async () => {
    filmServer(1, fixtures.heat, (f) => {
      f.tint = '#2f1e18';
    });
    renderApp('/films/1');
    await screen.findByRole('heading', { name: 'Heat' });
    for (const id of ['film', 'hero-backdrop']) {
      expect(screen.getByTestId(id).style.getPropertyValue('--film-tint'), id).toBe('#2f1e18');
    }
  });

  it('lays the header on the artwork once the film is there, not before', async () => {
    installFetch();
    renderApp('/films/1');
    expect(screen.getByTestId('app')).not.toHaveClass('app--hero');
    await screen.findByRole('heading', { name: 'Heat' });
    expect(screen.getByTestId('app')).toHaveClass('app--hero');
    expect(screen.getByTestId('hero-backdrop')).toBeInTheDocument();
  });

  it.each([
    ['#2A3018', '#2A3018'],
    [null, '#141416'],
    ['red; background: url(x)', '#141416'],
  ])('tints the page from %s as %s', async (tint, used) => {
    filmServer(1, fixtures.heat, (f) => {
      f.tint = tint;
    });
    renderApp('/films/1');
    await screen.findByRole('heading', { name: 'Heat' });
    expect(screen.getByTestId('film').style.getPropertyValue('--film-tint')).toBe(used);
  });
});

describe('FilmDetail from one film to another', () => {
  const ALIEN = { id: 1, name: 'Alien Collection' };
  const inCollection = (fixture, tint) => ({
    ...structuredClone(fixture),
    collection: ALIEN,
    tint,
  });
  const collection = {
    ...fixtures.collection,
    parts: [{ owned: true, film: { ...fixtures.collection.parts[0].film, id: 6 } }],
  };

  it('keeps nothing of the film left behind: not its choices or its tint', async () => {
    const films = {
      '/api/films/1': inCollection(fixtures.heat, '#402020'),
      '/api/films/6': inCollection(fixtures.bladeRunner, '#203040'),
      '/api/collections/1': collection,
    };
    installFetch((method, url) => (films[url] ? respond(films[url]) : null));
    renderApp('/films/1');
    await userEvent.click(await screen.findByRole('switch', { name: 'Dim the lights' }));
    await userEvent.selectOptions(screen.getByLabelText('Quality'), 'Original');

    await userEvent.click(await screen.findByRole('link', { name: 'Alien, 1979, watched' }));

    expect(await screen.findByRole('heading', { name: 'Blade Runner' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Heat' })).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Dim the lights' })).toBeChecked();
    expect(screen.getByLabelText('Quality')).toHaveDisplayValue('Auto — Original at home');
    expect(screen.getByTestId('film').style.getPropertyValue('--film-tint')).toBe('#203040');
  });
});

describe('FilmDetail and its own poster in the collection', () => {
  const ALIEN = { id: 1, name: 'Alien Collection' };
  const [alien] = fixtures.collection.parts;

  /** Heat in a collection holding only itself, the server remembering what it was last told. */
  function serve({ fails = false } = {}) {
    let watched = false;
    return installFetch((method, url, init) => {
      if (url === '/api/films/1') return respond({ ...fixtures.heat, collection: ALIEN });
      if (url.endsWith('/watched')) {
        if (fails) return respond(null, 500);
        watched = JSON.parse(init.body).watched;
        return respond(null, 204);
      }
      if (url !== '/api/collections/1') return null;
      const film = { ...alien.film, id: 1, title: 'Heat', year: 1995, watched };
      return respond({ ...fixtures.collection, parts: [{ owned: true, film }] });
    });
  }
  const asks = (fetchMock) => fetchMock.mock.calls.filter((c) => c[0] === '/api/collections/1');

  it('follows the film being marked as watched, and back again', async () => {
    serve();
    renderApp('/films/1');
    await screen.findByRole('link', { name: 'Heat, 1995' });
    await userEvent.click(screen.getByRole('button', { name: 'Mark as watched' }));
    expect(await screen.findByRole('link', { name: 'Heat, 1995, watched' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mark as unwatched' }));
    expect(await screen.findByRole('link', { name: 'Heat, 1995' })).toBeInTheDocument();
  });

  it('leaves the poster as it was, and asks for nothing, when the change fails', async () => {
    const fetchMock = serve({ fails: true });
    renderApp('/films/1');
    await screen.findByRole('link', { name: 'Heat, 1995' });
    await userEvent.click(screen.getByRole('button', { name: 'Mark as watched' }));
    // The button goes back once the refusal is in.
    expect(await screen.findByRole('button', { name: 'Mark as watched' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Heat, 1995' })).toBeInTheDocument();
    expect(asks(fetchMock)).toHaveLength(1);
  });
});
