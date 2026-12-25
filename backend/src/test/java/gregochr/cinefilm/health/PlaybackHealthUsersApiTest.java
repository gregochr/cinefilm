package gregochr.cinefilm.health;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static gregochr.cinefilm.health.HealthSamples.example;
import static gregochr.cinefilm.health.HealthSamples.text;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.SignedIn;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import tools.jackson.databind.node.ObjectNode;

/** The owner and a second viewer, each with a record of the same edition: who may write it and who reads it. */
class PlaybackHealthUsersApiTest extends ApiTestBase {

    private static final String OWNERS = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
    private static final String VIEWERS = "0a1b2c3d-0000-4000-8000-0123456789ab";

    @Autowired
    private PlaybackHealthRepository health;

    @Autowired
    private EntityManager entityManager;

    private Edition watched;
    private long viewer;

    @BeforeEach
    void data() {
        Film film = film(null, "Blade Runner", 1982, NOW, "Sci-fi");
        watched = edition(film, null, "The Final Cut", 100 * MIN, null);
        file(watched, "/nowhere/final.mp4");
        save(film);
        viewer = createViewer();
    }

    private ObjectNode report(long seq) {
        ObjectNode report = example(watched.getId(), seq);
        report.put("watchedMs", 200_000);
        return report;
    }

    private MockHttpServletRequestBuilder asViewer(String id, ObjectNode body) {
        return MockMvcRequestBuilders.put("/api/playback-health/{id}", id).with(SignedIn.viewer(viewer))
            .header("X-CineFilm", "1").contentType("application/json").content(text(body));
    }

    private MockHttpServletRequestBuilder asOwner(String id, ObjectNode body) {
        return put("/api/playback-health/{id}", id).content(text(body));
    }

    private void both() throws Exception {
        mvc.perform(asOwner(OWNERS, report(4))).andExpect(status().isNoContent());
        mvc.perform(asViewer(VIEWERS, report(4))).andExpect(status().isNoContent());
    }

    private PlaybackHealth stored(String id) {
        entityManager.flush();
        entityManager.clear();
        return health.findByPlaybackId(id).orElseThrow();
    }

    @Test
    void eachRecordIsStampedWithWhoeverSignedInWhateverTheBodySays() throws Exception {
        ObjectNode forged = report(4);
        forged.put("userId", 1);

        mvc.perform(asViewer(VIEWERS, forged)).andExpect(status().isNoContent());
        mvc.perform(asOwner(OWNERS, report(4))).andExpect(status().isNoContent());

        assertThat(stored(VIEWERS).getUserId()).isEqualTo(viewer);
        assertThat(stored(OWNERS).getUserId()).isEqualTo(1L);
    }

    @Test
    void neitherCanReplaceTheOthersRecord() throws Exception {
        both();

        mvc.perform(asViewer(OWNERS, report(9))).andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such playback"));
        mvc.perform(asOwner(VIEWERS, report(9))).andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such playback"));

        assertThat(stored(OWNERS).getSeq()).isEqualTo(4);
        assertThat(stored(VIEWERS).getSeq()).isEqualTo(4);
    }

    @Test
    void eachCanStillReplaceItsOwn() throws Exception {
        both();

        mvc.perform(asViewer(VIEWERS, report(9))).andExpect(status().isNoContent());

        assertThat(stored(VIEWERS).getSeq()).isEqualTo(9);
    }

    @Test
    void adminsListsChartAndCountsHoldOnlyTheOwnersRecords() throws Exception {
        both();

        mvc.perform(get("/api/admin/playback-health"))
            .andExpect(jsonPath("$.playbacks.length()").value(1))
            .andExpect(jsonPath("$.playbacks[0].playbackId").value(OWNERS));
        mvc.perform(get("/api/admin/playback-health").param("page", "0"))
            .andExpect(jsonPath("$.total").value(1))
            .andExpect(jsonPath("$.playbacks[0].playbackId").value(OWNERS));
        mvc.perform(get("/api/admin/playback-health/chart"))
            .andExpect(jsonPath("$.sessions.length()").value(1))
            .andExpect(jsonPath("$.sessions[0].playbackId").value(OWNERS))
            .andExpect(jsonPath("$.sessions[0].parts.length()").value(1));
        mvc.perform(get("/api/admin/summary")).andExpect(jsonPath("$.playback.films").value(1));
        mvc.perform(get("/api/admin/playback-health/{id}", VIEWERS)).andExpect(status().isNotFound());
    }

    @Test
    void playingNowShowsBothSoThatTheOwnerCanStopEither() throws Exception {
        both();

        mvc.perform(get("/api/admin/summary"))
            .andExpect(jsonPath("$.playingNow.length()").value(2))
            .andExpect(jsonPath("$.playingNow[*].playbackId").value(
                containsInAnyOrder(OWNERS, VIEWERS)));
    }
}
