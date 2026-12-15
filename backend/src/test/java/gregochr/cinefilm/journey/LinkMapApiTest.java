package gregochr.cinefilm.journey;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.health.PlaybackHealth;
import gregochr.cinefilm.health.PlaybackHealthRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import java.util.List;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

/**
 * The link map end to end on H2: two stored journeys with made-up positions in an ocean, whose rounds are good or
 * bad by the logger's internet check alone, read through the real repositories and the real route.
 */
class LinkMapApiTest extends ApiTestBase {

    private static final String URL = "/api/journeys/link-map";

    @Autowired
    private JourneyRepository journeys;
    @Autowired
    private JourneySampleRepository samples;
    @Autowired
    private JourneyPlaybackRepository links;
    @Autowired
    private PlaybackHealthRepository playbacks;
    @Autowired
    private TrackPointService trackPoints;
    @Autowired
    private EntityManager entityManager;
    @Autowired
    private EntityManagerFactory entityManagerFactory;

    private Long withABadRound;

    @BeforeEach
    void twoJourneys() {
        withABadRound = journey(1_000L, 0.5, 100, 5_000, 100);
        journey(2_000L, 0.6, 100, 100, 100);
    }

    private Long journey(long runStartedMs, double latitude, int... probes) {
        Long id = journeys.saveAndFlush(JourneyTestData.journey(runStartedMs, 0, null)).getId();
        for (int round = 0; round < probes.length; round++) {
            JourneySample sample = JourneyTestData.sample(id, round);
            sample.setLatitude(latitude + round * 0.005);
            sample.setLongitude(-20.0);
            sample.setProbeMs(probes[round]);
            samples.saveAndFlush(sample);
        }
        return id;
    }

    @Test
    void theMapHasEveryTrackWithItsPointsAndStretchesAndNothingThatNamesAJourney() throws Exception {
        mvc.perform(get(URL))
            .andExpect(status().isOk())
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(content().json("""
                {"tracks":[
                  {"points":[{"latitude":0.6,"longitude":-20.0,"courseDeg":null,"t":0},
                             {"latitude":0.605,"longitude":-20.0,"courseDeg":null,"t":30},
                             {"latitude":0.61,"longitude":-20.0,"courseDeg":null,"t":60}],
                   "stretches":[]},
                  {"points":[{"latitude":0.5,"longitude":-20.0,"courseDeg":null,"t":0},
                             {"latitude":0.505,"longitude":-20.0,"courseDeg":null,"t":30},
                             {"latitude":0.51,"longitude":-20.0,"courseDeg":null,"t":60}],
                   "stretches":[{"from":30,"to":30,"need":135.0,"durationS":60.0}]}]}
                """, true));
    }

    @Test
    void excludeJourneyLeavesThatJourneyOut() throws Exception {
        mvc.perform(get(URL + "?excludeJourney=" + withABadRound))
            .andExpect(status().isOk())
            .andExpect(content().json("""
                {"tracks":[
                  {"points":[{"latitude":0.6,"longitude":-20.0,"courseDeg":null,"t":0},
                             {"latitude":0.605,"longitude":-20.0,"courseDeg":null,"t":30},
                             {"latitude":0.61,"longitude":-20.0,"courseDeg":null,"t":60}],
                   "stretches":[]}]}
                """, true));
    }

    @Test
    void signedOutIsA401() throws Exception {
        mvc.perform(MockMvcRequestBuilders.get(URL))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
    }

    @Test
    void excludeJourneyLeavesOutTheWholeRunNotJustThatSegment() throws Exception {
        // A second segment of the first run (the train unit changed), at its own place.
        Long sibling = journeys.saveAndFlush(JourneyTestData.journey(1_000L, 1, null)).getId();
        for (int round = 0; round < 3; round++) {
            JourneySample sample = JourneyTestData.sample(sibling, round);
            sample.setLatitude(0.7 + round * 0.005);
            sample.setLongitude(-20.0);
            sample.setProbeMs(100);
            samples.saveAndFlush(sample);
        }

        mvc.perform(get(URL)).andExpect(jsonPath("$.tracks.length()").value(3));
        mvc.perform(get(URL + "?excludeJourney=" + sibling))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.tracks.length()").value(1))
            .andExpect(jsonPath("$.tracks[0].points[0].latitude").value(0.6));
    }

    /** A viewing whose minutes 1 and 2 (the journeys' rounds) were good, linked to the journey. */
    private void watched(Long journeyId, String playbackId) {
        PlaybackHealth viewing = JourneyTestData.playback(playbackId);
        viewing.setSummary("{\"seekCount\":0,\"minutes\":[[1,900,3,60000,0,30,3],[2,900,3,60000,0,30,3]]}");
        links.saveAndFlush(JourneyTestData.link(journeyId, playbacks.saveAndFlush(viewing).getId()));
    }

