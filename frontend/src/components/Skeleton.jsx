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
const HOME_ROWS = [
  { variant: 'stills', count: 4 },
  { variant: 'posters', count: 6, wrap: true },
  { variant: 'posters', count: 6 },
];

export function HomeSkeleton() {
  return (
    <div className="page__stack home home-skeleton" role="status" aria-label="Loading">
      <SkeletonBlock className="skeleton--hero" />
      {HOME_ROWS.map((row, at) => (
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

export function GridSkeleton({ count = 18 }) {
  return (
    <div className="poster-grid" role="status" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <SkeletonBlock key={i} className="skeleton--poster" />
      ))}
    </div>
  );
}

export function DetailSkeleton() {
  return (
    <div className="detail-skeleton" role="status" aria-label="Loading">
      <SkeletonBlock className="skeleton--poster detail-skeleton__poster" />
      <div className="detail-skeleton__text">
        <SkeletonBlock style={{ height: 96, maxWidth: 420 }} />
        <SkeletonBlock style={{ height: 20, maxWidth: 320 }} />
        <SkeletonBlock style={{ height: 80, maxWidth: 640 }} />
        <SkeletonBlock style={{ height: 52, maxWidth: 360 }} />
      </div>
    </div>
  );
}
