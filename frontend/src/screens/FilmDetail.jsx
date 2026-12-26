import { useState } from 'react';
import { fileLine } from '../state/fileLine.js';
import { Link, useParams } from 'react-router-dom';
import { BACKDROP_SIZE, POSTER_SIZE_LARGE } from '../api/images.js';
import Art from '../components/Art.jsx';
import { Button, ButtonLink } from '../components/Button.jsx';
import { Picker, Switch } from '../components/Controls.jsx';
import { CheckIcon, PlayIcon, RestartIcon } from '../components/icons.jsx';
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

/** A running time, or nothing when it is unknown. */
const runtimeText = (ms) => (ms ? formatRuntime(ms) : null);

/** The name and codec of an audio stream, for a row of its own (an `<option>` takes `audioText`). */
function audioParts(stream) {
  const { name, detail } = audioLabel(stream);
  return [name, detail];
}

function EditionPicker({ editions, value, onChange }) {
  return (
    // The legend is two items on screen; as one name they need a comma, or it reads as the third edition.
    <fieldset className="editions" aria-label={`Edition, ${editions.length} in your library`}>
      <legend className="field__label">
        <Meta as="span" parts={['Edition', `${editions.length} in your library`]} />
      </legend>
      <div className="editions__grid">
        {editions.map((e) => (
          <label key={e.id} className={`edition${e.id === value ? ' edition--on' : ''}`}>
            <span className="edition__top">
              <input
                type="radio"
                name="edition"
                // The label would run the row's parts together: as one name they need commas.
                aria-label={[e.name, e.year, runtimeText(e.runtimeMs), e.note]
                  .filter(Boolean)
                  .join(', ')}
                checked={e.id === value}
                onChange={() => onChange(e.id)}
              />
              <span className="edition__name">{e.name}</span>
            </span>
            <Meta as="span" className="edition__meta" parts={[e.year, runtimeText(e.runtimeMs)]} />
            {e.note ? <span className="edition__note">{e.note}</span> : null}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default function FilmDetail() {
  const { id } = useParams();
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

  const meta = [
    film.year,
    runtimeText(edition.runtimeMs),
    film.genres?.join(', '),
    film.collection ? (
      <Link to={`/collections/${film.collection.id}`} className="detail__collection">
        {displayName(film.collection.name)} collection
      </Link>
    ) : null,
  ];

  return (
    <div className="detail">
      <Art
        kind="backdrop"
        path={film.backdropPath}
        id={film.id}
        title={film.title}
        size={BACKDROP_SIZE}
        showTitle={false}
        className="detail__backdrop"
      />
      <div className="detail__scrim" aria-hidden="true" />
      <div className="detail__body">
        <Art
          kind="poster"
          path={film.posterPath}
          id={film.id}
          title={film.title}
          size={POSTER_SIZE_LARGE}
          className="detail__poster"
        />
        <div className="detail__main">
          <h1 className="detail__title">{film.title}</h1>
          <Meta className="detail__meta" parts={meta} />
          <RatingsRow ratings={film.ratings} />
          {film.overview ? <p className="detail__plot">{film.overview}</p> : null}

          {multi ? (
            <EditionPicker editions={film.editions} value={edition.id} onChange={pickEdition} />
          ) : null}

          <div className="detail__actions">
            <ButtonLink variant="primary" size="xl" to={playBase}>
              <PlayIcon size={16} />
              {playLabel}
            </ButtonLink>
            {resuming ? (
              <ButtonLink size="xl" to={`${playBase}&start=0`}>
                <RestartIcon size={16} />
                Start from beginning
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
          {resuming ? (
            <div className="detail__progress">
              <div className="detail__track" aria-hidden="true">
                <div
                  className="detail__fill"
                  style={{ width: `${fraction(positionMs, edition.runtimeMs) * 100}%` }}
                />
              </div>
              <span className="detail__left">{formatLeft(positionMs, edition.runtimeMs)}</span>
            </div>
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
          <Meta className="detail__file" parts={fileLine(edition)} />
          {owner ? (
            <div className="detail__edit">
              <Button onClick={(event) => setEditing({ opener: event.currentTarget })}>
                Edit editions…
              </Button>
            </div>
          ) : null}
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
