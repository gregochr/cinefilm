import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client.js';
import adminEditions from '../test/fixtures/admin-editions.json';
import {
  NEW,
  PART_OPTIONS,
  buildRequest,
  describeModel,
  fileMeta,
  footNote,
  initialModel,
  saveProblem,
  setDefault,
  setEdition,
  setNewName,
  setNot,
  setPart,
  splitName,
} from './editEditions.js';

const towers = () => initialModel(adminEditions);

describe('fileMeta', () => {
  it('reads runtime, resolution, codec and size', () => {
    expect(fileMeta(adminEditions.files[0])).toEqual([
      '1h 54m',
      '1080p',
      'HEVC',
      '14.2 GB',
      '14 Nov 2026, 09:12',
    ]);
    expect(fileMeta(adminEditions.files[1])).toEqual([
      '2h 1m',
      '1080p',
      'HEVC',
      '15.0 GB',
      '1 Jul 2026, 09:05',
    ]);
    expect(fileMeta(adminEditions.files[2])).toEqual(['2h 59m', '1080p', 'HEVC', '11.8 GB']);
  });

  it('leaves out what is unknown and shows small files in megabytes', () => {
    expect(fileMeta({ durationMs: 0, width: null, videoCodec: null, sizeBytes: null })).toEqual([]);
    expect(
      fileMeta({ durationMs: 45 * 60000, width: 1280, videoCodec: 'H.264', sizeBytes: 650e6 }),
    ).toEqual(['45m', '720p', 'H.264', '650 MB']);
  });
});

describe('fileMeta size', () => {
  const base = { durationMs: 0, width: null, videoCodec: null };

  it('leaves out a size that is missing, zero or negative', () => {
    expect(fileMeta(base)).toEqual([]);
    expect(fileMeta({ ...base, sizeBytes: 0 })).toEqual([]);
    expect(fileMeta({ ...base, sizeBytes: -5e6 })).toEqual([]);
  });

  it('changes from megabytes to gigabytes at exactly a thousand million bytes', () => {
    expect(fileMeta({ ...base, sizeBytes: 999999999 })).toEqual(['1000 MB']);
    expect(fileMeta({ ...base, sizeBytes: 1e9 })).toEqual(['1.0 GB']);
  });
});

describe('fileMeta modified time', () => {
  const base = { durationMs: 0, width: null, videoCodec: null, sizeBytes: null };

  it('shows the time in Europe/London, summer time included, with a day without a leading zero', () => {
    expect(fileMeta({ ...base, modifiedAt: '2026-11-04T09:12:00Z' })).toEqual([
      '4 Nov 2026, 09:12',
    ]);
    expect(fileMeta({ ...base, modifiedAt: '2026-07-01T08:05:00Z' })).toEqual([
      '1 Jul 2026, 09:05',
    ]);
    expect(fileMeta({ ...base, modifiedAt: '2026-11-14T09:12:00Z' })).toEqual([
      '14 Nov 2026, 09:12',
    ]);
    expect(fileMeta({ ...base, modifiedAt: '2026-09-14T09:12:00Z' })).toEqual([
      '14 Sep 2026, 10:12',
    ]);
  });

  it('leaves it out when it is null, missing or not a date', () => {
    expect(fileMeta({ ...base, sizeBytes: 650e6, modifiedAt: null })).toEqual(['650 MB']);
    expect(fileMeta({ ...base, sizeBytes: 650e6 })).toEqual(['650 MB']);
    expect(fileMeta({ ...base, sizeBytes: 650e6, modifiedAt: 'yesterday' })).toEqual(['650 MB']);
  });
});

describe('splitName', () => {
  it('always keeps the last 22 characters whole', () => {
    const name = adminEditions.files[0].fileName;
    const { head, tail } = splitName(name);
    expect(tail).toBe('ded Edition} - pt1.m4v');
    expect(tail).toHaveLength(22);
    expect(head + tail).toBe(name);
  });

  it('does not cut a name of 22 characters or fewer, and cuts one of 23', () => {
    expect(splitName('a'.repeat(22))).toEqual({ head: '', tail: 'a'.repeat(22) });
    expect(splitName('b' + 'a'.repeat(22))).toEqual({ head: 'b', tail: 'a'.repeat(22) });
  });
});

