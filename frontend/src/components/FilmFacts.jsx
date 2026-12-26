import { Link } from 'react-router-dom';
import { formatRuntime } from '../player/time.js';
import {
  SUBTITLE_OFF,
  audioText,
  isForcedEnglish,
  streamKey,
  subtitleOptions,
} from '../player/tracks.js';

/**
 * The subtitles an edition can show, by name: the player's list without "Off", then a forced file of its own, which
 * the player shows by itself. That file is not named again beside a stream of the same forced English lines, nor at
 * all on a film marked as not needing them.
 */
function subtitleNames(edition) {
  const { subtitleStreams: streams, fullSubtitle, forcedSubtitle, forcedNotNeeded } = edition;
  const listed = subtitleOptions(streams, fullSubtitle)
    .filter((option) => option.value !== SUBTITLE_OFF)
    .map((option) => ({ key: option.value, name: option.label }));
  const ownForced = forcedSubtitle && !forcedNotNeeded && !streams.some(isForcedEnglish);
  return ownForced ? [...listed, { key: 'forced', name: 'English (forced)' }] : listed;
}

function Fact({ term, children }) {
  return (
    <>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </>
  );
}

/** What the film's details list holds for the edition chosen on the page. What is unknown is left out. */
export default function FilmFacts({ directors, genres, edition }) {
  const subtitles = subtitleNames(edition);
  return (
    <section className="facts" aria-label="Details">
      <dl className="facts__list">
        {directors?.length ? (
          <Fact term="Director">
            {directors.map((d) => (
              <Link key={d.id} to={`/people/${d.id}`} className="facts__person">
                {d.name}
              </Link>
            ))}
          </Fact>
        ) : null}
        {edition.runtimeMs ? <Fact term="Runtime">{formatRuntime(edition.runtimeMs)}</Fact> : null}
        {genres?.length ? <Fact term="Genre">{genres.join(', ')}</Fact> : null}
        <Fact term="Audio">
          {edition.audioStreams.length
            ? edition.audioStreams.map((s) => (
                <span key={streamKey(s)} className="facts__line">
                  {audioText(s)}
                </span>
              ))
            : '—'}
        </Fact>
        {subtitles.length ? (
          <Fact term="Subtitles">
            {subtitles.map((s) => (
              <span key={s.key} className="facts__line">
                {s.name}
              </span>
            ))}
          </Fact>
        ) : null}
      </dl>
    </section>
  );
}
