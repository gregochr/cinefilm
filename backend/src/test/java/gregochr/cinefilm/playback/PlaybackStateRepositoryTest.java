package gregochr.cinefilm.playback;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static gregochr.cinefilm.TestData.key;
import static gregochr.cinefilm.TestData.state;
import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** The per-user table on H2: whose rows each query reads and each delete removes. */
class PlaybackStateRepositoryTest extends ApiTestBase {

    private Edition first;
    private Edition second;
    private Long viewer;

    @BeforeEach
    void data() {
        Film film = film(null, "Heat", 1995, NOW);
        first = edition(film, null, "Theatrical", 100 * MIN, 90 * MIN);
        second = edition(film, null, "Extended", 110 * MIN, 100 * MIN);
        films.saveAndFlush(film);
        viewer = createViewer();
    }

    private void viewers(Edition edition, long positionMs, boolean hidden) {
        PlaybackState state = new PlaybackState(viewer, edition.getId());
        state.setPositionMs(positionMs);
        state.setLastPlayedAt(NOW);
        state.setHiddenFromContinueWatching(hidden);
        saveState(state);
    }

    @Test
    void eachUserHasTheirOwnRowForTheSameEdition() {
        saveState(state(first, 10 * MIN, false, NOW.minus(Duration.ofDays(1)), null));
        viewers(first, 20 * MIN, false);

        assertThat(states.findByUserId(AppUser.OWNER_ID)).extracting(PlaybackState::getPositionMs)
            .containsExactly(10 * MIN);
        assertThat(states.findByUserId(viewer)).extracting(PlaybackState::getPositionMs).containsExactly(20 * MIN);
        assertThat(states.findById(key(first.getId()))).get().extracting(PlaybackState::getPositionMs)
            .isEqualTo(10 * MIN);
    }

    @Test
    void theReadsThatAskWhetherAnyoneIsPlayingSeeEveryUser() {
        saveState(state(first, 0, true, NOW.minus(Duration.ofDays(1)), NOW));
        viewers(second, 5 * MIN, false);

        assertThat(states.findInProgressEditionIds()).containsExactly(second.getId());
        assertThat(states.findLatestLastPlayedAt()).isEqualTo(NOW);
    }

    @Test
    void anEditionTwoUsersArePastTheMarkerOfIsCountedOnce() {
        saveState(state(first, 95 * MIN, false, NOW, null));
        viewers(first, 96 * MIN, false);
        viewers(second, 99 * MIN, false);

        assertThat(states.countInProgressAtOrPastMarker(List.of(first.getId(), second.getId()))).isEqualTo(1);
    }

    @Test
    void deletingByEditionTakesEveryUsersRowsAndOnlyThoseEditions() {
        saveState(state(first, MIN, false, NOW, null));
        viewers(first, MIN, false);
        viewers(second, MIN, false);

        assertThat(states.deleteByEditionIds(List.of(first.getId()))).isEqualTo(2);

        assertThat(states.findAll()).extracting(PlaybackState::getEditionId).containsExactly(second.getId());
    }

    @Test
    void theLegacyDeleteTakesOnlyTheOldTablesRowsOfThoseEditions() {
        insertLegacyState(first.getId());
        insertLegacyState(second.getId());
        saveState(state(first, MIN, false, NOW, null));

        assertThat(states.deleteLegacyByEditionIds(List.of(first.getId()))).isEqualTo(1);

        assertThat(legacyStates(first.getId())).isZero();
        assertThat(legacyStates(second.getId())).isOne();
        assertThat(states.count()).isEqualTo(1);
    }
}