describe('PART_OPTIONS', () => {
  it('is Single file then Part 1 to 8', () => {
    expect(PART_OPTIONS.map((o) => o.label)).toEqual([
      'Single file',
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `Part ${n}`),
    ]);
    expect(PART_OPTIONS[0].value).toBe('single');
    expect(PART_OPTIONS[8].value).toBe('8');
  });
});

describe('initialModel', () => {
  it('applies the suggestion: each file in its edition and part, the default named', () => {
    const model = towers();

    expect(model.fixed).toEqual([
      { key: 'e0', id: 101, name: 'Extended Edition' },
      { key: 'e1', id: 103, name: 'Theatrical Cut' },
    ]);
    expect(model.rows[11]).toEqual({ edition: 'e0', newName: '', part: '1', not: false });
    expect(model.rows[12]).toEqual({ edition: 'e0', newName: '', part: '2', not: false });
    expect(model.rows[13]).toEqual({ edition: 'e1', newName: '', part: 'single', not: false });
    expect(model.def).toBe('Theatrical Cut');
    expect(model.reason).toBe('From the edition tags and part numbers');
    expect(model.current).toEqual({ 11: 101, 12: 102, 13: 103 });
  });

  it('puts the files the suggestion says are not this film in Not this film, back-able into the first edition', () => {
    const model = initialModel({
      ...adminEditions,
      suggestion: {
        ...adminEditions.suggestion,
        notThisFilm: [13],
        editions: [adminEditions.suggestion.editions[0]],
      },
    });

    expect(model.rows[13]).toEqual({ edition: 'e0', newName: '', part: 'single', not: true });
  });

  it('starts a file the suggestion does not mention in the first edition, kept with this film', () => {
    const model = initialModel({
      ...adminEditions,
      suggestion: {
        ...adminEditions.suggestion,
        editions: [{ ...adminEditions.suggestion.editions[0], files: [{ fileId: 11, part: 1 }] }],
      },
    });

    expect(model.rows[12]).toEqual({ edition: 'e0', newName: '', part: 'single', not: false });
  });

  it('falls back to the first edition for the default, and to no edition when there are none', () => {
    const noDefault = initialModel({
      ...adminEditions,
      suggestion: { ...adminEditions.suggestion, defaultName: null },
    });
    expect(noDefault.def).toBe('Extended Edition');

    const none = initialModel({
      files: adminEditions.files,
      suggestion: { reason: '', editions: [], notThisFilm: [], defaultName: null },
    });
    expect(none.def).toBe('');
    expect(none.rows[11].edition).toBe(NEW);
  });
});

describe('edits', () => {
  it('put a file in an edition, new or existing, clearing any typed name', () => {
    let model = setNewName(setEdition(towers(), 13, NEW), 13, 'Cinema');
    expect(model.rows[13]).toMatchObject({ edition: NEW, newName: 'Cinema' });
    model = setEdition(model, 13, 'e0');
    expect(model.rows[13]).toMatchObject({ edition: 'e0', newName: '' });
  });

  it('keep a typed name to 32 characters', () => {
    const model = setNewName(setEdition(towers(), 13, NEW), 13, 'x'.repeat(40));
    expect(model.rows[13].newName).toBe('x'.repeat(32));
  });

  it('set the part, mark Not this film and back, and choose the default', () => {
    let model = setPart(towers(), 12, '3');
    expect(model.rows[12].part).toBe('3');
    model = setNot(model, 12, true);
    expect(model.rows[12].not).toBe(true);
    model = setNot(model, 12, false);
    expect(model.rows[12]).toMatchObject({ not: false, edition: 'e0', part: '3' });
    expect(setDefault(model, 'Extended Edition').def).toBe('Extended Edition');
  });

  it('never change the model they were given', () => {
    const model = towers();
    const before = JSON.stringify(model);
    setPart(model, 12, '3');
    setNot(model, 12, true);
    setEdition(model, 12, NEW);
    expect(JSON.stringify(model)).toBe(before);
  });
});

