import { Link } from 'react-router-dom';
import { formatRuntime } from '../player/time.js';
import { audioText, streamKey, subtitleLabel } from '../player/tracks.js';

/** The subtitles an edition can show, by name: its full file, its streams and a forced file of its own. */
function subtitleNames(edition) {
  const streams = edition.subtitleStreams;
  const ownForced = edition.forcedSubtitle && !streams.some((s) => s.forced);
  return [
    ...(edition.fullSubtitle ? [{ key: 'full', name: 'English (full)' }] : []),
    ...streams.map((s) => ({ key: streamKey(s), name: subtitleLabel(s) })),
    ...(ownForced ? [{ key: 'forced', name: 'English (forced)' }] : []),
  ];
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
