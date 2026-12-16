import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client.js';
import { FULL_KEY, SUBTITLE_OFF } from '../player/tracks.js';
import {
  Changed,
  driftLine,
  driftUndoable,
  fileTools,
  filmFiles,
  kindTag,
  retimeTool,
  shownDownloadKind,
  shownFileKind,
  wrongProblem,
} from './subtitleFix.js';
import { subtitlesWrong } from './subtitleFixCopy.js';

const row = (over = {}) => ({
  id: 1,
  filmId: 6,
  editionId: 61,
  kind: 'FORCED',
  origin: 'OPENSUBTITLES',
  served: true,
  ownerAttached: false,
  verified: false,
  ...over,
});

describe('kindTag', () => {
  it('says Full or Forced', () => {
    expect(kindTag(row({ kind: 'FULL' }))).toBe('Full');
    expect(kindTag(row({ kind: 'FORCED' }))).toBe('Forced');
  });
});

describe('filmFiles', () => {
  it('keeps the rows that sit under the film, in the server’s order, and leaves the unattached out', () => {
    const rows = [
      row({ id: 1 }),
      row({ id: 2, filmId: 7 }),
      row({ id: 3, filmId: null }),
      row({ id: 4 }),
    ];

    expect(filmFiles(rows, 6).map((r) => r.id)).toEqual([1, 4]);
  });
});

describe('fileTools', () => {
  it('offers "Use my file instead" only for an owner file a download replaced that is not yet chosen', () => {
    expect(fileTools(row({ replacedByDownload: true })).useMine).toBe(true);
    expect(fileTools(row({ replacedByDownload: true, verified: true })).useMine).toBe(false);
    expect(fileTools(row({ replacedByDownload: false })).useMine).toBe(false);
    expect(fileTools(row({})).useMine).toBe(false);
  });

  it('offers "Let CineFilm decide" only for a file the owner attached by hand', () => {
    expect(fileTools(row({ ownerAttached: true })).letDecide).toBe(true);
    expect(fileTools(row({ ownerAttached: false })).letDecide).toBe(false);
  });

  it('offers "Delete this download" only for an OpenSubtitles download, never the owner’s file', () => {
    expect(fileTools(row({ origin: 'OPENSUBTITLES' })).deleteDownload).toBe(true);
    expect(fileTools(row({ origin: 'FILE' })).deleteDownload).toBe(false);
  });

  it('always offers "Preview lines"', () => {
    expect(fileTools(row({ origin: 'FILE' })).preview).toBe(true);
  });

  describe('"Looks right" (Admin’s old rule)', () => {
    it('is offered for a forced file under a film that is not yet checked', () => {
      expect(fileTools(row({})).looksRight).toBe(true);
      expect(fileTools(row({ origin: 'FILE' })).looksRight).toBe(true);
    });

    it('is not offered for a full subtitle, which has no checks', () => {
      expect(fileTools(row({ kind: 'FULL' })).looksRight).toBe(false);
      expect(fileTools(row({ kind: 'FULL', verified: true })).undoCheck).toBe(false);
    });

    it('is not offered for a file that sits under no film', () => {
      expect(fileTools(row({ filmId: null })).looksRight).toBe(false);
      expect(fileTools(row({ filmId: null, verified: true })).undoCheck).toBe(false);
    });

    it('is not offered once checked; the check can be undone instead', () => {
      const tools = fileTools(row({ verified: true }));

      expect(tools.looksRight).toBe(false);
      expect(tools.undoCheck).toBe(true);
    });

    it('is left to "Use my file instead" for a replaced owner file, never both', () => {
      const replaced = fileTools(row({ origin: 'FILE', replacedByDownload: true }));

      expect(replaced.useMine).toBe(true);
      expect(replaced.looksRight).toBe(false);
      // Once chosen it reads as checked, with an undo that brings "Use my file instead" back.
      const chosen = fileTools(row({ origin: 'FILE', replacedByDownload: true, verified: true }));
      expect(chosen.useMine).toBe(false);
      expect(chosen.undoCheck).toBe(true);
    });
  });
});

