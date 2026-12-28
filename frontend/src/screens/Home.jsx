import { useEffect, useRef } from 'react';
import { ButtonLink } from '../components/Button.jsx';
import FilmRow from '../components/FilmRow.jsx';
import HeroBackdrop from '../components/HeroBackdrop.jsx';
import { useHeroHeader } from '../components/heroHeader.js';
import { PlayIcon } from '../components/icons.jsx';
import { ContinueCard } from '../components/ContinueCard.jsx';
import Meta from '../components/Meta.jsx';
import { Poster } from '../components/Poster.jsx';
import { HomeSkeleton } from '../components/Skeleton.jsx';
import { EmptyLibrary, ErrorState } from '../components/StateMessages.jsx';
import UndoToast from '../components/UndoToast.jsx';
import { useTier } from '../components/useTier.js';
import { formatLeft, formatRuntime, fraction } from '../player/time.js';
import { cardsShown, useContinueWatching } from '../state/useContinueWatching.js';
import { useHome } from '../state/useHome.js';

function Hero({ film }) {
  const progress = film.progress;
  const playTo = `/films/${film.id}/play${progress?.editionId ? `?edition=${progress.editionId}` : ''}`;
  // A running time of 0 is not known: no time, and nothing worked out from it.
  const runtimeMs = progress?.runtimeMs;
  const meta = [film.year, film.director, runtimeMs ? formatRuntime(runtimeMs) : null];
  return (
    <section className="hero" aria-label={`Resume ${film.title}`}>
      <HeroBackdrop film={film} />
      <div className="hero__body" data-testid="hero-words">
        <p className="hero__label">Continue watching</p>
        <h1 className="hero__title">{film.title}</h1>
        <div className="hero__details">
          <Meta className="hero__meta" parts={meta} />
          {runtimeMs ? (
            <div className="hero__watched">
              <div className="hero__progress" aria-hidden="true" data-testid="hero-progress">
                <div
                  className="hero__fill"
                  style={{ width: `${fraction(progress.positionMs, progress.runtimeMs) * 100}%` }}
                />
              </div>
              <p className="hero__left">{formatLeft(progress.positionMs, progress.runtimeMs)}</p>
            </div>
          ) : null}
          <div className="hero__actions">
            <ButtonLink variant="primary" size="xl" to={playTo}>
              <PlayIcon size={16} />
              {progress ? 'Resume' : 'Play'}
            </ButtonLink>
            <ButtonLink size="xl" to={`/films/${film.id}`}>
              Details
            </ButtonLink>
          </div>
        </div>
      </div>
    </section>
  );
}

const NONE = new Set();

/** Whether focus is in this card, or its ⋯ menu is open (a phone's sheet lies outside the card). */
function holdsFocus(link) {
  const card = link?.parentElement;
  return Boolean(
    card && (card.contains(document.activeElement) || card.querySelector('[aria-expanded="true"]')),
  );
}

/**
 * The one Continue watching row. A card that joined the visible cards after the first render (a backfill, or
 * an Undo restoring a film) is marked `entering` for the slide-in; the cards already there just shift. Turning
 * the phone changes how many are shown: that animates nothing, and focus on a card that goes moves to the last
 * one still there.
 */
function ContinueRow({ films, visible, total, hasHero, onAct, linkOf, linkRef, headingRef }) {
  const shown = films.slice(0, visible);
  const before = useRef(null);
  const refocus = useRef(null);
  const entering =
    before.current?.visible === visible
      ? new Set(shown.filter((f) => !before.current.ids.has(f.id)).map((f) => f.id))
      : NONE;
  // Asked while rendering, because the card that goes is still in the page only until this render is applied.
  if (before.current && visible < before.current.visible) {
    const stays = new Set(shown.map((f) => f.id));
    const lost = [...before.current.ids].some((id) => !stays.has(id) && holdsFocus(linkOf(id)));
    if (lost) refocus.current = shown.at(-1).id;
  }
  useEffect(() => {
    before.current = { visible, ids: new Set(shown.map((f) => f.id)) };
    if (refocus.current === null) return;
    // Without scrolling: the reader turned the phone, and may be far down the page.
    linkOf(refocus.current)?.focus({ preventScroll: true });
    refocus.current = null;
  });
  // "See all" only when films are left out: more than the hero and the cards shown.
  const seeAll = total > shown.length + (hasHero ? 1 : 0);
  return (
    <FilmRow
      title="Continue watching"
      sub={`${total} in progress`}
      seeAllTo={seeAll ? '/library?show=in-progress&sort=last-watched' : undefined}
      seeAllLabel="See all films in progress"
      headingRef={headingRef}
      variant="stills"
    >
      {shown.map((f) => (
        <ContinueCard
          key={f.id}
          film={f}
          entering={entering.has(f.id)}
          onRemove={(film) => onAct('remove', film)}
          onMarkWatched={(film) => onAct('watched', film)}
          linkRef={linkRef(f.id)}
        />
      ))}
    </FilmRow>
  );
}

