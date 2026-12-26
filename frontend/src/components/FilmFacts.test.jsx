import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { cssValue } from '../test/contrast.js';
import FilmFacts from './FilmFacts.jsx';

const edition = (more = {}) => ({
  runtimeMs: 10_200_000,
  audioStreams: [
    { id: 1, language: 'English', channels: '5.1', codec: 'DTS', title: null },
    { id: 2, language: 'English', channels: '2.0', codec: 'AAC', title: 'Commentary' },
  ],
  subtitleStreams: [
    { id: 3, language: 'English', forced: false },
    { id: 4, language: 'English', forced: true },
  ],
  ...more,
});

const show = (props = {}) =>
  render(
    <MemoryRouter>
      <FilmFacts
        directors={[{ id: 7, name: 'Michael Mann' }]}
        genres={['Crime', 'Thriller']}
        edition={edition()}
        {...props}
      />
    </MemoryRouter>,
  );

/** The list as [term, value] pairs, each track of a value apart. */
function rows() {
  const list = within(screen.getByRole('region', { name: 'Details' }));
  const terms = list.getAllByRole('term').map((t) => t.textContent);
  const values = list.getAllByRole('definition').map((d) => d.textContent);
  return terms.map((term, at) => [term, values[at]]);
}

describe('FilmFacts', () => {
  it('lists director, runtime, genre, audio and subtitles of the edition', () => {
    show();
    expect(rows()).toEqual([
      ['Director', 'Michael Mann'],
      ['Runtime', '2h 50m'],
      ['Genre', 'Crime, Thriller'],
      ['Audio', 'English 5.1, DTSCommentary, AAC'],
      ['Subtitles', 'EnglishEnglish (forced)'],
    ]);
    expect(screen.getByText('Commentary, AAC')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Michael Mann' })).toHaveAttribute('href', '/people/7');
  });

  it('leaves out what is unknown, and says a film with no sound track has a dash', () => {
    show({
      directors: [],
      genres: undefined,
      edition: edition({ runtimeMs: 0, audioStreams: [], subtitleStreams: [] }),
    });
    expect(rows()).toEqual([['Audio', '—']]);
  });

  it('names the full subtitle file and a forced file of the edition’s own', () => {
    show({
      edition: edition({
        subtitleStreams: [],
        fullSubtitle: { version: 1 },
        forcedSubtitle: { version: 1 },
      }),
    });
    expect(rows().at(-1)).toEqual(['Subtitles', 'English (full)English (forced)']);
  });

  it('does not name the forced file twice when a stream is already forced', () => {
    show({ edition: edition({ forcedSubtitle: { version: 1 } }) });
    expect(screen.getAllByText('English (forced)')).toHaveLength(1);
  });

  it('gives a name a 44px target laid over it, moving nothing round it', () => {
    expect(cssValue('detail.css', '.facts__person', 'position')).toBe('relative');
    const layer = '.facts__person::after';
    expect(cssValue('detail.css', layer, 'position')).toBe('absolute');
    expect(cssValue('detail.css', layer, 'inset')).toBe('min(0px, calc((100% - 44px) / 2)) 0');
    expect(() => cssValue('detail.css', '.facts__person', 'margin')).toThrow();
    // A 20px line and this gap: two directors' targets do not meet.
    expect(cssValue('detail.css', '.facts__person', 'line-height')).toBe('20px');
    expect(cssValue('detail.css', '.facts__person + .facts__person', 'margin-top')).toBe('24px');
  });
});
