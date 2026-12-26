import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import Wordmark, { FrameMark } from './Wordmark.jsx';

describe('FrameMark', () => {
  it('is a decorative frame outline, 22 by 16 by default', () => {
    render(<FrameMark />);
    const mark = screen.getByTestId('frame-mark');
    expect(mark).toHaveAttribute('aria-hidden', 'true');
    expect(mark).toHaveAttribute('width', '22');
    expect(mark).toHaveAttribute('height', '16');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('keeps its shape at another width', () => {
    render(<FrameMark width={66} />);
    expect(screen.getByTestId('frame-mark')).toHaveAttribute('width', '66');
    expect(screen.getByTestId('frame-mark')).toHaveAttribute('height', '48');
  });
});

describe('Wordmark', () => {
  it('is the 22px frame beside the word CineFilm', () => {
    render(<Wordmark />);
    expect(screen.getByTestId('frame-mark')).toHaveAttribute('width', '22');
    expect(screen.getByText('CineFilm')).toBeInTheDocument();
  });
});
