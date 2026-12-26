package gregochr.cinefilm.people;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.EditionRepository.FilmEditionCount;
import gregochr.cinefilm.people.PeopleDtos.Activities;
import gregochr.cinefilm.people.PeopleDtos.Activity;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import gregochr.cinefilm.playback.PlaybackStateRepository.ActivityRow;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;

/** What a viewer has watched, over mocked repositories. */
@ExtendWith(MockitoExtension.class)
class ActivityServiceTest {

    private static final Instant EARLIER = NOW.minusSeconds(60);

    @Mock
    private AppUserRepository users;

    @Mock
    private PlaybackStateRepository states;

    @Mock
    private EditionRepository editions;

    private ActivityService activity;

    @BeforeEach
    void create() {
        activity = new ActivityService(users, states, editions);
    }

    private static ActivityRow row(long filmId, long runtimeMs, Instant played, Instant watched) {
        return new ActivityRow(filmId, "Film " + filmId, 2000, "/p.jpg", "Theatrical", runtimeMs, 5 * MIN,
            watched != null, played, watched);
    }

    private void viewerWith(long total, ActivityRow... rows) {
        when(users.findById(7L)).thenReturn(Optional.of(
            new AppUser("A viewer", Role.VIEWER, "{bcrypt}hash", null, false, NOW)));
        when(states.findActivity(7, PageRequest.of(0, 50))).thenReturn(
            new PageImpl<>(List.of(rows), PageRequest.of(0, 50), total));
    }

    @Test
    void anItemTakesTheLaterTimeAndSaysWhetherItWasEverPlayed() {
        viewerWith(3, row(1, 100 * MIN, EARLIER, NOW), row(2, 100 * MIN, NOW, EARLIER),
            row(3, 0, null, EARLIER));
        when(editions.countVisibleByFilmIdIn(List.of(1L, 2L, 3L))).thenReturn(List.of(
            new FilmEditionCount(1L, 2), new FilmEditionCount(2L, 1)));

        assertThat(activity.of(7).films()).containsExactly(
            new Activity(1, "Film 1", 2000, "/p.jpg", "Theatrical", true, NOW, 5 * MIN, 100 * MIN, true, true),
            new Activity(2, "Film 2", 2000, "/p.jpg", null, true, NOW, 5 * MIN, 100 * MIN, true, true),
            new Activity(3, "Film 3", 2000, "/p.jpg", null, false, EARLIER, 5 * MIN, null, true, false));
    }

    @Test
    void aPlayedEditionThatIsNotWatchedTakesItsPlayedTimeAndTheTotalIsTheQuerys() {
        viewerWith(61, row(1, 100 * MIN, NOW, null));
        when(editions.countVisibleByFilmIdIn(List.of(1L))).thenReturn(List.of(new FilmEditionCount(1L, 1)));

        Activities found = activity.of(7);

        assertThat(found.total()).isEqualTo(61);
        assertThat(found.films()).extracting(Activity::at, Activity::played)
            .containsExactly(org.assertj.core.groups.Tuple.tuple(NOW, true));
    }

    @Test
    void aViewerWithNothingAsksForNoEditions() {
        viewerWith(0);

        assertThat(activity.of(7)).isEqualTo(new Activities(List.of(), 0));
        verifyNoInteractions(editions);
    }

    @Test
    void theOwnersAndAnUnknownIdHaveNoActivity() {
        when(users.findById(1L)).thenReturn(Optional.of(new AppUser("owner", Role.OWNER, null, null, false, NOW)));
        when(users.findById(99L)).thenReturn(Optional.empty());

        for (long id : new long[] {1, 99}) {
            assertThatThrownBy(() -> activity.of(id)).isInstanceOf(NotFoundException.class)
                .hasMessage("No such person");
        }
        verifyNoInteractions(states, editions);
    }
}
