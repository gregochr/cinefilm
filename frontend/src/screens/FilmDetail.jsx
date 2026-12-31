import { useEffect, useRef, useState } from 'react';
import { fileLine } from '../state/fileLine.js';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, ButtonLink } from '../components/Button.jsx';
import { Picker, Switch } from '../components/Controls.jsx';
import { CheckIcon, PlayIcon, RestartIcon } from '../components/icons.jsx';
import FilmCast from '../components/FilmCast.jsx';
import FilmCollection from '../components/FilmCollection.jsx';
import FilmEditions from '../components/FilmEditions.jsx';
import FilmFacts from '../components/FilmFacts.jsx';
import HeroBackdrop from '../components/HeroBackdrop.jsx';
import { useHeroHeader } from '../components/heroHeader.js';
import Meta from '../components/Meta.jsx';
import RatingsRow from '../components/RatingsRow.jsx';
import EditEditions from '../components/EditEditions.jsx';
import FixMatchPanel from '../components/FixMatchPanel.jsx';
import FilmSubtitlesFix from '../components/FilmSubtitlesFix.jsx';
import { DetailSkeleton } from '../components/Skeleton.jsx';
import Toast from '../components/Toast.jsx';
import { ErrorState } from '../components/StateMessages.jsx';
import { formatLeft, formatResume, fraction } from '../player/time.js';
import {
  FULL_KEY,
  SUBTITLE_OFF,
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

/**
 * A button's words, and the few that are shown where two buttons share the closed screen's width (detail.css). The
 * full words are always the button's name, and the short ones are part of them, so what is said is what is seen.
 */
function ButtonWords({ short, full }) {
  return (
    <>
      <span className="film__short" aria-hidden="true">
        {short}
      </span>
      <span className="film__full">{full}</span>
    </>
  );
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
  const [matching, setMatching] = useState(null);
  // Matches changed on this page: the film's collection is then asked for again, as what it lists may be out of date.
  const [rematched, setRematched] = useState(0);
  // A match can land after the person cancelled, or after they left this page.
  const cancelled = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const navigate = useNavigate();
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

  return (
    <div className="film" data-testid="film" style={{ '--film-tint': tintOf(film.tint) }}>
      <div className="hero film__hero">
        <HeroBackdrop film={film} />
        <div className="hero__body" data-testid="hero-words">
          <h1 className="hero__title film__title">{film.title}</h1>
          <div className="hero__details">
            <Meta
              className="film__meta"
              parts={[film.year, film.director, film.genres?.join(', ')]}
            />
            <RatingsRow ratings={film.ratings} />
          </div>
        </div>
      </div>
      <div className="film__under">
        <div className="film__body">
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
                <ButtonWords short={resuming ? 'Resume' : 'Play'} full={playLabel} />
              </ButtonLink>
              {resuming ? (
                <ButtonLink size="xl" to={`${playBase}&start=0`}>
                  <RestartIcon size={16} />
                  <ButtonWords short="From the start" full="Play from the start" />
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

          {/* Medium's right column; elsewhere it has no box, and the two are areas of the body (detail.css). */}
          <div className="film__more">
            <div className="film__rest">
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
                ) : null}
              </div>

              {film.overview ? (
                <section className="film__section">
                  <h2 className="film__heading">Story</h2>
                  <p className="film__plot">{film.overview}</p>
                </section>
              ) : null}
              <FilmCast cast={film.cast} />
              <Meta className="film__file" parts={fileLine(edition)} />
              {owner ? (
                <div className="film__owner">
                  <Button onClick={(event) => setEditing({ opener: event.currentTarget })}>
                    Edit editions…
                  </Button>
                  <Button
                    aria-haspopup="dialog"
                    onClick={(event) => {
                      cancelled.current = false;
                      // The title as it is now: a new one must not restart the dialog's search.
                      setMatching({ opener: event.currentTarget, title: film.title });
                    }}
                  >
                    Fix match…
                  </Button>
                </div>
              ) : null}
            </div>
            <aside className="film__aside">
              <FilmFacts directors={film.directors} genres={film.genres} edition={edition} />
              {film.collection ? (
                <FilmCollection
                  key={film.collection.id}
                  collection={film.collection}
                  revision={actions.saved + rematched}
                />
              ) : null}
            </aside>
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
      {owner && matching ? (
        <FixMatchPanel
          item={{ filmId: film.id, title: matching.title }}
          opener={matching.opener}
          onDismiss={() => {
            cancelled.current = true;
          }}
          onClose={() => setMatching(null)}
          onApplied={(result, stale) => {
            if (!mounted.current) return;
            // Joined: this film no longer exists, so its page gives way to the one that holds its files.
            if (result.joined) {
              navigate(`/films/${result.filmId}`, { replace: true });
              return;
            }
            reload();
            setRematched((n) => n + 1);
            if (!stale && !cancelled.current) toast.show('Match changed');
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
