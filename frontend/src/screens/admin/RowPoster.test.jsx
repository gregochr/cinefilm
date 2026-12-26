import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import RowPoster from './RowPoster.jsx';

describe('RowPoster', () => {
  it('shows a small, lazy, decorative copy of a TMDB poster', () => {
    render(<RowPoster path="/a.jpg" />);
    const img = screen.getByAltText('');
    expect(img).toHaveAttribute('src', 'https://image.tmdb.org/t/p/w92/a.jpg');
    expect(img).toHaveAttribute('loading', 'lazy');
  });

  it('asks the server for its smallest copy of stored artwork', () => {
    const stored = `/api/art/${'c'.repeat(64)}.jpg`;
    render(<RowPoster path={stored} />);
    expect(screen.getByAltText('')).toHaveAttribute('src', `${stored}?w=342`);
  });

  it.each([null, undefined, ''])('is a blank block with no words when the path is %j', (path) => {
    render(<RowPoster path={path} />);
    expect(screen.queryByAltText('')).not.toBeInTheDocument();
    expect(screen.getByTestId('row-poster')).toBeEmptyDOMElement();
  });

  it('turns into the blank block when the picture fails, and tries a new path', () => {
    const { rerender } = render(<RowPoster path="/gone.jpg" />);
    // jsdom loads no images: the failure is the element's own error event.
    fireEvent.error(screen.getByAltText(''));
    expect(screen.queryByAltText('')).not.toBeInTheDocument();
    expect(screen.getByTestId('row-poster')).toBeEmptyDOMElement();

    rerender(<RowPoster path="/new.jpg" />);
    expect(screen.getByAltText('')).toHaveAttribute(
      'src',
      'https://image.tmdb.org/t/p/w92/new.jpg',
    );
  });
});
