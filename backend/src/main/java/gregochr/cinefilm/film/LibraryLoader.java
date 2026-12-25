package gregochr.cinefilm.film;

import gregochr.cinefilm.playback.PlaybackState;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * Loads films, on their own or with one user's playback state. The user is the signed-in one, as the controller
 * passes it. Call inside a read transaction.
 */
@Component
public class LibraryLoader {

    private final FilmRepository films;
    private final PlaybackStateRepository states;

    /** Creates the loader over the film and playback state repositories. */
    public LibraryLoader(FilmRepository films, PlaybackStateRepository states) {
        this.films = films;
        this.states = states;
    }

    /** Every film in the library, with the user's playback state. */
    public List<FilmView> loadAll(long userId) {
        return views(userId, films.findAll());
    }

    /**
     * Every film in the library without anybody's playback state, for what does not depend on who is asking. Films
     * whose files are all missing, protected or awaiting conversion are left out, as in {@link #views}.
     */
    public List<Film> films() {
        return films.findAll().stream().filter(Film::browsable).toList();
    }

    /**
     * Wraps the given films with the user's playback state. Films whose files are all missing, protected or awaiting
     * conversion are left out: they are Admin's business, not browse's.
     */
    public List<FilmView> views(long userId, Collection<Film> list) {
        Map<Long, PlaybackState> byEdition = new HashMap<>();
        states.findByUserId(userId).forEach(s -> byEdition.put(s.getEditionId(), s));
        return list.stream().filter(Film::browsable).map(f -> new FilmView(f, byEdition)).toList();
    }
}
