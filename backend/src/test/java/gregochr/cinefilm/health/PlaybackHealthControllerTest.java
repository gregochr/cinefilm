package gregochr.cinefilm.health;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.SignedIn;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.TrustedIngress;
import gregochr.cinefilm.auth.SecurityConfig;
import gregochr.cinefilm.auth.ViewerCheck;
import gregochr.cinefilm.auth.SignedInUser;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.health.HealthDtos.ChartList;
import gregochr.cinefilm.health.HealthDtos.ChartPart;
import gregochr.cinefilm.health.HealthDtos.ChartRow;
import gregochr.cinefilm.health.HealthDtos.PlaybackList;
import gregochr.cinefilm.health.HealthDtos.PlaybackPage;
import gregochr.cinefilm.health.HealthDtos.PlaybackRow;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.json.JsonMapper;

@WebMvcTest(PlaybackHealthController.class)
@Import(SecurityConfig.class)
@TrustedIngress
class PlaybackHealthControllerTest {

    private static final String JSON = "application/json";
    private static final String ID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
    private static final String OTHER_ID = "0a1b2c3d-0000-4000-8000-0123456789ab";
    private static final String BODY = "{\"seq\":4,\"editionId\":11}";

    @Autowired
    private MockMvc mvc;

    @MockitoBean
    private PlaybackHealthService health;

    @MockitoBean
    private ViewerCheck viewers;

    private static final SignedInUser VIEWER = new SignedInUser(2, "viewer", Role.VIEWER, TestData.NOW);

