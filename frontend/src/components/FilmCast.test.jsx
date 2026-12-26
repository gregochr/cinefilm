import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { cssValue } from '../test/contrast.js';
import FilmCast from './FilmCast.jsx';

const entry = (id, name, character = null, profilePath = null) => ({
  person: { id, name, profilePath },
  character,
});

const show = (cast) =>
  render(
    <MemoryRouter>
      <FilmCast cast={cast} />
    </MemoryRouter>,
  );

describe('FilmCast', () => {
  it('links each person, described by the character, under the heading Cast', () => {
    show([entry(10, 'Al Pacino', 'Vincent Hanna'), entry(11, 'Cher')]);
    expect(screen.getByRole('heading', { name: 'Cast' })).toBeInTheDocument();
    const al = screen.getByRole('link', { name: 'Al Pacino' });
    expect(al).toHaveAttribute('href', '/people/10');
    expect(al).toHaveAccessibleDescription('Vincent Hanna');
    expect(screen.getByRole('link', { name: 'Cher' })).not.toHaveAttribute('aria-describedby');
  });

  it.each([
    ['Al Pacino', 'AP'],
    ['Robert De Niro', 'RN'],
    ['Cher', 'C'],
    ['  éowyn  of rohan ', 'ÉR'],
  ])('puts the initials of %s in the circle', (name, initials) => {
    show([entry(1, name)]);
    expect(screen.getByText(initials)).toBeInTheDocument();
  });

  it('lays a photograph over the initials, so they stay if it fails', () => {
    show([entry(1, 'Al Pacino', null, '/al.jpg')]);
    expect(screen.getByAltText('')).toHaveAttribute(
      'src',
      'https://image.tmdb.org/t/p/w185/al.jpg',
    );
    expect(screen.getByText('AP')).toBeInTheDocument();
  });

  it.each([[[]], [undefined]])('shows nothing for no cast (%s)', (cast) => {
    show(cast);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('gives a name a target laid over it, 44px tall and wide at least, moving nothing round it', () => {
    expect(cssValue('detail.css', '.cast__name', 'position')).toBe('relative');
    const layer = '.cast__name::after';
    expect(cssValue('detail.css', layer, 'position')).toBe('absolute');
    expect(cssValue('detail.css', layer, 'inset')).toBe('min(0px, calc((100% - 44px) / 2))');
    expect(() => cssValue('detail.css', '.cast__name', 'margin')).toThrow();
  });
});