describe('buildRequest', () => {
  it('is the arrangement as the server takes it: groups in file order, parts, default, not this film', () => {
    expect(buildRequest(towers())).toEqual({
      editions: [
        {
          id: 101,
          name: 'Extended Edition',
          default: false,
          files: [
            { fileId: 11, part: 1 },
            { fileId: 12, part: 2 },
          ],
        },
        { id: 103, name: 'Theatrical Cut', default: true, files: [{ fileId: 13, part: null }] },
      ],
      notThisFilm: [],
    });
  });

  it('sorts a group by part and leaves out the files marked Not this film', () => {
    let model = setPart(setPart(towers(), 11, '2'), 12, '1');
    model = setNot(model, 13, true);
    const request = buildRequest(model);

    expect(request.editions).toHaveLength(1);
    expect(request.editions[0].files).toEqual([
      { fileId: 12, part: 1 },
      { fileId: 11, part: 2 },
    ]);
    expect(request.notThisFilm).toEqual([13]);
    expect(request.editions[0].default).toBe(false);
  });

  it('a new edition that takes over an emptied one is that edition renamed and keeps its id', () => {
    const model = setNewName(setEdition(towers(), 13, NEW), 13, ' Cinema Cut ');
    const request = buildRequest(setDefault(model, 'Cinema Cut'));

    expect(request.editions[1]).toEqual({
      id: 103,
      name: 'Cinema Cut',
      default: true,
      files: [{ fileId: 13, part: null }],
    });
  });

  it('a new edition made of files from several editions adopts the one holding most (lower id on a tie)', () => {
    let model = setEdition(setEdition(towers(), 11, NEW), 12, NEW);
    model = setNewName(setNewName(model, 11, 'Whole'), 12, 'Whole');
    model = setEdition(model, 13, 'e1');
    // 11 was in edition 101, 12 in 102: one file each, so the lower id wins and the other is left to be deleted.
    expect(buildRequest(model).editions[0]).toMatchObject({ id: 101, name: 'Whole' });
  });

  it('a new edition with no history stays new, and an edition already in use is not adopted twice', () => {
    let model = setEdition(setEdition(towers(), 13, NEW), 12, NEW);
    model = setNewName(setNewName(model, 13, 'A'), 12, 'B');
    const request = buildRequest(model);
    const ids = request.editions.map((e) => e.id);

    expect(ids).toEqual([101, 102, 103]);
    expect(new Set(ids).size).toBe(3);

    const none = setEdition(initialModel(adminEditions), 13, NEW);
    const fresh = { ...none, current: { 11: 101, 12: 102, 13: 101 } };
    expect(buildRequest(setNewName(fresh, 13, 'C')).editions[1].id).toBe(null);
  });

  it('lists a single file before the numbered parts of its edition, whatever the file order', () => {
    const model = setPart(setPart(towers(), 11, '2'), 12, 'single');
    expect(buildRequest(model).editions[0].files).toEqual([
      { fileId: 12, part: null },
      { fileId: 11, part: 2 },
    ]);
  });

  describe('a new edition takes the history of the existing edition holding most of its files', () => {
    // All three files in one new edition, so the only question is which old edition it is.
    const whole = (current, not = []) => {
      let model = setEdition(setEdition(setEdition(towers(), 11, NEW), 12, NEW), 13, NEW);
      model = [11, 12, 13].reduce((m, id) => setNewName(m, id, 'Whole'), model);
      model = not.reduce((m, id) => setNot(m, id, true), model);
      return { ...model, current };
    };

    it('is the one with the most files, whichever the files come in', () => {
      expect(buildRequest(whole({ 11: 3, 12: 7, 13: 7 })).editions[0].id).toBe(7);
      expect(buildRequest(whole({ 11: 7, 12: 7, 13: 3 })).editions[0].id).toBe(7);
    });

    it('is the lower id on a tie, whichever it comes first', () => {
      expect(buildRequest(whole({ 11: 9, 12: 4 }, [13])).editions[0].id).toBe(4);
      expect(buildRequest(whole({ 11: 4, 12: 9 }, [13])).editions[0].id).toBe(4);
    });

    it('is taken by one new edition only', () => {
      let model = setEdition(setEdition(setEdition(towers(), 11, NEW), 12, NEW), 13, NEW);
      model = setNewName(setNewName(setNewName(model, 11, 'A'), 12, 'A'), 13, 'B');
      model = { ...model, current: { 11: 5, 12: 5, 13: 5 } };
      expect(buildRequest(model).editions.map((e) => [e.name, e.id])).toEqual([
        ['A', 5],
        ['B', null],
      ]);
    });
  });

  it('a blank-named group is never the default', () => {
    const model = setDefault(setEdition(towers(), 13, NEW), '');
    const request = buildRequest(model);
    expect(request.editions[1].name).toBe('');
    expect(request.editions[1].default).toBe(false);
  });
});

