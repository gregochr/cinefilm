import { formatLeft, formatRuntime } from '../player/time.js';
import Meta from './Meta.jsx';

/** A running time, or nothing when it is unknown. */
const runtimeText = (ms) => (ms ? formatRuntime(ms) : null);

/** The files an edition is made of, as one edition: "2 parts, 3h 55m in all". Parts are never numbered. */
function factsText(edition) {
  const runtime = runtimeText(edition.runtimeMs);
  const parts = edition.parts ?? 1;
  if (parts < 2) return runtime;
  return runtime ? `${parts} parts, ${runtime} in all` : `${parts} parts`;
}

/** Where this viewer is in an edition. */
function stateText({ positionMs, watched, runtimeMs }) {
  if (positionMs > 0) return runtimeMs ? formatLeft(positionMs, runtimeMs) : 'Started';
  return watched ? 'Watched' : 'Not started';
}

/**
 * One large button per edition of a film, the chosen one pressed. `overrides` are the changes made on this page
 * (marked as watched), `defaultId` the edition that plays when none is chosen here.
 */
export default function FilmEditions({ editions, value, defaultId, overrides = {}, onChange }) {
  return (
    <fieldset className="editions">
      <legend className="field__label">Edition</legend>
      <div className="editions__grid">
        {editions.map((edition) => {
          const shown = { ...edition, ...overrides[edition.id] };
          const facts = factsText(edition);
          const state = stateText(shown);
          const isDefault = edition.id === defaultId;
          return (
            <button
              key={edition.id}
              type="button"
              className="edition"
              aria-pressed={edition.id === value}
              // The words would run together as one name: they need commas, every visible one of them.
              aria-label={[
                edition.name,
                isDefault ? 'Default' : null,
                edition.year,
                facts,
                edition.note,
                state,
              ]
                .filter(Boolean)
                .join(', ')}
              onClick={() => onChange(edition.id)}
            >
              <span className="edition__name">{edition.name}</span>
              {isDefault ? <span className="edition__tag">Default</span> : null}
              <Meta as="span" className="edition__meta" parts={[edition.year, facts]} />
              <span className="edition__state">{state}</span>
              {edition.note ? <span className="edition__note">{edition.note}</span> : null}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
