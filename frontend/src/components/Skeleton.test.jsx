import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cssValue } from '../test/contrast.js';
import { stubTier } from '../test/tierMedia.js';
import {
  DetailSkeleton,
  GridSkeleton,
  HomeSkeleton,
  SkeletonBlock,
  SkeletonRow,
} from './Skeleton.jsx';

afterEach(() => vi.unstubAllGlobals());

// Skeletons are static placeholders: announced once as "Loading", their blocks hidden from AT.
describe('skeletons', () => {
  it.each([
    ['home', <HomeSkeleton key="h" />],
    ['grid', <GridSkeleton key="g" />],
    ['detail', <DetailSkeleton key="d" />],
  ])('the %s skeleton is a single Loading status', (_name, ui) => {
    render(ui);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
  });

  it('the home skeleton has the rows Home has: four stills, a theme that wraps on a phone, and posters', () => {
    render(<HomeSkeleton />);
    expect(screen.getByRole('status')).toHaveClass('home');
    const [continuing, theme, recent] = screen.getAllByTestId('skeleton-row');
    expect(continuing).toHaveClass('row__grid--stills');
    expect(theme).toHaveClass('row__grid--posters', 'row__grid--wrap');
    expect(recent).toHaveClass('row__grid--posters');
    expect(recent).not.toHaveClass('row__grid--wrap');
    // The hero and a heading for each row, then 4, 6 and 6 cards.
    expect(screen.getAllByTestId('skeleton')).toHaveLength(1 + 3 + 16);
  });

  it.each([
    ['compact', 4],
    ['medium', 4],
    ['wide', 3],
  ])('a %s window’s home skeleton has %i frames, as Home will', (tier, frames) => {
    stubTier(tier);
    render(<HomeSkeleton />);
    const [continuing, theme] = screen.getAllByTestId('skeleton-row');
    expect(within(continuing).getAllByTestId('skeleton')).toHaveLength(frames);
    expect(within(theme).getAllByTestId('skeleton')).toHaveLength(6);
  });

  it('the film skeleton breaks out of the page as Home’s does, and is as short as a short hero', () => {
    expect(cssValue('base.css', '.detail-skeleton__hero', 'margin')).toBe(
      cssValue('base.css', '.skeleton--hero', 'margin'),
    );
    // Each is its hero's height less the header: 80px, and 64px at Medium and on a phone on its side.
    const medium = '(min-width: 441px) and (max-width: 760px)';
    expect(cssValue('base.css', '.detail-skeleton__hero', 'height', medium)).toBe(
      'calc(min(620px, 72svh) - 64px)',
    );
    expect(
      cssValue('base.css', '.detail-skeleton__hero', 'height', `${medium} and (max-height: 500px)`),
    ).toBe('calc(220px - 64px)');
    const short = '(min-width: 441px) and (max-height: 500px)';
    expect(cssValue('base.css', '.detail-skeleton__hero', 'height', short)).toBe(
      'calc(220px - 80px)',
    );
    const side = '(max-height: 500px) and (orientation: landscape)';
    expect(cssValue('base.css', '.header__bar', 'height', side)).toBe('64px');
    expect(cssValue('base.css', '.detail-skeleton__hero', 'height', side)).toBe(
      'calc(204px - 64px)',
    );
    expect(cssValue('base.css', '.skeleton--hero', 'height', side)).toBe(
      'calc(var(--cf-hero-height) - 64px)',
    );
  });

  it('the film skeleton has the film page’s two columns at Medium, and its extra block only there', () => {
    const columns = '(min-width: 441px) and (max-width: 760px) and (min-height: 621px)';
    for (const property of ['grid-template-columns', 'column-gap']) {
      expect(cssValue('detail.css', '.detail-skeleton', property, columns)).toBe(
        cssValue('detail.css', '.film', property, columns),
      );
    }
    expect(cssValue('detail.css', '.detail-skeleton__title', 'display')).toBe('none');
    expect(
      cssValue('detail.css', '.detail-skeleton .detail-skeleton__title', 'display', columns),
    ).toBe('block');
  });

  it('a block is hidden from assistive technology and keeps its class and size', () => {
    render(<SkeletonBlock className="skeleton--hero" style={{ height: 96 }} />);
    const block = screen.getByTestId('skeleton');
    expect(block).toHaveAttribute('aria-hidden', 'true');
    expect(block).toHaveClass('skeleton', 'skeleton--hero');
    expect(block).toHaveStyle({ height: '96px' });
  });

  it('a row is entirely hidden from assistive technology', () => {
    render(<SkeletonRow count={3} />);
    expect(screen.getByTestId('skeleton-row')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getAllByTestId('skeleton')).toHaveLength(3);
  });

  it('a still-variant row uses 16:9 blocks and the default uses posters', () => {
    const { rerender } = render(<SkeletonRow count={2} variant="stills" />);
    expect(screen.getByTestId('skeleton-row')).toHaveClass('row__grid--stills');
    expect(screen.getAllByTestId('skeleton')[0]).toHaveClass('skeleton--still');
    rerender(<SkeletonRow count={2} />);
    expect(screen.getByTestId('skeleton-row')).toHaveClass('row__grid--posters');
    expect(screen.getAllByTestId('skeleton')[0]).toHaveClass('skeleton--poster');
  });

  it('the grid skeleton defaults to twenty-four tiles and honours a count', () => {
    const { rerender } = render(<GridSkeleton />);
    expect(screen.getAllByTestId('skeleton')).toHaveLength(24);
    rerender(<GridSkeleton count={4} />);
    expect(screen.getAllByTestId('skeleton')).toHaveLength(4);
  });
});