export default function Home() {
  const { data, error, loading, reload } = useHome();
  const cardLinks = useRef(new Map());
  const undoButton = useRef(null);
  const rowHeading = useRef(null);
  const pendingFocus = useRef(null);
  const visible = cardsShown(useTier());
  const cw = useContinueWatching(data, reload, (film) => {
    // A rollback can push the backfilled card, which has focus, out of the visible row: follow focus to the
    // reinstated film, but only if focus was in the row (anything else keeps its focus).
    const section = rowHeading.current?.closest('section');
    if (section?.contains(document.activeElement)) pendingFocus.current = film.id;
  });

  // After a removal focus moves to the card now in that slot, else the previous card, else the row heading
  // (or Undo if the row has gone); after Undo, to the restored card. One that comes back out of sight (the phone was
  // turned, and fewer are shown) gives its focus to the last card shown, but only if focus would otherwise be lost:
  // after a failed request it may be on a card that stayed, and is left there.
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    const links = cardLinks.current;
    const last = cw.row.slice(0, visible).at(-1);
    const instead =
      document.activeElement === document.body ? (links.get(last?.id) ?? rowHeading.current) : null;
    (target === 'undo' ? undoButton.current : (links.get(target) ?? instead))?.focus();
  });

  // The header lies over the artwork only while there is a hero to lie on.
  useHeroHeader(Boolean(cw.hero));

  if (loading && !data) return <HomeSkeleton />;
  if (error && !data) return <ErrorState onRetry={reload} />;
  if (!data) return null;

  const { hero, row: continueWatching } = cw;
  const { recentlyAdded = [], notWatchedInYears = [] } = data;

  const act = (kind, film) => {
    const at = continueWatching.findIndex((f) => f.id === film.id);
    // The next film in the list is the one that moves into this slot (the backfilled card, at the end).
    const next = continueWatching[at + 1] ?? continueWatching[at - 1];
    pendingFocus.current = next ? next.id : 'undo';
    (kind === 'remove' ? cw.remove : cw.markWatched)(film);
  };
  const undo = () => {
    pendingFocus.current = cw.action.film.id;
    cw.undo();
  };
  const registerCard = (id) => (el) => {
    if (el) cardLinks.current.set(id, el);
    else cardLinks.current.delete(id);
  };
  // A film marked watched here shows as watched, and no longer in progress, in every other row too, until the page
  // data is reloaded. Only the film acted on is changed: a rewatch elsewhere keeps its progress.
  const seen = (f) =>
    f.id in cw.watched
      ? { ...f, watched: cw.watched[f.id], ...(cw.watched[f.id] ? { inProgress: false } : {}) }
      : f;
  const toast = <UndoToast action={cw.action} undoRef={undoButton} onUndo={undo} />;
  const theme = data.weeklyTheme;
  const empty =
    !hero &&
    !continueWatching.length &&
    !recentlyAdded.length &&
    !notWatchedInYears.length &&
    !theme?.films?.length;
  if (empty) {
    return (
      <>
        <EmptyLibrary />
        {toast}
      </>
    );
  }

  return (
    <div className="home">
      {hero ? <Hero film={seen(hero)} /> : null}
      <div className="page__stack home__body">
        {continueWatching.length ? (
          <ContinueRow
            films={continueWatching}
            visible={visible}
            total={cw.total}
            hasHero={Boolean(hero)}
            onAct={act}
            linkOf={(id) => cardLinks.current.get(id)}
            linkRef={registerCard}
            headingRef={rowHeading}
          />
        ) : null}
        {theme?.films?.length ? (
          <FilmRow title={theme.title} sub={theme.caption} seeAllTo="/library" wrapOnPhone>
            {theme.films.map((f) => (
              <Poster key={f.id} film={seen(f)} />
            ))}
          </FilmRow>
        ) : null}
        {recentlyAdded.length ? (
          <FilmRow title="Recently added" sub="Last 30 days" seeAllTo="/library?sort=added">
            {recentlyAdded.map((f) => (
              <Poster key={f.id} film={seen(f)} />
            ))}
          </FilmRow>
        ) : null}
        {notWatchedInYears.length ? (
          <FilmRow
            title="Not watched in years"
            sub="Five years or more"
            seeAllTo="/library?show=watched&sort=title"
          >
            {notWatchedInYears.map((f) => (
              <Poster key={f.id} film={seen(f)} />
            ))}
          </FilmRow>
        ) : null}
      </div>
      {toast}
    </div>
  );
}