    @Test
    void aJourneyWhoseViewingWasGoodHasNoStretchWhereAnUnwatchedOneWithTheSameChecksHas() throws Exception {
        Long watchedJourney = journey(3_000L, 0.7, 100, 5_000, 100);
        Long unwatched = journey(4_000L, 0.8, 100, 5_000, 100);
        watched(watchedJourney, "00000000-0000-4000-8000-000000000001");

        // Newest run first: the unwatched journey's slow check is a bad point (60 s between its neighbours, 135),
        // the watched one's is covered by the good minute of its viewing; the two older journeys are as before.
        mvc.perform(get(URL))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.tracks.length()").value(4))
            .andExpect(jsonPath("$.tracks[0].stretches.length()").value(1))
            .andExpect(jsonPath("$.tracks[0].stretches[0].need").value(135.0))
            .andExpect(jsonPath("$.tracks[0].stretches[0].durationS").value(60.0))
            .andExpect(jsonPath("$.tracks[1].stretches.length()").value(0))
            .andExpect(jsonPath("$.tracks[3].stretches[0].need").value(135.0));
        assertThat(trackPoints.pointsOfAll(List.of(watchedJourney, unwatched)))
            .containsEntry(watchedJourney, trackPoints.pointsOf(watchedJourney))
            .containsEntry(unwatched, trackPoints.pointsOf(unwatched));
    }

    /** The statements Hibernate prepares to read the points of these journeys, from a cleared session. */
    private long statementsToRead(List<Long> journeyIds) {
        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        boolean wasEnabled = statistics.isStatisticsEnabled();
        try {
            entityManager.flush();
            entityManager.clear();
            statistics.setStatisticsEnabled(true);
            statistics.clear();
            trackPoints.pointsOfAll(journeyIds);
            return statistics.getPrepareStatementCount();
        } finally {
            statistics.setStatisticsEnabled(wasEnabled);
            statistics.clear();
        }
    }

    /** A made-up film with one edition of a made-up 100 minute file, saved: the edition's id. */
    private Long editionWithAFile(int number) {
        Film film = TestData.film(null, "Made Up " + number, 2000, TestData.NOW);
        Edition edition = TestData.edition(film, null, "Cut " + number, 6_000_000L, null);
        TestData.file(edition, "made-up-" + number + ".mp4");
        return save(film).getEditions().iterator().next().getId();
    }

    /**
     * A journey whose viewing of the edition played minutes 1 and 2 with no fragment fetched, its bank ending
     * 50 minutes in on a film of 100: bad whatever the checks say, but only when the edition's runtime is known.
     */
    private Long watchedAtTheEnd(long runStartedMs, double latitude, Long editionId, String playbackId) {
        Long id = journey(runStartedMs, latitude, 100, 100, 100);
        PlaybackHealth viewing = JourneyTestData.playback(playbackId);
        viewing.setEditionId(editionId);
        viewing.setSummary("{\"seekCount\":0,\"endPositionMs\":3000000,"
            + "\"minutes\":[[1,0,3,60000,0,30,3],[2,0,3,60000,0,30,3]]}");
        links.saveAndFlush(JourneyTestData.link(id, playbacks.saveAndFlush(viewing).getId()));
        return id;
    }

    @Test
    void theBatchedReadPreparesTheSameFourStatementsForOneJourneyAsForThreeEditionsWithFiles() {
        Long first = watchedAtTheEnd(3_000L, 0.7, editionWithAFile(1), "00000000-0000-4000-8000-000000000001");
        Long second = watchedAtTheEnd(4_000L, 0.8, editionWithAFile(2), "00000000-0000-4000-8000-000000000002");
        Long third = watchedAtTheEnd(5_000L, 0.9, editionWithAFile(3), "00000000-0000-4000-8000-000000000003");

        // The rounds, the links, the viewings and the editions with their files: one each, however many journeys
        // and editions. A lazy read of an edition's files would add one for each.
        assertThat(statementsToRead(List.of(first))).isEqualTo(4);
        assertThat(statementsToRead(List.of(first, second, third))).isEqualTo(4);
        // The runtime of each edition was known (100 minutes, from its file): the bank ending at 50 is bad, though
        // every check was good.
        entityManager.clear();
        assertThat(trackPoints.pointsOfAll(List.of(first, second, third)).values())
            .allSatisfy(points -> assertThat(points).hasSize(3).extracting(TrackPoint::state)
                .containsOnly(PointState.BAD));
    }

    @Test
    void journeysWithNoViewingPrepareNoEditionStatement() {
        Long first = journey(3_000L, 0.7, 100, 5_000, 100);
        Long second = journey(4_000L, 0.8, 100, 5_000, 100);

        // The rounds and the links only: with no viewing linked there are no editions to ask for.
        assertThat(statementsToRead(List.of(first, second))).isEqualTo(2);
    }

    @Test
    void noJourneyIsAnEmptyMap() throws Exception {
        samples.deleteAll();
        journeys.deleteAll();
        samples.flush();
        journeys.flush();

        mvc.perform(get(URL)).andExpect(status().isOk()).andExpect(content().json("{\"tracks\":[]}", true));
    }
}
