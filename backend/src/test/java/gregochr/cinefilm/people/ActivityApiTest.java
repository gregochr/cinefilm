package gregochr.cinefilm.people;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.SignInEvent;
import gregochr.cinefilm.auth.SignInEventRepository;
import gregochr.cinefilm.auth.SignInOutcome;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.playback.PlaybackDtos.PlaybackSnapshot;
import gregochr.cinefilm.playback.PlaybackService;
import gregochr.cinefilm.playback.PlaybackState;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

/** A viewer's activity and the clearing of the other tries, through the whole application. */
class ActivityApiTest extends ApiTestBase {

    @Autowired
    private PlaybackService playback;

    @Autowired
    private ActivityService activity;

    @Autowired
    private SignInEventRepository events;

    private Edition saved(String title, String... names) {
        Film film = film(null, title, 2000, NOW);
        for (String name : names) {
            edition(film, null, name, 100 * MIN, null);
        }
        return save(film).getEditions().get(0);
    }

    private void state(long user, Edition edition, Instant played, Instant watched) {
        PlaybackState state = new PlaybackState(user, edition.getId());
        state.setLastPlayedAt(played);
        state.setWatchedAt(watched);
        state.setWatched(watched != null);
        saveState(state);
    }

    private List<String> titles(long user) {
        return activity.of(user).films().stream().map(PeopleDtos.Activity::title).toList();
    }

    @Test
    void theNewestOfTheTwoTimesLeadsTiesByTheHigherEditionAndNobodyElsesRowsShow() {
        long viewer = createViewer();
        long other = users.saveAndFlush(new AppUser("Another", gregochr.cinefilm.auth.Role.VIEWER,
            "{bcrypt}hash", null, false, NOW)).getId();
        Edition playedOld = saved("Played old", "Theatrical");
        Edition watchedLater = saved("Watched later", "Theatrical");
        Edition tiedFirst = saved("Tied first", "Theatrical");
        Edition tiedSecond = saved("Tied second", "Theatrical");
        Edition playedLater = saved("Played later", "Theatrical");
        Edition elses = saved("Somebody else's", "Theatrical");
        state(viewer, playedOld, NOW.minusSeconds(500), null);
        state(viewer, watchedLater, NOW.minusSeconds(900), NOW.minusSeconds(100));
        state(viewer, tiedFirst, NOW.minusSeconds(200), null);
        state(viewer, tiedSecond, null, NOW.minusSeconds(200));
        state(viewer, playedLater, NOW.minusSeconds(50), NOW.minusSeconds(800));
        state(other, elses, NOW, null);
        state(AppUser.OWNER_ID, elses, NOW, null);
        state(AppUser.OWNER_ID, playedOld, NOW, NOW);

        assertThat(titles(viewer))
            .containsExactly("Played later", "Watched later", "Tied second", "Tied first", "Played old");
        assertThat(activity.of(viewer).total()).isEqualTo(5);
        assertThat(titles(other)).containsExactly("Somebody else's");
    }

    @Test
    void onlyTheFiftyMostRecentAreSentWithTheTrueTotal() {
        long viewer = createViewer();
        List<String> expected = new ArrayList<>();
        for (int n = 0; n < 52; n++) {
            state(viewer, saved("Film " + n, "Theatrical"), NOW.minusSeconds(n), null);
            if (n < 50) {
                expected.add("Film " + n);
            }
        }

        assertThat(titles(viewer)).containsExactlyElementsOf(expected);
        assertThat(activity.of(viewer).total()).isEqualTo(52);
    }

    @Test
    void theAnswerSaysWhatThePlaybackWritesDid() throws Exception {
        long viewer = createViewer();
        Edition part = saved("Part way", "Theatrical", "Director's cut");
        Edition marked = saved("Marked", "Theatrical");
        Edition hidden = saved("Hidden", "Theatrical");
        Edition undone = saved("Undone", "Theatrical");
        playback.reportProgress(viewer, part.getId(), 42 * MIN);
        playback.setWatched(viewer, marked.getId(), true);
        // Only hides: no row is made. A row made by an undo holds no time either.
        playback.setHiddenFromContinueWatching(viewer, hidden.getId(), true);
        PlaybackSnapshot before = playback.setWatched(viewer, undone.getId(), true).previous();
        playback.restore(viewer, undone.getId(), before);

        mvc.perform(get("/api/admin/people/{id}/activity", viewer))
            .andExpect(status().isOk())
            .andExpect(content().json("""
                {"films":[
                 {"filmId":%d,"title":"Marked","year":2000,"posterPath":null,"editionName":null,"browsable":true,
                  "at":"2024-03-31T23:30:00Z","positionMs":0,"runtimeMs":6000000,"watched":true,"played":false},
                 {"filmId":%d,"title":"Part way","year":2000,"posterPath":null,"editionName":"Theatrical",
                  "browsable":true,"at":"2024-03-31T23:30:00Z","positionMs":2520000,"runtimeMs":6000000,
                  "watched":false,"played":true}],
                 "total":2}""".formatted(marked.getFilm().getId(), part.getFilm().getId()),
                JsonCompareMode.STRICT));
    }

    @Test
    void theOwnerAndAnUnknownIdAre404() throws Exception {
        for (long id : new long[] {1, 999}) {
            mvc.perform(get("/api/admin/people/{id}/activity", id))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error").value("No such person"));
        }
    }

    private void tried(Long user, Instant at, String address) {
        events.saveAndFlush(new SignInEvent(user, at, SignInOutcome.REFUSED, address, null));
    }

    @Test
    void clearingKeepsViewersRowsAndEveryTryLaterThanTheOneShown() throws Exception {
        // Rows another test's log writer committed are not this one's: gone for this test, then rolled back.
        events.deleteAll();
        long viewer = createViewer();
        Instant shown = TestData.NOW.minusSeconds(10);
        tried(null, shown.minusSeconds(100), "192.0.2.1");
        tried(null, shown, "192.0.2.2");
        tried(null, shown.plusNanos(1000), "192.0.2.3");
        tried(viewer, shown.minusSeconds(100), "192.0.2.4");

        mvc.perform(authed(MockMvcRequestBuilders.delete("/api/admin/people/sign-ins?through={at}", shown)))
            .andExpect(status().isNoContent());

        assertThat(events.findAll()).extracting(SignInEvent::getClientAddress)
            .containsExactlyInAnyOrder("192.0.2.3", "192.0.2.4");
        // Not taken for the removal of a viewer.
        assertThat(users.findById(viewer)).isPresent();
    }
}
