import { cardsShown } from '../state/useContinueWatching.js';
import { useTier } from './useTier.js';

/** Static skeleton blocks (no shimmer) at the real layout's sizes. */
export function SkeletonBlock({ className = '', style }) {
  return (
    <div
      className={`skeleton ${className}`.trim()}
      style={style}
      aria-hidden="true"
      data-testid="skeleton"
    />
  );
}

export function SkeletonRow({ count = 7, variant = 'posters', wrap = false }) {
  return (
    <div
      className={`row__grid row__grid--${variant}${wrap ? ' row__grid--wrap' : ''}`}
      aria-hidden="true"
      data-testid="skeleton-row"
    >
      {Array.from({ length: count }, (_, i) => (
        // The cell is what the row's rules size; the space under the picture is its caption's.
        <div className={`skeleton-card skeleton-card--${variant}`} key={i}>
          <SkeletonBlock
            className={variant === 'stills' ? 'skeleton--still' : 'skeleton--poster'}
          />
        </div>
      ))}
    </div>
  );
}

/** Home's rows while it loads, on the page's own row rules so that nothing moves when the films arrive. */
const POSTER_ROWS = [
  { variant: 'posters', count: 6, wrap: true },
  { variant: 'posters', count: 6 },
];

export function HomeSkeleton() {
  const rows = [{ variant: 'stills', count: cardsShown(useTier()) }, ...POSTER_ROWS];
  return (
    <div className="page__stack home home-skeleton" role="status" aria-label="Loading">
      <SkeletonBlock className="skeleton--hero" />
      {rows.map((row, at) => (
        <div className="row" key={at}>
          <div className="row__head" aria-hidden="true">
            <SkeletonBlock className="skeleton--heading" />
          </div>
          <SkeletonRow {...row} />
        </div>
      ))}
    </div>
  );
}

// 24 fills whole rows at three, four, six and eight columns.
export function GridSkeleton({ count = 24 }) {
  return (
    <div className="poster-grid" role="status" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        // As in SkeletonRow: the space under the picture is its caption's.
        <div className="skeleton-card skeleton-card--posters" key={i}>
          <SkeletonBlock className="skeleton--poster" />
        </div>
      ))}
    </div>
  );
}

export function DetailSkeleton() {
  return (
    <div className="detail-skeleton" role="status" aria-label="Loading">
      <SkeletonBlock className="detail-skeleton__hero" />
      <div className="detail-skeleton__text">
        {/* The title under the picture: only in Medium's two columns, where the words are not on it. */}
        <SkeletonBlock className="detail-skeleton__title" style={{ height: 88 }} />
        <div className="detail-skeleton__play">
          <SkeletonBlock style={{ height: 8, maxWidth: 520 }} />
          <SkeletonBlock style={{ height: 52, maxWidth: 360 }} />
        </div>
        <div className="detail-skeleton__more">
          <SkeletonBlock style={{ height: 88, maxWidth: 640 }} />
          <SkeletonBlock style={{ height: 80, maxWidth: 680 }} />
        </div>
      </div>
    </div>
  );
}
