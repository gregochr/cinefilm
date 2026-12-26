import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { cssValue, lengthAt } from '../test/contrast.js';
import { metaRows } from '../test/meta.js';
import FilmEditions from './FilmEditions.jsx';

const edition = (id, name, more = {}) => ({
  id,
  name,
  year: 1982,
  runtimeMs: 7_020_000,
  positionMs: 0,
  watched: false,
  note: null,
  ...more,
});

const show = (editions, more = {}) =>
  render(
    <FilmEditions editions={editions} value={1} defaultId={1} onChange={() => {}} {...more} />,
  );

describe('FilmEditions', () => {
  it('is a group called Edition, one button an edition, only the chosen one pressed', () => {
    show([edition(1, 'Final Cut'), edition(2, 'Theatrical')], { value: 2 });
    expect(screen.getByRole('group', { name: 'Edition' })).toBeInTheDocument();
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
  });

  it('names a button by every visible part, comma-joined, and tags only the default', () => {
    show([
      edition(1, 'Final Cut', { year: 2007, note: 'Restored' }),
      edition(2, 'Theatrical', { year: null, runtimeMs: 0 }),
    ]);
    expect(
      screen.getByRole('button', {
        name: 'Final Cut, Default, 2007, 1h 57m, Restored, Not started',
      }),
    ).toBeInTheDocument();
    const other = screen.getByRole('button', { name: 'Theatrical, Not started' });
    expect(other).not.toHaveTextContent(/Default|0m/);
    expect(screen.getAllByText('Default')).toHaveLength(1);
  });

  it('tags the default, not whichever edition is chosen', () => {
    show([edition(1, 'Final Cut'), edition(2, 'Theatrical')], { value: 2, defaultId: 1 });
    expect(screen.getByRole('button', { name: /^Final Cut, Default,/ })).toHaveTextContent(
      'Default',
    );
    expect(screen.getByRole('button', { name: /^Theatrical/ })).not.toHaveTextContent('Default');
    expect(screen.getByRole('button', { name: /^Theatrical/ })).toHaveAccessibleName(
      /^(?!.*Default)/,
    );
  });

  it.each([
    ['part way through', { positionMs: 1_620_000 }, '1h 30m left'],
    ['watched', { watched: true }, 'Watched'],
    ['part way through a watched one', { watched: true, positionMs: 1_620_000 }, '1h 30m left'],
    ['part way through one of unknown length', { positionMs: 1_000, runtimeMs: 0 }, 'Started'],
    ['not begun', {}, 'Not started'],
  ])('says where a viewer is: %s', (_what, more, state) => {
    show([edition(1, 'Cut', more)]);
    expect(screen.getByRole('button')).toHaveTextContent(state);
    expect(screen.getByRole('button')).toHaveAccessibleName(new RegExp(`, ${state}$`));
  });

  it('lets a change made on the page stand over what was loaded', () => {
    show([edition(1, 'Cut', { positionMs: 1_620_000 })], {
      overrides: { 1: { watched: true, positionMs: 0 } },
    });
    expect(screen.getByRole('button')).toHaveAccessibleName(/, Watched$/);
  });

  it('counts the files of a split edition as one edition, with no part number', () => {
    show([
      edition(1, 'Extended', { year: null, parts: 2, runtimeMs: 14_100_000 }),
      edition(2, 'Long', { year: null, parts: 3, runtimeMs: 0 }),
    ]);
    expect(metaRows()).toEqual([['2 parts, 3h 55m in all'], ['3 parts']]);
  });

  // As a browser fills an `auto-fit` grid: as many tracks of the least width as fit, no more than there are buttons.
  it.each([
    [288, 1],
    [571, 1],
    [572, 2],
    [700, 2],
    [1100, 2],
    [1240, 2],
  ])('lays the editions out %ipx wide in at most two columns (%i)', (width, columns) => {
    const rule = (property) => cssValue('detail.css', '.editions__grid', property);
    const template = rule('grid-template-columns').replace(/\s+/g, ' ');
    const least = lengthAt(/minmax\( ?(.*), 1fr\)/.exec(template)[1], width, {});
    const gap = lengthAt(rule('gap'), width, {});
    expect(Math.min(5, Math.floor((width + gap) / (least + gap)))).toBe(columns);
  });

  it('gives the chosen edition’s id to onChange, by pointer and by keyboard', async () => {
    const onChange = vi.fn();
    show([edition(1, 'Final Cut'), edition(2, 'Theatrical')], { onChange });
    await userEvent.click(screen.getByRole('button', { name: /^Theatrical/ }));
    screen.getByRole('button', { name: /^Final Cut/ }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onChange.mock.calls).toEqual([[2], [1]]);
  });
});