describe('describeModel', () => {
  it('describes the typical arrangement: groups with summaries, radios, no errors', () => {
    const view = describeModel(towers());

    expect(view.errorCount).toBe(0);
    expect(view.groups.map((g) => [g.name, g.label, g.summary])).toEqual([
      ['Extended Edition', 'Edition Extended Edition', ['2 parts', '3h 55m']],
      ['Theatrical Cut', 'Edition Theatrical Cut', ['single file', '2h 59m']],
    ]);
    expect(view.defaults).toEqual([
      { name: 'Extended Edition', meta: ['2 parts', '3h 55m'], on: false },
      { name: 'Theatrical Cut', meta: ['single file', '2h 59m'], on: true },
    ]);
    expect(view.notRows).toEqual([]);
    expect(view.groups[0].rows.map((r) => r.file.id)).toEqual([11, 12]);
  });

  it('a lone file set to a part is "1 part"', () => {
    const view = describeModel(setPart(setNot(towers(), 12, true), 11, '1'));
    expect(view.groups[0].summary).toEqual(['1 part', '1h 54m']);
  });

  it('regroups live: a file moved to another edition leaves the totals of both behind', () => {
    const view = describeModel(setEdition(towers(), 12, 'e1'));

    expect(view.groups[0].summary).toEqual(['1 part', '1h 54m']);
    expect(view.groups[1].summary).toEqual(['2 parts', '5h 0m']);
    expect(view.groups[1].error).toBe(
      'Single file only works when an edition has one file — give each file a part number.',
    );
    expect(view.groups[1].partsInError).toBe(true);
    expect(view.errorCount).toBe(1);
  });

  it('puts a name problem beside the new-name field, and a part problem under the heading', () => {
    const named = setNewName(setEdition(towers(), 13, NEW), 13, 'extended edition');
    const view = describeModel(named);

    expect(view.groups[1].rows[0].isNew).toBe(true);
    expect(view.groups[1].rows[0].nameError).toBe(
      'Another edition is already called Extended Edition.',
    );
    expect(view.groups[1].error).toBe('');
    expect(describeModel(setEdition(towers(), 13, NEW)).groups[1].rows[0].nameError).toBe(
      'Give this edition a name.',
    );
    expect(describeModel(setEdition(towers(), 13, NEW)).groups[1].name).toBe('(unnamed)');

    const parts = describeModel(setPart(towers(), 12, '3'));
    expect(parts.groups[0].error).toBe('Parts 1 and 3 — part 2 is missing.');
  });

  it('a name problem on a group with no new-name field is said under its heading', () => {
    const model = towers();
    const odd = { ...model, fixed: [model.fixed[0], { key: 'e1', id: 103, name: '' }] };
    expect(describeModel(odd).groups[1].error).toBe('Give this edition a name.');
    // The row has no new-name field to carry it, so the heading says it alone.
    expect(describeModel(odd).groups[1].rows[0].nameError).toBe('');
  });

  it('says so when the default edition is gone or nothing is kept', () => {
    const gone = describeModel(setNot(towers(), 13, true));
    expect(gone.noDefault).toBe('Choose a default edition.');
    expect(gone.notRows.map((f) => f.id)).toEqual([13]);
    expect(gone.errorCount).toBe(1);

    let all = towers();
    [11, 12, 13].forEach((id) => {
      all = setNot(all, id, true);
    });
    const none = describeModel(all);
    expect(none.noEditions).toBe('Keep at least one file with this film.');
    expect(none.noDefault).toBe('');
    expect(none.defaults).toEqual([]);
  });

  it('counts every problem and keeps the server errors until they are cleared, without repeating its own', () => {
    const model = setPart(setPart(towers(), 12, '3'), 13, '2');
    const view = describeModel(model, [
      { field: 'editions[0].parts', message: 'Parts 1 and 3 — part 2 is missing.' },
      { field: 'files', message: 'Every file has to be in an edition or marked Not this film.' },
    ]);

    expect(view.errorCount).toBe(3);
    expect(view.other).toEqual(['Every file has to be in an edition or marked Not this film.']);
  });
});

