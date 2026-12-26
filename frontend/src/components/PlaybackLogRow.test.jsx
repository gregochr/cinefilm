import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../state/adminContext.js';
import { fixtures } from '../test/mockApi.jsx';
import { metaRows, partsOf } from '../test/meta.js';
import PlaybackLogRow from './PlaybackLogRow.jsx';

const [, HEAT_TRAIN, , UNPLAYED] = fixtures.adminPlaybackHealth.playbacks;
const remove = {
  openId: null,
  busy: false,
  deleting: false,
  problemFor: () => null,
  onOpen: vi.fn(),
  onKeep: vi.fn(),
  onConfirm: vi.fn(),
};

function renderRow(parts, open = false) {
  const viewing = { id: 'v1', parts, newest: parts.at(-1) };
  render(
    <AdminContext.Provider value={{ showToast: vi.fn() }}>
      <table>
        <tbody>
          <PlaybackLogRow viewing={viewing} open={open} onToggle={vi.fn()} remove={remove} />
        </tbody>
      </table>
    </AdminContext.Provider>,
  );
}

describe('PlaybackLogRow', () => {
  it('draws the place and the device as two parts in the Where cell', () => {
    renderRow([HEAT_TRAIN]);
    expect(partsOf(screen.getAllByRole('cell')[3])).toEqual(['Train', 'Mac']);
  });

  it('draws each Details line as parts, with no gap for what the report lacks', () => {
    renderRow([{ ...UNPLAYED, report: {} }], true);
    const details = screen.getAllByRole('definition').map((value) => partsOf(value));
    expect(details.slice(0, 2)).toEqual([['Unknown device'], ['Unknown', 'no speed samples']]);
  });

  it('heads each part of a viewing with its number and start as two parts', () => {
    renderRow([HEAT_TRAIN, { ...HEAT_TRAIN, playbackId: 'second' }], true);
    const first = screen.getByRole('region', { name: 'Part 1 of 2, 10 Nov 19:43' });
    expect(metaRows(first)[0]).toEqual(['Part 1 of 2', '10 Nov 19:43']);
    expect(within(first).getAllByRole('definition')).toHaveLength(4);
  });
});
