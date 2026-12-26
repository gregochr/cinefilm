import { BACKDROP_SIZE, POSTER_SIZE, STILL_SIZE, imageUrl } from '../api/images.js';
import { placeholderColor } from './placeholder.js';

const DEFAULT_SIZES = { poster: POSTER_SIZE, still: STILL_SIZE, backdrop: BACKDROP_SIZE };

/**
 * Poster (2:3), still (16:9) or backdrop artwork. Reserves its aspect ratio, lazy-loads, and
 * falls back to a stable warm colour block with the title in serif. A `plain` one has no colour of its own when there
 * is no picture: the caller's stylesheet paints it. `onError` tells the caller the picture failed.
 */
export default function Art({
  kind = 'poster',
  path,
  id,
  title,
  size,
  showTitle = true,
  plain = false,
  className = '',
  onError,
  children,
}) {
  const defaultSize = DEFAULT_SIZES[kind] ?? BACKDROP_SIZE;
  const url = imageUrl(path, size || defaultSize);
  const classes = `art art--${kind} ${className}`.trim();
  if (url) {
    return (
      <div className={classes} data-testid="art">
        <img
          className="art__img"
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          onError={onError}
        />
        {children}
      </div>
    );
  }
  return (
    <div
      className={`${classes} art--placeholder`}
      data-testid="art"
      style={plain ? undefined : { background: placeholderColor(id, title) }}
    >
      {showTitle && kind === 'poster' ? <span className="art__title">{title}</span> : null}
      {children}
    </div>
  );
}