describe('describeModel with the server’s errors', () => {
  // A new, unnamed edition: the client says 'Give this edition a name.' on editions[1].name (and the default is gone).
  const unnamed = () => setEdition(towers(), 13, NEW);
  const own = describeModel(unnamed()).errorCount;
  const client = { field: 'editions[1].name', message: 'Give this edition a name.' };

  it('counts a server error that is the client’s own once', () => {
    expect(describeModel(unnamed(), [client]).errorCount).toBe(own);
  });

  it('counts a server error on the same field with other words, and one with the same words on another field', () => {
    expect(describeModel(unnamed(), [{ ...client, message: 'Too long.' }]).errorCount).toBe(
      own + 1,
    );
    expect(describeModel(unnamed(), [{ ...client, field: 'editions[0].name' }]).errorCount).toBe(
      own + 1,
    );
  });
});

describe('footNote', () => {
  it('says loading, how many problems to fix, or that state is kept', () => {
    expect(footNote(true, 0)).toBe('Loading files…');
    expect(footNote(false, 1)).toBe('Fix 1 problem to save.');
    expect(footNote(false, 2)).toBe('Fix 2 problems to save.');
    expect(footNote(false, 0)).toBe(
      'Resume positions and watched state are kept for each edition.',
    );
  });
});

describe('saveProblem', () => {
  it('names a running scan on a 409', () => {
    expect(saveProblem(new ApiError(409))).toEqual({
      text: 'A library scan is running — try again when it finishes. Your changes are still here.',
      fieldErrors: [],
    });
  });

  it('shows the server’s own words on a 409, ending the sentence, and keeps the changes line', () => {
    expect(
      saveProblem(
        new ApiError(409, undefined, { error: 'The library is busy; try again in a moment' }),
      ),
    ).toEqual({
      text: 'The library is busy; try again in a moment. Your changes are still here.',
      fieldErrors: [],
    });
    expect(saveProblem(new ApiError(409, undefined, { error: 'A scan is running' })).text).toBe(
      'A library scan is running — try again when it finishes. Your changes are still here.',
    );
  });

  it('takes the first message and the field errors from a 400', () => {
    const errors = [
      { field: 'default', message: 'Choose a default edition.' },
      { field: 'editions', message: 'Keep at least one file with this film.' },
    ];
    expect(saveProblem(new ApiError(400, undefined, { error: 'x', errors }))).toEqual({
      text: 'Choose a default edition. Your changes are still here.',
      fieldErrors: errors,
    });
  });

  it('falls back to the generic line for anything else, a 400 with no field errors included', () => {
    const generic = { text: 'Something went wrong — try again.', fieldErrors: [] };
    expect(saveProblem(new ApiError(500))).toEqual(generic);
    expect(
      saveProblem(new ApiError(500, undefined, { errors: [{ field: 'default', message: 'x' }] })),
    ).toEqual(generic);
    expect(saveProblem(new ApiError(400))).toEqual(generic);
    expect(saveProblem(new ApiError(400, undefined, { error: 'x', errors: [] }))).toEqual(generic);
    expect(saveProblem(new Error('network'))).toEqual(generic);
    expect(saveProblem(undefined)).toEqual(generic);
  });
});
