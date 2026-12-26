import { useState } from 'react';
import { fileLine } from '../state/fileLine.js';
import { Link, useParams } from 'react-router-dom';
import { Button, ButtonLink } from '../components/Button.jsx';
import { Picker, Switch } from '../components/Controls.jsx';
import { CheckIcon, PlayIcon, RestartIcon } from '../components/icons.jsx';
import FilmEditions from '../components/FilmEditions.jsx';
import HeroBackdrop from '../components/HeroBackdrop.jsx';
import { useHeroHeader } from '../components/heroHeader.js';
import Meta from '../components/Meta.jsx';
import RatingsRow from '../components/RatingsRow.jsx';
import EditEditions from '../components/EditEditions.jsx';
import FilmSubtitlesFix from '../components/FilmSubtitlesFix.jsx';
import { DetailSkeleton } from '../components/Skeleton.jsx';
import Toast from '../components/Toast.jsx';
import { ErrorState } from '../components/StateMessages.jsx';
import { formatLeft, formatResume, formatRuntime, fraction } from '../player/time.js';
import {
  FULL_KEY,
  SUBTITLE_OFF,
  audioLabel,
  audioText,
  editionHasForced,
  effectiveSubtitleChoice,
  qualityName,
  resolveAudioChoice,
  resolveSubtitleChoice,
  streamKey,
  hasSubtitleTracks,
  subtitleOptions,
} from '../player/tracks.js';
import { displayName } from '../state/collections.js';
import { tintOf } from '../state/tint.js';
import { useFilm, useFilmActions } from '../state/useFilms.js';
import { subtitleFix } from '../state/subtitleFixCopy.js';
import { useIsOwner } from '../state/identity.js';
import { useToast } from '../state/useToast.js';

function qualityOptions(edition) {
  return edition.qualities.map((q) => ({
    value: q.id,
    label:
      q.id === 'auto'
        ? 'Auto — Original at home'
        : `${qualityName(q.id)}${q.premade ? ', pre-made' : ''}`,
    disabled: !q.available,
  }));
}

/** The name and codec of an audio stream, for a row of its own (an `<option>` takes `audioText`). */
function audioParts(stream) {
  const { name, detail } = audioLabel(stream);
  return [name, detail];
}

/** One film's page. Another film is another page: nothing chosen, opened or fetched for the last one comes over. */
export default function FilmDetail() {
  const { id } = useParams();
  return <FilmPage key={id} id={id} />;
}

