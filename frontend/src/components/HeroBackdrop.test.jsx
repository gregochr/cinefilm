import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import HeroBackdrop from './HeroBackdrop.jsx';

vi.mock('../state/tint.js', () => ({ tintOf: (tint) => `checked ${tint}` }));

const FILM = { id: 1, title: 'Heat', backdropPath: '/heat.jpg', tint: '#112233' };
const backdrop = () => screen.getByTestId('hero-backdrop');

describe('HeroBackdrop', () => {
  it('passes the film tint through the check, and shows the backdrop at the size it always was', () => {
    render(<HeroBackdrop film={FILM} />);
    expect(backdrop().style.getPropertyValue('--film-tint')).toBe('checked #112233');
    const image = within(backdrop()).getByAltText('');
    expect(image).toHaveAttribute('src', 'https://image.tmdb.org/t/p/w1280/heat.jpg');
    expect(image).toHaveAttribute('loading', 'lazy');
  });

  it('shows a plain block, with no title on it, for a film with no backdrop', () => {
    render(<HeroBackdrop film={{ ...FILM, backdropPath: null }} />);
    expect(within(backdrop()).queryByAltText('')).not.toBeInTheDocument();
    expect(within(backdrop()).getByTestId('art')).toBeEmptyDOMElement();
  });
});
