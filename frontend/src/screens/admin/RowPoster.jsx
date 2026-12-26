import { useState } from 'react';
import { POSTER_SIZE_THUMB } from '../../api/images.js';
import Art from '../../components/Art.jsx';

/**
 * A film row's small poster: the artwork at `path` (a TMDB path or our own artwork URL), or a quiet blank block when
 * there is none or it fails to load. Decorative: the row's title names the film, so the image has an empty alt.
 */
export default function RowPoster({ path }) {
  const [failed, setFailed] = useState(null);
  return (
    <div className="admin__row-poster" data-testid="row-poster">
      {path && failed !== path ? (
        <Art path={path} size={POSTER_SIZE_THUMB} onError={() => setFailed(path)} />
      ) : null}
    </div>
  );
}
