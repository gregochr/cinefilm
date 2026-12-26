import { useCallback, useRef, useState } from 'react';
import { editionsApi, filmsApi } from '../api/resources.js';
import { useResource } from './useResource.js';

const REVALIDATE = { cache: 'revalidate' };
/** The Player's film: one Film detail loaded under a minute ago is used as it is, with no second request. */
const PLAY_FRESH = { cache: 'fresh', maxAgeMs: 60_000 };

/** The library list. `params`: { q, sort, genre, decade, collection, show }. */
export function useFilms(params) {
  const key = `films:${JSON.stringify(params)}`;
  return useResource(key, (options) => filmsApi.list(params, options), REVALIDATE);
}

export function useFilm(id) {
  return useResource(`film:${id}`, (options) => filmsApi.get(id, options), REVALIDATE);
}

/** The film the Player starts: the same entry as `useFilm`, but never shown older than a minute and never refetched under it. */
export function useFilmToPlay(id) {
  return useResource(`film:${id}`, (options) => filmsApi.get(id, options), PLAY_FRESH);
}

/**
 * Local overrides for per-edition state (watched / position) after the user marks something
 * watched on the detail page, a count of those the server accepted, and a saver for the remembered preferences.
 */
export function useFilmActions(filmId) {
  const [overrides, setOverrides] = useState({});
  // How many changes of watched state the server has accepted: what else shows the film asks again on each.
  const [saved, setSaved] = useState(0);

  // Per edition: the changes sent, whether the newest was refused, and the newest one the server accepted.
  const sent = useRef(new Map());

  const setWatched = useCallback(async (editionId, watched) => {
    const change = sent.current.get(editionId) ?? { last: 0, refused: false, accepted: null };
    sent.current.set(editionId, change);
    change.last += 1;
    change.refused = false;
    const order = change.last;
    const value = { watched, positionMs: 0 };
    setOverrides((o) => ({ ...o, [editionId]: value }));
    // What stands once the newest change is refused: the last one accepted, else what the page loaded.
    const goBack = () => {
      // Forgotten by `clearOverrides` while this one was on its way.
      if (sent.current.get(editionId) !== change) return;
      setOverrides((o) => {
        const next = { ...o };
        if (change.accepted) next[editionId] = change.accepted.value;
        else delete next[editionId];
        return next;
      });
    };
    try {
      await editionsApi.setWatched(editionId, watched);
      if (!change.accepted || order > change.accepted.order) change.accepted = { order, value };
      setSaved((n) => n + 1);
      // An older change accepted after the newest was refused is what the server now has.
      if (change.refused) goBack();
    } catch {
      // An older change's refusal says nothing about a newer one.
      if (order !== change.last) return;
      change.refused = true;
      goBack();
    }
  }, []);

  const savePreferences = useCallback(
    (preferences) => filmsApi.savePreferences(filmId, preferences).catch(() => null),
    [filmId],
  );

  /** Forget the local overrides: the server's state is the truth again (after Edit editions changed it). */
  const clearOverrides = useCallback(() => {
    sent.current.clear();
    setOverrides({});
  }, []);

  return { overrides, saved, setWatched, savePreferences, clearOverrides };
}