    // The check is a stand-in here, so it is told which sign-ins these tests use still stand.
    @BeforeEach
    void theSignInsStand() {
        when(viewers.stillStands(new SignedInUser(1, "owner", Role.OWNER, TestData.NOW))).thenReturn(true);
        when(viewers.stillStands(new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW))).thenReturn(true);
    }

    private static MockHttpServletRequestBuilder signedIn(MockHttpServletRequestBuilder request) {
        return request.with(SignedIn.owner()).header("X-CineFilm", "1");
    }

    // PUT

    @Test
    void theIdAndTheRawBodyReachTheServiceAndTheAnswerIs204WithNoBody() throws Exception {
        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON).content(BODY))
            .andExpect(status().isNoContent())
            .andExpect(content().string(""));

        verify(health).report(1L, ID, BODY);
    }

    @Test
    void aBodyThatIsNotJsonStillReachesTheServiceAsText() throws Exception {
        doThrow(new BadRequestException("Invalid health report")).when(health).report(1L, ID, "not json");

        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON).content("not json"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid health report"));
    }

    @Test
    void aRefusalFromTheServiceIsA400WithItsMessage() throws Exception {
        doThrow(new BadRequestException("Invalid health report")).when(health).report(1L, ID, BODY);

        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON).content(BODY))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid health report"));
    }

    @Test
    void anUnknownEditionIsA404WithTheServicesMessage() throws Exception {
        doThrow(new NotFoundException("No such edition")).when(health).report(1L, ID, BODY);

        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON).content(BODY))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such edition"));
    }

    @Test
    void aMissingBodyReachesTheServiceAsAnEmptyString() throws Exception {
        doThrow(new BadRequestException("Invalid health report")).when(health).report(1L, ID, "");

        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid health report"));
    }

    @Test
    void aBodyOfExactlyTwentyThousandCharactersReachesTheServiceWhole() throws Exception {
        String body = "a".repeat(20_000);

        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON).content(body))
            .andExpect(status().isNoContent());

        verify(health).report(1L, ID, body);
    }

    @Test
    void aBodyOfTwentyThousandAndOneCharactersReachesTheServiceAsNullAndIsA400() throws Exception {
        doThrow(new BadRequestException("Invalid health report")).when(health).report(1L, ID, null);

        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON)
                .content("a".repeat(20_001)))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid health report"));
    }

    @Test
    void nonAsciiTextArrivesIntact() throws Exception {
        String body = "{\"operator\":\"Caf\u00e9 R\u00e9seau \u2014 \u5317\u4eac\"}";

        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON)
                .content(body.getBytes(StandardCharsets.UTF_8)))
            .andExpect(status().isNoContent());

        verify(health).report(1L, ID, body);
    }

    @Test
    void signedOutIsA401() throws Exception {
        mvc.perform(put("/api/playback-health/{id}", ID).header("X-CineFilm", "1").contentType(JSON).content(BODY))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
    }

    @Test
    void theMissingCsrfHeaderIsA403() throws Exception {
        mvc.perform(put("/api/playback-health/{id}", ID).with(SignedIn.owner()).contentType(JSON).content(BODY))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));
    }

    @Test
    void whenTwoFirstReportsRaceTheLoserIsAskedAgainWithTheSameArgumentsAndTheAnswerIs204() throws Exception {
        doThrow(new DataIntegrityViolationException("duplicate key"))
            .doNothing()
            .when(health).report(1L, ID, BODY);

        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON).content(BODY))
            .andExpect(status().isNoContent());

        // Asked once, lost the race, asked once more with the very same arguments.
        verify(health, times(2)).report(1L, ID, BODY);
    }

    @Test
    void aRaceThatFailsAgainIsNotA204() throws Exception {
        doThrow(new DataIntegrityViolationException("duplicate key"))
            .doThrow(new DataIntegrityViolationException("duplicate key again"))
            .when(health).report(1L, ID, BODY);

        assertThatThrownBy(() -> mvc.perform(
                signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON).content(BODY)))
            .hasRootCauseInstanceOf(DataIntegrityViolationException.class)
            .hasRootCauseMessage("duplicate key again");
    }

    @Test
    void aRefusalThatIsNotARaceIsNotRetried() throws Exception {
        doThrow(new BadRequestException("Invalid health report"))
            .doNothing()
            .when(health).report(1L, ID, BODY);

        mvc.perform(signedIn(put("/api/playback-health/{id}", ID)).contentType(JSON).content(BODY))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid health report"));
    }

    // GET

    private static PlaybackRow row() {
        JsonMapper mapper = JsonMapper.builder().build();
        return new PlaybackRow(ID, 7L, "Blade Runner", 11L, Instant.parse("2024-03-31T23:00:00Z"),
            Instant.parse("2024-03-31T23:10:00Z"), "person", mapper.readTree("{\"seq\":4,\"quality\":\"auto\"}"),
            null, null);
    }

    @Test
    void theListIsReturnedAsPlaybacksWithTheReportAsJson() throws Exception {
        when(health.recent()).thenReturn(new PlaybackList(List.of(row())));

        mvc.perform(signedIn(get("/api/admin/playback-health")))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.playbacks.length()").value(1))
            .andExpect(jsonPath("$.playbacks[0].playbackId").value(ID))
            .andExpect(jsonPath("$.playbacks[0].filmId").value(7))
            .andExpect(jsonPath("$.playbacks[0].filmTitle").value("Blade Runner"))
            .andExpect(jsonPath("$.playbacks[0].editionId").value(11))
            .andExpect(jsonPath("$.playbacks[0].startedAt").value("2024-03-31T23:00:00Z"))
            .andExpect(jsonPath("$.playbacks[0].updatedAt").value("2024-03-31T23:10:00Z"))
            .andExpect(jsonPath("$.playbacks[0].report.seq").value(4))
            .andExpect(jsonPath("$.playbacks[0].report.quality").value("auto"));
    }

    @Test
    void theViewingIdAndTheJourneyLinkAreInTheJsonOnlyWhenTheRowHasThem() throws Exception {
        PlaybackRow plain = row();
        PlaybackRow rich = new PlaybackRow(OTHER_ID, 7L, "Blade Runner", 11L, plain.startedAt(), plain.updatedAt(),
            "person", plain.report(), ID, true);
        when(health.recent()).thenReturn(new PlaybackList(List.of(plain, rich)));

        mvc.perform(signedIn(get("/api/admin/playback-health")))
            .andExpect(jsonPath("$.playbacks[0].viewingId").doesNotExist())
            .andExpect(jsonPath("$.playbacks[0].linkedToJourney").doesNotExist())
            .andExpect(jsonPath("$.playbacks[1].viewingId").value(ID))
            .andExpect(jsonPath("$.playbacks[1].linkedToJourney").value(true));
    }

    // DELETE

    @Test
    void deleteAskedOfTheServiceWithTheIdAnswers204WithNoBody() throws Exception {
        mvc.perform(signedIn(delete("/api/admin/playback-health/{id}", ID)))
            .andExpect(status().isNoContent())
            .andExpect(content().string(""));

        verify(health).delete(ID);
    }

    @Test
    void deleteOfAnUnknownIdIsA404WithTheServicesMessage() throws Exception {
        doThrow(new NotFoundException("No such playback")).when(health).delete(ID);

        mvc.perform(signedIn(delete("/api/admin/playback-health/{id}", ID)))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such playback"));
    }

    @Test
    void deleteOfAMalformedIdIsA400WithTheServicesMessage() throws Exception {
        doThrow(new BadRequestException("Invalid request")).when(health).delete("not-an-id");

        mvc.perform(signedIn(delete("/api/admin/playback-health/{id}", "not-an-id")))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void deleteOfAPlaybackStillPlayingIsA409WithTheServicesMessage() throws Exception {
        doThrow(new ConflictException("Still playing")).when(health).delete(ID);

        mvc.perform(signedIn(delete("/api/admin/playback-health/{id}", ID)))
            .andExpect(status().isConflict())
            .andExpect(jsonPath("$.error").value("Still playing"));
    }

    @Test
    void deleteSignedOutIsA401AndTheServiceIsNotAsked() throws Exception {
        mvc.perform(delete("/api/admin/playback-health/{id}", ID).header("X-CineFilm", "1"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));

        verifyNoInteractions(health);
    }

    @Test
    void deleteWithoutTheCsrfHeaderIsA403AndTheServiceIsNotAsked() throws Exception {
        mvc.perform(delete("/api/admin/playback-health/{id}", ID).with(SignedIn.owner()))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));

        verifyNoInteractions(health);
    }

    @Test
    void oneViewingIsReturnedByItsId() throws Exception {
        when(health.one(ID)).thenReturn(row());

        mvc.perform(signedIn(get("/api/admin/playback-health/{id}", ID)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.playbackId").value(ID))
            .andExpect(jsonPath("$.filmTitle").value("Blade Runner"))
            .andExpect(jsonPath("$.report.seq").value(4));
    }

    @Test
    void aMissingViewingIsA404WithTheServicesMessage() throws Exception {
        when(health.one(ID)).thenThrow(new NotFoundException("No such playback"));

        mvc.perform(signedIn(get("/api/admin/playback-health/{id}", ID)))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such playback"));
    }

    @Test
    void theListWithNoParametersHasNoTotal() throws Exception {
        when(health.recent()).thenReturn(new PlaybackList(List.of(row())));

        mvc.perform(signedIn(get("/api/admin/playback-health")))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.total").doesNotExist());
    }

    @Test
    void theParametersReachTheServiceAndTheAnswerCarriesTheTotal() throws Exception {
        when(health.query(Instant.parse("2024-03-01T00:00:00Z"), 180_000L, true, null, 2, 50))
            .thenReturn(new PlaybackPage(List.of(row()), 123));

        mvc.perform(signedIn(get("/api/admin/playback-health"))
                .param("since", "2024-03-01T00:00:00Z").param("minWatchedMs", "180000")
                .param("problems", "true").param("page", "2").param("size", "50"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(123))
            .andExpect(jsonPath("$.playbacks[0].playbackId").value(ID));
    }

    @Test
    void oneParameterAloneIsEnoughToSelectTheFilteredList() throws Exception {
        when(health.query(null, null, null, null, 1, null)).thenReturn(new PlaybackPage(List.of(), 0));

        mvc.perform(signedIn(get("/api/admin/playback-health")).param("page", "1"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(0))
            .andExpect(jsonPath("$.playbacks.length()").value(0));
    }

    @Test
    void aBadSinceIsA400() throws Exception {
        mvc.perform(signedIn(get("/api/admin/playback-health")).param("since", "yesterday"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void anUnrelatedParameterLeavesTheOldShapeWithNoTotal() throws Exception {
        when(health.recent()).thenReturn(new PlaybackList(List.of(row())));

        mvc.perform(signedIn(get("/api/admin/playback-health")).param("foo", "1"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.playbacks.length()").value(1))
            .andExpect(jsonPath("$.total").doesNotExist());
    }

    @Test
    void theFirstValueOfARepeatedParameterWins() throws Exception {
        when(health.query(null, null, null, null, null, 1)).thenReturn(new PlaybackPage(List.of(), 0));

        mvc.perform(signedIn(get("/api/admin/playback-health")).param("size", "1", "50"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(0));
    }

    @Test
    void aPresentButEmptyParameterIsA400NotTheOldShape() throws Exception {
        for (String name : List.of("since", "minWatchedMs", "problems", "source", "page", "size")) {
            mvc.perform(signedIn(get("/api/admin/playback-health")).param(name, ""))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("Invalid request"));
        }
    }

    @Test
    void aChartSinceOutsideYears1970To9999IsA400AndTheEdgesAreAccepted() throws Exception {
        for (String bad : List.of("1969-12-31T23:59:59Z", "+10000-01-01T00:00:00Z")) {
            mvc.perform(signedIn(get("/api/admin/playback-health/chart")).param("since", bad))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("Invalid request"));
        }
        when(health.chart(Instant.parse("1970-01-01T00:00:00Z"))).thenReturn(new ChartList(List.of()));
        when(health.chart(Instant.parse("9999-12-31T23:59:59Z"))).thenReturn(new ChartList(List.of()));
        mvc.perform(signedIn(get("/api/admin/playback-health/chart")).param("since", "1970-01-01T00:00:00Z"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.sessions").isArray());
        mvc.perform(signedIn(get("/api/admin/playback-health/chart")).param("since", "9999-12-31T23:59:59Z"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.sessions").isArray());
        verify(health).chart(Instant.parse("1970-01-01T00:00:00Z"));
        verify(health).chart(Instant.parse("9999-12-31T23:59:59Z"));
    }

    @Test
    void theFirstValueOfARepeatedChartSinceWins() throws Exception {
        when(health.chart(Instant.parse("2024-03-01T00:00:00Z"))).thenReturn(new ChartList(List.of()));

        mvc.perform(signedIn(get("/api/admin/playback-health/chart"))
                .param("since", "2024-03-01T00:00:00Z", "2020-01-01T00:00:00Z"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.sessions").isArray());
        verify(health).chart(Instant.parse("2024-03-01T00:00:00Z"));
    }

    @Test
    void anEmptyChartSinceIsA400() throws Exception {
        mvc.perform(signedIn(get("/api/admin/playback-health/chart")).param("since", ""))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void aProblemsValueThatIsNotTrueOrFalseIsA400() throws Exception {
        mvc.perform(signedIn(get("/api/admin/playback-health")).param("problems", "1"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void aSourceParameterReachesTheServiceAndEitherWordIsAccepted() throws Exception {
        when(health.query(null, null, null, "robot", null, null)).thenReturn(new PlaybackPage(List.of(row()), 1));
        when(health.query(null, null, null, "person", null, null)).thenReturn(new PlaybackPage(List.of(), 0));

        mvc.perform(signedIn(get("/api/admin/playback-health")).param("source", "robot"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(1))
            .andExpect(jsonPath("$.playbacks[0].source").value("person"));
        mvc.perform(signedIn(get("/api/admin/playback-health")).param("source", "person"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(0));
    }

    @ParameterizedTest
    @ValueSource(strings = {"Robot", "both", "all", "headless"})
    void aSourceThatIsNeitherPersonNorRobotIsA400(String value) throws Exception {
        mvc.perform(signedIn(get("/api/admin/playback-health")).param("source", value))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void aBadNumberIsA400() throws Exception {
        mvc.perform(signedIn(get("/api/admin/playback-health")).param("size", "many"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void aRefusalFromTheServiceIsA400() throws Exception {
        when(health.query(null, null, null, null, null, 101)).thenThrow(new BadRequestException("Invalid request"));

        mvc.perform(signedIn(get("/api/admin/playback-health")).param("size", "101"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void theChartRouteAnswersTheSessionsAndIsNotTakenForAPlaybackId() throws Exception {
        ChartRow session = new ChartRow(ID, 7L, "Blade Runner", Instant.parse("2024-03-31T23:00:00Z"), 200_000, 2,
            9_400, 2_380L, "train", Map.of("480p", 58_000L), "Mozilla/5.0", true,
            Instant.parse("2024-03-31T23:50:00Z"), "person", List.of(
                new ChartPart(ID, Instant.parse("2024-03-31T23:00:00Z"), Instant.parse("2024-03-31T23:20:00Z"),
                    120_000, "train"),
                new ChartPart(OTHER_ID, Instant.parse("2024-03-31T23:21:00Z"), Instant.parse("2024-03-31T23:50:00Z"),
                    80_000, "home")));
        when(health.chart(Instant.parse("2024-03-01T00:00:00Z"))).thenReturn(new ChartList(List.of(session)));

        mvc.perform(signedIn(get("/api/admin/playback-health/chart")).param("since", "2024-03-01T00:00:00Z"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.sessions.length()").value(1))
            .andExpect(jsonPath("$.sessions[0].playbackId").value(ID))
            .andExpect(jsonPath("$.sessions[0].watchedMs").value(200000))
            .andExpect(jsonPath("$.sessions[0].stallCount").value(2))
            .andExpect(jsonPath("$.sessions[0].startupMs").value(2380))
            .andExpect(jsonPath("$.sessions[0].environment").value("train"))
            .andExpect(jsonPath("$.sessions[0].rungMs['480p']").value(58000))
            .andExpect(jsonPath("$.sessions[0].userAgent").value("Mozilla/5.0"))
            .andExpect(jsonPath("$.sessions[0].touch").value(true))
            .andExpect(jsonPath("$.sessions[0].endedAt").value("2024-03-31T23:50:00Z"))
            .andExpect(jsonPath("$.sessions[0].parts.length()").value(2))
            .andExpect(jsonPath("$.sessions[0].parts[0].playbackId").value(ID))
            .andExpect(jsonPath("$.sessions[0].parts[0].startedAt").value("2024-03-31T23:00:00Z"))
            .andExpect(jsonPath("$.sessions[0].parts[0].endedAt").value("2024-03-31T23:20:00Z"))
            .andExpect(jsonPath("$.sessions[0].parts[0].watchedMs").value(120000))
            .andExpect(jsonPath("$.sessions[0].parts[0].environment").value("train"))
            .andExpect(jsonPath("$.sessions[0].parts[1].playbackId").value(OTHER_ID))
            .andExpect(jsonPath("$.sessions[0].parts[1].environment").value("home"));
    }

    @Test
    void aChartRowWithNoTouchHintLeavesTheFieldOut() throws Exception {
        ChartRow session = new ChartRow(ID, 7L, "Blade Runner", Instant.parse("2024-03-31T23:00:00Z"), 200_000, 0,
            0, 900L, "home", Map.of("original", 200_000L), "Mozilla/5.0", null,
            Instant.parse("2024-03-31T23:50:00Z"), "person", List.of(new ChartPart(ID,
                Instant.parse("2024-03-31T23:00:00Z"),
                Instant.parse("2024-03-31T23:50:00Z"), 200_000, "home")));
        when(health.chart(null)).thenReturn(new ChartList(List.of(session)));

        mvc.perform(signedIn(get("/api/admin/playback-health/chart")))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.sessions[0].userAgent").value("Mozilla/5.0"))
            .andExpect(jsonPath("$.sessions[0].touch").doesNotExist());
    }

    @Test
    void theChartWithoutSinceAsksForAllOfThem() throws Exception {
        when(health.chart(null)).thenReturn(new ChartList(List.of()));

        mvc.perform(signedIn(get("/api/admin/playback-health/chart")))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.sessions.length()").value(0));
    }

    @Test
    void aBadChartSinceIsA400() throws Exception {
        mvc.perform(signedIn(get("/api/admin/playback-health/chart")).param("since", "x"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void theAdminRoutesNeedASession() throws Exception {
        mvc.perform(get("/api/admin/playback-health/chart"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
        mvc.perform(get("/api/admin/playback-health").param("page", "0"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
        mvc.perform(get("/api/admin/playback-health"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
        mvc.perform(get("/api/admin/playback-health/{id}", ID))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
    }

    // whose record

    @Test
    void aViewersReportIsStampedWithTheViewersIdFromTheSession() throws Exception {
        mvc.perform(put("/api/playback-health/{id}", ID).with(SignedIn.viewer(7)).header("X-CineFilm", "1")
                .contentType(JSON).content(BODY))
            .andExpect(status().isNoContent());

        verify(health).report(7L, ID, BODY);
    }

    @Test
    void anIdThatIsAnotherUsersIsA404() throws Exception {
        doThrow(new NotFoundException("No such playback")).when(health).report(7L, ID, BODY);

        mvc.perform(put("/api/playback-health/{id}", ID).with(SignedIn.viewer(7)).header("X-CineFilm", "1")
                .contentType(JSON).content(BODY))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such playback"));
    }

    @Test
    void whenAnotherUsersFirstReportWinsTheRaceTheLoserIsAnswered404() throws Exception {
        doThrow(new DataIntegrityViolationException("duplicate key"))
            .doThrow(new NotFoundException("No such playback"))
            .when(health).report(7L, ID, BODY);

        mvc.perform(put("/api/playback-health/{id}", ID).with(SignedIn.viewer(7)).header("X-CineFilm", "1")
                .contentType(JSON).content(BODY))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such playback"));
    }

    @Test
    void aReportWhoseUserWasRemovedOnTheWayIs401NotAServerError() throws Exception {
        // Stands when the request arrives, gone by the time the second insert has been refused.
        when(viewers.stillStands(VIEWER)).thenReturn(true, false);
        doThrow(new DataIntegrityViolationException("no such user")).when(health).report(2L, ID, BODY);

        mvc.perform(put("/api/playback-health/{id}", ID).with(SignedIn.viewer()).header("X-CineFilm", "1")
                .contentType(JSON).content(BODY))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
    }
}