function FilmPage({ id }) {
  const { data: film, error, loading, reload } = useFilm(id);
  const actions = useFilmActions(id);
  const [pickedEdition, setPickedEdition] = useState(null);
  const [dim, setDim] = useState(true);
  const [quality, setQuality] = useState(null);
  const [audio, setAudio] = useState(null);
  const [subtitle, setSubtitle] = useState(null);
  const [editing, setEditing] = useState(null);
  const [fixing, setFixing] = useState(null);
  const toast = useToast();
  // Editing editions and fixing subtitles call Admin: nobody else is offered them.
  const owner = useIsOwner();
  // The header lies on the artwork once there is artwork to lie on.
  useHeroHeader(Boolean(film));

  if (loading && !film) return <DetailSkeleton />;
  if (error && !film) return <ErrorState onRetry={reload} />;
  if (!film) return null;

  const prefs = film.preferences || {};
  const multi = film.editions.length > 1;
  const edition =
    film.editions.find((e) => e.id === pickedEdition) ||
    film.editions.find((e) => e.id === prefs.editionId) ||
    film.editions[0];
  const override = actions.overrides[edition.id] || {};
  const watched = override.watched ?? edition.watched;
  const positionMs = override.positionMs ?? edition.positionMs;
  const resuming = positionMs > 0;

  const qualityValue = quality ?? prefs.quality ?? 'auto';
  const audioValue = (() => {
    const wanted = audio ?? resolveAudioChoice(film.editions, edition, prefs.audioStreamId);
    if (edition.audioStreams.some((s) => String(streamKey(s)) === String(wanted)))
      return String(wanted);
    const fallback = edition.audioStreams.find((s) => s.isDefault) || edition.audioStreams[0];
    return fallback ? String(streamKey(fallback)) : '';
  })();
  const subtitleChoices = subtitleOptions(edition.subtitleStreams, edition.fullSubtitle);
  const hasForced = editionHasForced(edition);
  // What the player will use: a choice made here or saved, else (never chosen) the full-subtitle default.
  const subtitleValue = String(
    effectiveSubtitleChoice({
      choice: subtitle ?? resolveSubtitleChoice(film.editions, edition, prefs.subtitle),
      fullNeed: film.fullNeed,
      fullSubtitle: edition.fullSubtitle,
      audioLanguage: edition.audioStreams.find((s) => String(streamKey(s)) === audioValue)
        ?.language,
    }),
  );

  // The quiet entry beside the Subtitles field: it opens the film's subtitle files (`FilmSubtitlesFix`).
  const fixButton = owner ? (
    <Button
      key="fix"
      className="settings__fix"
      aria-label={subtitleFix.entry.spoken}
      aria-haspopup="dialog"
      onClick={(event) => setFixing({ opener: event.currentTarget })}
    >
      {subtitleFix.entry.label}
    </Button>
  ) : null;

  const pickEdition = (editionId) => {
    setPickedEdition(editionId);
    actions.savePreferences({ editionId });
  };

  const playBase = `/films/${film.id}/play?edition=${edition.id}${dim ? '' : '&dim=0'}`;
  const playLabel = resuming
    ? `Resume${multi ? ` ${edition.name}` : ''} from ${formatResume(positionMs)}`
    : `Play${multi ? ` ${edition.name}` : ''}`;
  const defaultId = (film.editions.find((e) => e.id === prefs.editionId) || film.editions[0]).id;

  const meta = [
    film.year,
    edition.runtimeMs ? formatRuntime(edition.runtimeMs) : null,
    film.genres?.join(', '),
    film.collection ? (
      <Link to={`/collections/${film.collection.id}`} className="film__collection">
        {displayName(film.collection.name)} collection
      </Link>
    ) : null,
  ];

  return (
    <div className="film" data-testid="film" style={{ '--film-tint': tintOf(film.tint) }}>
      <div className="hero film__hero">
        <HeroBackdrop film={film} />
        <div className="hero__body">
          <h1 className="hero__title film__title">{film.title}</h1>
          <div className="hero__details">
            <Meta className="film__meta" parts={meta} />
            <RatingsRow ratings={film.ratings} />
          </div>
        </div>
      </div>
      <div className="film__under">
        <div className="film__body">
          <div className="film__main">
            <div className="film__play">
              {resuming && edition.runtimeMs ? (
                <div className="film__progress" data-testid="film-progress">
                  <div className="film__track" aria-hidden="true">
                    <div
                      className="film__fill"
                      style={{ width: `${fraction(positionMs, edition.runtimeMs) * 100}%` }}
                    />
                  </div>
                  <p className="film__left">{formatLeft(positionMs, edition.runtimeMs)}</p>
                </div>
              ) : null}
              <div className="film__actions">
                <ButtonLink variant="primary" size="xl" to={playBase}>
                  <PlayIcon size={16} />
                  {playLabel}
                </ButtonLink>
                {resuming ? (
                  <ButtonLink size="xl" to={`${playBase}&start=0`}>
                    <RestartIcon size={16} />
                    Play from the start
                  </ButtonLink>
                ) : null}
                <Button
                  variant="icon"
                  size="xl"
                  aria-label={watched ? 'Mark as unwatched' : 'Mark as watched'}
                  aria-pressed={watched}
                  onClick={() => actions.setWatched(edition.id, !watched)}
                >
                  <CheckIcon size={18} />
                </Button>
                <Switch label="Dim the lights" checked={dim} onChange={setDim} />
              </div>
            </div>

            {multi ? (
              <FilmEditions
                editions={film.editions}
                value={edition.id}
                defaultId={defaultId}
                overrides={actions.overrides}
                onChange={pickEdition}
              />
            ) : null}

            <div className="settings">
              <Picker
                label="Quality"
                value={qualityValue}
                options={qualityOptions(edition)}
                onChange={(v) => {
                  setQuality(v);
                  actions.savePreferences({ quality: v });
                }}
              />
              {!hasSubtitleTracks(edition) ? (
                <Picker label="Subtitles" inertText="None for this film">
                  {/* Keyed arrays in both branches: "Fix…" is the same element when the film gains or loses its
                      subtitles while the dialog is open, so the focus the dialog gives back is not lost. */}
                  {[
                    owner ? (
                      <Link key="admin" to="/admin" className="settings__link">
                        Find subtitles in Admin
                      </Link>
                    ) : null,
                    fixButton,
                  ]}
                </Picker>
              ) : (
                <Picker
                  label="Subtitles"
                  value={subtitleValue}
                  options={subtitleChoices.map((o) => ({
                    value: String(o.value),
                    label:
                      o.value === SUBTITLE_OFF && hasForced ? 'Off, forced when needed' : o.label,
                  }))}
                  onChange={(v) => {
                    setSubtitle(v);
                    actions.savePreferences({
                      subtitle: v === SUBTITLE_OFF || v === FULL_KEY ? v : Number(v),
                    });
                  }}
                >
                  {[fixButton]}
                </Picker>
              )}
              {edition.audioStreams.length > 1 ? (
                <Picker
                  label="Audio"
                  value={audioValue}
                  options={edition.audioStreams.map((s) => ({
                    value: String(streamKey(s)),
                    label: audioText(s),
                  }))}
                  onChange={(v) => {
                    setAudio(v);
                    actions.savePreferences({ audioStreamId: Number(v) });
                  }}
                />
              ) : (
                <div className="field">
                  <span className="field__label">Audio</span>
                  <span className="field__value">
                    {edition.audioStreams[0] ? (
                      <Meta as="span" parts={audioParts(edition.audioStreams[0])} />
                    ) : (
                      '—'
                    )}
                  </span>
                </div>
              )}
            </div>

            {film.overview ? (
              <section className="film__section">
                <h2 className="film__heading">Story</h2>
                <p className="film__plot">{film.overview}</p>
              </section>
            ) : null}
            <div className="credits">
              <div className="credits__col">
                <h2 className="credits__label">Directed by</h2>
                <div className="credits__directors">
                  {film.directors.map((d) => (
                    <Link key={d.id} to={`/people/${d.id}`} className="credits__director">
                      {d.name}
                    </Link>
                  ))}
                </div>
              </div>
              <div className="credits__col">
                <h2 className="credits__label">Starring</h2>
                <div className="credits__cast">
                  {film.cast.map((c) => (
                    <Link
                      key={c.person.id}
                      to={`/people/${c.person.id}`}
                      title={c.character || undefined}
                    >
                      {c.person.name}
                    </Link>
                  ))}
                </div>
              </div>
            </div>
            <Meta className="film__file" parts={fileLine(edition)} />
            {owner ? (
              <div>
                <Button onClick={(event) => setEditing({ opener: event.currentTarget })}>
                  Edit editions…
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {owner && editing ? (
        <EditEditions
          film={{ id: film.id, title: film.title, year: film.year }}
          opener={editing.opener}
          onClose={() => setEditing(null)}
          onSaved={(result, stale) => {
            if (!stale) {
              setEditing(null);
              toast.show('Editions saved');
            }
            actions.clearOverrides();
            reload();
          }}
        />
      ) : null}
      {owner && fixing ? (
        <FilmSubtitlesFix
          film={{
            id: film.id,
            title: film.title,
            year: film.year,
            runtimes: Object.fromEntries(film.editions.map((e) => [e.id, e.runtimeMs])),
            forcedNotNeeded: film.editions.some((e) => e.forcedNotNeeded === true),
          }}
          opener={fixing.opener}
          onClose={() => setFixing(null)}
          onChanged={reload}
        />
      ) : null}
      <Toast message={toast.message} />
    </div>
  );
}