describe('shownDownloadKind', () => {
  const base = { streams: [], forcedSubtitle: null, fullSubtitle: null };
  const download = { source: 'DOWNLOAD', version: 1 };
  const sidecar = { source: 'SIDECAR', version: 1 };

  it('names FULL while the chosen full subtitle is a download', () => {
    expect(shownDownloadKind({ ...base, choice: FULL_KEY, fullSubtitle: download })).toBe('FULL');
  });

  it('names FORCED while Off shows the forced subtitle and it is a download', () => {
    expect(shownDownloadKind({ ...base, choice: SUBTITLE_OFF, forcedSubtitle: download })).toBe(
      'FORCED',
    );
  });

  it('names nothing for the owner’s files', () => {
    expect(shownDownloadKind({ ...base, choice: FULL_KEY, fullSubtitle: sidecar })).toBeNull();
    expect(
      shownDownloadKind({ ...base, choice: SUBTITLE_OFF, forcedSubtitle: sidecar }),
    ).toBeNull();
  });

  it('names nothing when a stream is chosen, even if the edition has downloaded subtitles', () => {
    expect(
      shownDownloadKind({
        choice: 113,
        streams: [{ id: 113, index: 3, language: 'English', forced: false }],
        forcedSubtitle: download,
        fullSubtitle: download,
      }),
    ).toBeNull();
  });

  it('names the forced download, not the full one, while Off is chosen', () => {
    expect(
      shownDownloadKind({
        ...base,
        choice: SUBTITLE_OFF,
        forcedSubtitle: download,
        fullSubtitle: download,
      }),
    ).toBe('FORCED');
  });

  it('names nothing when Off shows nothing', () => {
    expect(shownDownloadKind({ ...base, choice: SUBTITLE_OFF, fullSubtitle: download })).toBeNull();
  });
});

describe('shownFileKind', () => {
  const base = { streams: [], forcedSubtitle: null, fullSubtitle: null };
  const download = { source: 'DOWNLOAD', version: 1 };
  const sidecar = { source: 'SIDECAR', version: 1 };

  it.each([
    ['the owner’s full file', { choice: FULL_KEY, fullSubtitle: sidecar }, 'FULL'],
    ['a downloaded full file', { choice: FULL_KEY, fullSubtitle: download }, 'FULL'],
    [
      'the owner’s forced file while Off',
      { choice: SUBTITLE_OFF, forcedSubtitle: sidecar },
      'FORCED',
    ],
    [
      'a downloaded forced file while Off',
      { choice: SUBTITLE_OFF, forcedSubtitle: download },
      'FORCED',
    ],
  ])('names the kind for %s', (_name, over, kind) => {
    expect(shownFileKind({ ...base, ...over })).toBe(kind);
  });

  it('names nothing for an embedded stream, even when files exist', () => {
    expect(
      shownFileKind({
        choice: 113,
        streams: [{ id: 113, index: 3, language: 'English', forced: false }],
        forcedSubtitle: download,
        fullSubtitle: sidecar,
      }),
    ).toBeNull();
  });

  it('names nothing when Off shows nothing, or the full choice has no full file', () => {
    expect(shownFileKind({ ...base, choice: SUBTITLE_OFF, fullSubtitle: sidecar })).toBeNull();
    expect(shownFileKind({ ...base, choice: FULL_KEY })).toBeNull();
  });
});

describe('wrongProblem', () => {
  it('shows the server’s own words for a refused request', () => {
    const text = 'Only a subtitle downloaded from OpenSubtitles can be removed';

    expect(wrongProblem(new ApiError(400, text, { error: text }))).toBe(text);
  });

  it('says the subtitle changed when another download plays now', () => {
    expect(wrongProblem(new Changed())).toBe(subtitlesWrong.changed);
  });

  it.each([
    [
      'a 409 while a scan runs',
      new ApiError(409, 'A scan is running', { error: 'A scan is running' }),
    ],
    ['a 400 with no text', new ApiError(400, null, null)],
    ['a network failure', new TypeError('Failed to fetch')],
  ])('says one plain line for %s', (_name, failure) => {
    expect(wrongProblem(failure)).toBe(subtitlesWrong.failed);
  });
});

describe('retimeTool', () => {
  it('maps the server’s action: DONT to "dont", RETIME to "retime"', () => {
    expect(retimeTool(row({ retimeAction: 'DONT' }))).toBe('dont');
    expect(retimeTool(row({ retimeAction: 'RETIME' }))).toBe('retime');
  });

  it('is "retime" for a hand-timed file the server says is not retimed', () => {
    const handTimed = row({
      retime: null,
      retimedBy: null,
      offsetSource: 'OWNER',
      rateLine: 'Not retimed: its timing was set by hand; it may drift',
      retimeAction: 'RETIME',
    });

    expect(retimeTool(handTimed)).toBe('retime');
  });

  it('is null when the server offers nothing, and for an owner’s file', () => {
    expect(retimeTool(row({ retimeAction: null }))).toBeNull();
    expect(retimeTool(row({}))).toBeNull();
    expect(retimeTool(row({ origin: 'FILE', retimeAction: 'DONT' }))).toBeNull();
  });
});

