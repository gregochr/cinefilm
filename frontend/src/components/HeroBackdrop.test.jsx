import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_TINT } from '../state/tint.js';
import HeroBackdrop from './HeroBackdrop.jsx';

const FILM = { id: 1, title: 'Heat', backdropPath: '/heat.jpg', tint: '#112233' };
const backdrop = () => screen.getByTestId('hero-backdrop');

describe('HeroBackdrop', () => {
  it('sets the film’s tint on the hero, and shows the backdrop at the size it always was', () => {
    render(<HeroBackdrop film={FILM} />);
    expect(backdrop().style.getPropertyValue('--film-tint')).toBe('#112233');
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

/** The colour the picture's box is painted, from the real stylesheet and any inline style. */
function paintedColour() {
  const style = getComputedStyle(within(backdrop()).getByTestId('art'));
  const colour = style.backgroundColor || style.background;
  return colour.replace('var(--film-tint)', backdrop().style.getPropertyValue('--film-tint'));
}

/** A `#rrggbb` as jsdom writes a colour it has computed. */
const rgb = (hex) =>
  `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;

describe('HeroBackdrop with no picture to show', () => {
  const sheet = document.createElement('style');
  beforeAll(() => {
    sheet.textContent = readFileSync('src/styles/browse.css', 'utf8');
    document.head.appendChild(sheet);
  });
  afterAll(() => sheet.remove());

  const tints = [
    ['the film’s tint', '#183028', '#183028'],
    ['the plain ground for a film with no tint', null, DEFAULT_TINT],
    ['the plain ground for a tint that is not a colour', 'url(x)', DEFAULT_TINT],
  ];
  const paints = (hex) => expect([hex, rgb(hex)]).toContain(paintedColour());

  it.each(tints)('paints %s when there is no backdrop, with no title on it', (_what, tint, hex) => {
    render(<HeroBackdrop film={{ ...FILM, backdropPath: null, tint }} />);
    paints(hex);
    expect(within(backdrop()).getByTestId('art')).toBeEmptyDOMElement();
  });

  // The box behind the picture is what shows while it loads, and once it has failed.
  it.each(tints)('paints %s when the picture does not arrive', (_what, tint, hex) => {
    render(<HeroBackdrop film={{ ...FILM, tint }} />);
    paints(hex);
    fireEvent.error(within(backdrop()).getByAltText(''));
    paints(hex);
    expect(backdrop()).not.toHaveTextContent('Heat');
  });
});
