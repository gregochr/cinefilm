package gregochr.cinefilm.people;

import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.EditionRepository.FilmEditionCount;
import gregochr.cinefilm.people.PeopleDtos.Activities;
import gregochr.cinefilm.people.PeopleDtos.Activity;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import gregochr.cinefilm.playback.PlaybackStateRepository.ActivityRow;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** What a viewer has watched, for the owner. The owner's own is not shown: it answers as an unknown id does. */
@Service
public class ActivityService {

    static final int MOST = 50;

    private final AppUserRepository users;
    private final PlaybackStateRepository states;
    private final EditionRepository editions;

    /** Creates the service. */
    public ActivityService(AppUserRepository users, PlaybackStateRepository states, EditionRepository editions) {
        this.users = users;
        this.states = states;
        this.editions = editions;
    }

    /** The {@value #MOST} editions a viewer most recently played or marked watched, and how many there are. */
    @Transactional(readOnly = true)
    public Activities of(long id) {
        users.findById(id).filter(user -> user.getRole() == Role.VIEWER).orElseThrow(PeopleService::noSuchPerson);
        Page<ActivityRow> found = states.findActivity(id, PageRequest.of(0, MOST));
        List<Long> filmIds = found.getContent().stream().map(ActivityRow::filmId).distinct().toList();
        // The editions each film has to choose from: none means it has no page, more than one that they are named.
        Map<Long, Long> visible = filmIds.isEmpty() ? Map.of() : editions.countVisibleByFilmIdIn(filmIds).stream()
            .collect(Collectors.toMap(FilmEditionCount::filmId, FilmEditionCount::count));
        return new Activities(found.getContent().stream()
            .map(row -> activity(row, visible.getOrDefault(row.filmId(), 0L)))
            .toList(), found.getTotalElements());
    }

    private static Activity activity(ActivityRow row, long editionCount) {
        return new Activity(row.filmId(), row.title(), row.year(), row.posterPath(),
            editionCount > 1 ? row.editionName() : null, editionCount > 0,
            later(row.lastPlayedAt(), row.watchedAt()), row.positionMs(),
            row.runtimeMs() > 0 ? row.runtimeMs() : null, row.watched(), row.lastPlayedAt() != null);
    }

    private static Instant later(Instant played, Instant watched) {
        if (played == null) {
            return watched;
        }
        return watched != null && watched.isAfter(played) ? watched : played;
    }
}