describe('driftLine', () => {
  const drift = (over = {}) => ({
    direction: 'SLOW',
    percent: 4,
    corrected: true,
    reason: null,
    ...over,
  });
  const MIN = 60_000;
  const THREE_HOURS = 180 * MIN; // 4% of it is 7.2 minutes
  const line = (over, runtimeMs = 84 * MIN * 25) =>
    driftLine(row({ drift: drift(over) }), runtimeMs);

  it('says a corrected flag in the owner’s words, late or early', () => {
    expect(line({})).toBe(
      'Subtitles drifted late (about 84 minutes by the end); CineFilm has fixed their timing.',
    );
    expect(line({ direction: 'FAST' }, 100 * MIN)).toBe(
      'Subtitles drifted early (about 4 minutes by the end); CineFilm has fixed their timing.',
    );
  });

  it.each([
    ['REPORT_ONLY', 'not fixed yet, as the drift check only reports'],
    ['PENDING', 'not fixed yet: it will be at the next daily retime'],
    ['RETIME_OFF', 'not fixed: you turned retiming off for this file'],
    ['FITS_AS_IS', 'not fixed: you said it fits as it is'],
    ['YOUR_TIMING', 'not fixed: you set this file’s timing yourself'],
    ['UNDONE', 'not fixed: you undid the fix'],
  ])('gives the reason for %s, late and early', (reason, words) => {
    expect(line({ corrected: false, reason }, 100 * MIN)).toBe(
      `Subtitles drift late (about 4 minutes by the end); ${words}.`,
    );
    expect(line({ corrected: false, reason, direction: 'FAST' }, 100 * MIN)).toBe(
      `Subtitles drift early (about 4 minutes by the end); ${words}.`,
    );
  });

  it('says "not fixed" with no reason for a code it does not know', () => {
    expect(line({ corrected: false, reason: 'NEW_ONE' }, 100 * MIN)).toBe(
      'Subtitles drift late (about 4 minutes by the end); not fixed.',
    );
  });

  it('rounds the minutes to the nearest whole one, a half going up', () => {
    // 50 min x 5% = 2.5 -> 3; 49 min x 5% = 2.45 -> 2
    expect(line({ percent: 5 }, 50 * MIN)).toContain('(about 3 minutes by the end)');
    expect(line({ percent: 5 }, 49 * MIN)).toContain('(about 2 minutes by the end)');
    expect(line({}, THREE_HOURS)).toContain('(about 7 minutes by the end)');
  });

  it('says "less than a minute" under one, and "about 1 minute" at exactly one', () => {
    expect(line({ percent: 1 }, 49 * MIN)).toContain('(less than a minute by the end)');
    expect(line({ percent: 1 }, 50 * MIN)).toContain('(about 1 minute by the end)');
    expect(line({ percent: 1 }, 149 * MIN)).toContain('(about 1 minute by the end)');
  });

  it('drops the parenthesis when the running time is not known', () => {
    const expected = 'Subtitles drifted late; CineFilm has fixed their timing.';
    expect(driftLine(row({ drift: drift() }))).toBe(expected);
    expect(driftLine(row({ drift: drift() }), null)).toBe(expected);
    expect(driftLine(row({ drift: drift() }), 0)).toBe(expected);
    expect(line({ percent: null }, 100 * MIN)).toBe(expected);
  });

  it('gives no line for a row the server did not flag', () => {
    expect(driftLine(row())).toBeNull();
    expect(driftLine(row({ drift: null }))).toBeNull();
  });

  it('keeps a direction it does not know as it came', () => {
    expect(line({ direction: 'SIDEWAYS' }, 100 * MIN)).toBe(
      'Subtitles drifted SIDEWAYS (about 4 minutes by the end); CineFilm has fixed their timing.',
    );
    expect(line({ direction: 'SIDEWAYS', corrected: false, reason: 'UNDONE' }, 100 * MIN)).toBe(
      'Subtitles drift SIDEWAYS (about 4 minutes by the end); not fixed: you undid the fix.',
    );
  });
});

describe('driftUndoable', () => {
  it('offers Undo while the line shows and the owner has not undone it', () => {
    expect(driftUndoable(row({ drift: { corrected: true, reason: null } }))).toBe(true);
    expect(driftUndoable(row({ drift: { corrected: false, reason: 'REPORT_ONLY' } }))).toBe(true);
  });

  it('offers none once undone, or with no line', () => {
    expect(driftUndoable(row({ drift: { corrected: false, reason: 'UNDONE' } }))).toBe(false);
    expect(driftUndoable(row())).toBe(false);
    expect(driftUndoable(row({ drift: null }))).toBe(false);
  });
});
