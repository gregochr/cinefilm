package gregochr.cinefilm.playback;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.AudioStream;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmChoices;
import gregochr.cinefilm.film.FilmDtos.Preferences;
import gregochr.cinefilm.film.FilmPreference;
import gregochr.cinefilm.film.FilmPreferenceRepository;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.UserFilmChoice;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.transcode.Ladder;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Remembers and resolves per-film choices: edition, quality, audio track and subtitles. The choices are a user's own
 * ({@link UserFilmChoice}); only the edition a film opens on is shared ({@link FilmPreference}). The user is the
 * signed-in one, as the controller passes it.
 */
@Service
public class PreferencesService {

    /** Quality identifiers the API accepts. */
    public static final List<String> QUALITIES = Ladder.QUALITY_IDS;

    private final FilmRepository films;
    private final FilmPreferenceRepository preferences;
    private final UserFilmChoiceRepository choices;

    /** Creates the service over the film, shared preference and user choice repositories. */
    public PreferencesService(FilmRepository films, FilmPreferenceRepository preferences,
                              UserFilmChoiceRepository choices) {
        this.films = films;
        this.preferences = preferences;
        this.choices = choices;
    }

    /**
     * Resolves a user's stored choices, falling back to sensible defaults. The subtitle has none: null means the
     * viewer has never chosen (decision 68), which the player reads as Off unless the film needs full subtitles. Call
     * inside a transaction.
     */
    public Preferences resolve(long userId, Film film) {
        Optional<FilmChoices> found = choices.findChoices(userId, film.getId());
        UserFilmChoice own = found.map(FilmChoices::own).orElseGet(() -> new UserFilmChoice(userId, film.getId()));
        Long defaultId = found.map(FilmChoices::shared).map(FilmPreference::getDefaultEditionId).orElse(null);
        Edition edition = firstValid(film, own.getLastEditionId(), defaultId);
        Long audio = own.getAudioStreamId() != null ? own.getAudioStreamId() : defaultAudio(edition);
        return new Preferences(edition == null ? null : edition.getId(),
            own.getQuality() == null ? "auto" : own.getQuality(), audio, own.getSubtitle());
    }

    /**
     * Applies the provided fields (null means unchanged) as one user's and returns that user's preferences. Choosing
     * an edition of a film with no default makes it the default for everyone, but only when the owner chooses: a
     * viewer's choice is kept for the viewer and answered as usual, and never changes what is shared.
     */
    @Transactional
    public Preferences update(long userId, Long filmId, PlaybackDtos.PreferencesRequest request) {
        Film film = films.findById(filmId).orElseThrow(PreferencesService::noSuchFilm);
        Long chosenEditionId = null;
        if (request.editionId() != null) {
            chosenEditionId = film.getEditions().stream()
                .filter(e -> e.getId().equals(request.editionId())).findFirst()
                .orElseThrow(() -> new BadRequestException("Edition does not belong to this film")).getId();
        }
        String quality = request.quality() == null ? null : request.quality().toLowerCase(Locale.ROOT);
        if (quality != null && !QUALITIES.contains(quality)) {
            throw new BadRequestException("quality must be one of " + QUALITIES);
        }
        // The shared row is locked before the user's: library changes write the two in that order.
        // The owner is user 1 (the V43 migration), and only the owner's choice may set what everybody opens on.
        if (chosenEditionId != null && userId == AppUser.OWNER_ID) {
            makeDefaultIfNone(filmId, chosenEditionId);
        }
        UserFilmChoice stored = lockedChoice(userId, filmId);
        if (chosenEditionId != null) {
            stored.setLastEditionId(chosenEditionId);
        }
        if (quality != null) {
            stored.setQuality(quality);
        }
        if (request.audioStreamId() != null) {
            stored.setAudioStreamId(request.audioStreamId());
        }
        if (request.subtitle() != null) {
            stored.setSubtitle(request.subtitle());
        }
        choices.save(stored);
        return resolve(userId, film);
    }

    /** Remembers the edition a user last played of a film. */
    @Transactional
    public void rememberLastEdition(long userId, Long filmId, Long editionId) {
        UserFilmChoice stored = lockedChoice(userId, filmId);
        stored.setLastEditionId(editionId);
        choices.save(stored);
    }

    // The user's row, locked until the write commits, and made first if this is their first choice.
    private UserFilmChoice lockedChoice(long userId, Long filmId) {
        return choices.findForUpdate(userId, filmId).or(() -> {
            insertUnlessGone(() -> choices.insertIfAbsent(userId, filmId));
            return choices.findForUpdate(userId, filmId);
        }).orElseThrow(PreferencesService::noSuchFilm);
    }

    private void makeDefaultIfNone(Long filmId, Long editionId) {
        FilmPreference shared = preferences.findForUpdate(filmId).or(() -> {
            insertUnlessGone(() -> preferences.insertIfAbsent(filmId));
            return preferences.findForUpdate(filmId);
        }).orElseThrow(PreferencesService::noSuchFilm);
        if (shared.getDefaultEditionId() == null) {
            shared.setDefaultEditionId(editionId);
            preferences.save(shared);
        }
    }

    // If the film is deleted under us the database refuses the insert (its foreign key, which ON CONFLICT does not
    // cover), or the row is gone again before it can be locked: either way there is no such film.
    private static void insertUnlessGone(Runnable insert) {
        try {
            insert.run();
        } catch (DataIntegrityViolationException e) {
            throw noSuchFilm();
        }
    }

    private static NotFoundException noSuchFilm() {
        return new NotFoundException("No such film");
    }

    private static Edition firstValid(Film film, Long... ids) {
        for (Long id : ids) {
            Optional<Edition> match = film.getEditions().stream().filter(e -> e.getId().equals(id)).findFirst();
            if (match.isPresent()) {
                return match.get();
            }
        }
        return film.getEditions().isEmpty() ? null : film.getEditions().get(0);
    }

    private static Long defaultAudio(Edition edition) {
        MediaFile original = edition == null ? null : edition.originalFile();
        if (original == null) {
            return null;
        }
        return original.getAudioStreams().stream().filter(AudioStream::isDefault).findFirst()
            .or(() -> original.getAudioStreams().stream().findFirst())
            .map(AudioStream::getId).orElse(null);
    }
}
