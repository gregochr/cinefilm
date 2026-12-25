package gregochr.cinefilm.health;

import static org.mockito.Mockito.verifyNoMoreInteractions;
import static gregochr.cinefilm.TestData.CLOCK;
import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static gregochr.cinefilm.health.HealthSamples.JSON;
import static gregochr.cinefilm.health.HealthSamples.client;
import static gregochr.cinefilm.health.HealthSamples.example;
import static gregochr.cinefilm.health.HealthSamples.fullMinute;
import static gregochr.cinefilm.health.HealthSamples.minutes;
import static gregochr.cinefilm.health.HealthSamples.text;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.health.HealthDtos.PlayingNow;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.health.HealthDtos.ChartPart;
import gregochr.cinefilm.health.HealthDtos.ChartRow;
import gregochr.cinefilm.health.HealthDtos.PlaybackList;
import gregochr.cinefilm.health.HealthDtos.PlaybackPage;
import gregochr.cinefilm.health.HealthDtos.PlaybackRow;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

@ExtendWith(MockitoExtension.class)
class PlaybackHealthServiceTest {

    private static final String ID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
    private static final String OTHER_ID = "0a1b2c3d-0000-4000-8000-0123456789ab";
    private static final long EDITION_ID = 11L;
    private static final long FILM_ID = 7L;

    @Mock
    private PlaybackHealthRepository repository;

    @Mock
    private EditionRepository editions;

    private PlaybackHealthService service;

    @BeforeEach
    void setUp() {
        service = new PlaybackHealthService(repository, editions, JSON, CLOCK);
    }

    private void knownEdition() {
        Film film = film(FILM_ID, "Blade Runner", 1982, NOW);
        Edition edition = edition(film, EDITION_ID, "The Final Cut", 100 * MIN, null);
        when(editions.findById(EDITION_ID)).thenReturn(Optional.of(edition));
    }

    private PlaybackHealth saved() {
        ArgumentCaptor<PlaybackHealth> captor = ArgumentCaptor.forClass(PlaybackHealth.class);
        verify(repository).save(captor.capture());
        return captor.getValue();
    }

    private static PlaybackHealth stored(long rowId, String playbackId, String summary) {
        PlaybackHealth row = new PlaybackHealth();
        row.setId(rowId);
        row.setPlaybackId(playbackId);
        row.setEditionId(EDITION_ID);
        row.setFilmId(FILM_ID);
        row.setFilmTitle("Blade Runner");
        row.setStartedAt(NOW.minusSeconds(600));
        row.setUpdatedAt(NOW.minusSeconds(60));
        row.setSeq(4);
        row.setSummary(summary);
        return row;
    }

    private static String compactExample() {
        return text(example());
    }

    // report: a new viewing

    @Test
    void theFirstReportOfAViewingSavesEveryFieldOfTheRow() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);

        service.report(1L, ID, compactExample());

        PlaybackHealth row = saved();
        assertThat(row.getPlaybackId()).isEqualTo(ID);
        assertThat(row.getEditionId()).isEqualTo(EDITION_ID);
        assertThat(row.getFilmId()).isEqualTo(FILM_ID);
        assertThat(row.getFilmTitle()).isEqualTo("Blade Runner");
        assertThat(row.getStartedAt()).isEqualTo(Instant.parse("2024-03-31T23:26:55Z"));
        assertThat(row.getUpdatedAt()).isEqualTo(NOW);
        assertThat(row.getSeq()).isEqualTo(4);
        assertThat(JSON.readTree(row.getSummary())).isEqualTo(example());
    }

    @Test
    void theFirstReportAlsoSavesTheFigureColumnsFromTheReport() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);

        service.report(1L, ID, compactExample());

        PlaybackHealth row = saved();
        assertThat(row.getWatchedMs()).isEqualTo(171_000);
        assertThat(row.getStallCount()).isEqualTo(2);
        assertThat(row.getStallMs()).isEqualTo(9_400);
        assertThat(row.getStartupMs()).isEqualTo(2_380);
        assertThat(row.isHasProblem()).isTrue();
        assertThat(row.getEnvironment()).isEqualTo("train");
    }

    @Test
    void startedAtIsTheClockMinusTheElapsedTimeOfTheReport() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);
        ObjectNode body = example();
        body.put("elapsedMs", 0);

        service.report(1L, ID, text(body));

        assertThat(saved().getStartedAt()).isEqualTo(NOW);
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void theTouchHintOfTheClientIsKeptInTheStoredSummary(boolean touch) {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);
        ObjectNode body = example();
        client(body).put("touch", touch);

        service.report(1L, ID, text(body));

        assertThat(JSON.readTree(saved().getSummary()).get("client").get("touch").asBoolean()).isEqualTo(touch);
    }

    @Test
    void aReportWithoutTheTouchHintIsStoredAsBeforeAndIsStillValid() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);

        service.report(1L, ID, compactExample());

        assertThat(JSON.readTree(saved().getSummary()).get("client").has("touch")).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"\"maybe\"", "[]", "{}"})
    void aTouchHintThatCannotBeReadAsABooleanIsRefused(String json) {
        ObjectNode body = example();
        client(body).set("touch", JSON.readTree(json));

        assertThatThrownBy(() -> service.report(1L, ID, text(body)))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    @Test
    void aTouchHintSentAsTheTextTrueIsCoercedAndStoredAsABoolean() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);
        ObjectNode body = example();
        client(body).put("touch", "true");

        service.report(1L, ID, text(body));

        assertThat(JSON.readTree(saved().getSummary()).get("client").get("touch").isBoolean()).isTrue();
        assertThat(JSON.readTree(saved().getSummary()).get("client").get("touch").asBoolean()).isTrue();
    }

    @Test
    void theRungCountersOfTheReportAreKeptInTheStoredSummary() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);
        ObjectNode body = example();
        body.put("rebanksStarted", 3);
        body.put("rebanksDone", 2);
        body.put("rebanksUndone", 1);
        body.put("marksForgotten", 4);
        body.put("heldUpgradePasses", 5);
        body.put("heldUpgradedMs", 90000);
        body.put("shortBufferMs", 240000);
        body.put("releaseAheadMinS", 110);
        body.put("depthReducedByHls", 2);

        service.report(1L, ID, text(body));

        var summary = JSON.readTree(saved().getSummary());
        assertThat(summary.get("rebanksStarted").asLong()).isEqualTo(3);
        assertThat(summary.get("rebanksDone").asLong()).isEqualTo(2);
        assertThat(summary.get("rebanksUndone").asLong()).isEqualTo(1);
        assertThat(summary.get("marksForgotten").asLong()).isEqualTo(4);
        assertThat(summary.get("heldUpgradePasses").asLong()).isEqualTo(5);
        assertThat(summary.get("heldUpgradedMs").asLong()).isEqualTo(90000);
        assertThat(summary.get("shortBufferMs").asLong()).isEqualTo(240000);
        assertThat(summary.get("releaseAheadMinS").asLong()).isEqualTo(110);
        assertThat(summary.get("depthReducedByHls").asLong()).isEqualTo(2);
    }

    @Test
    void theLookaheadRecordIsKeptInTheStoredSummaryAndNothingElseOfAStretch() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);
        ObjectNode body = example();
        body.put("lookaheadMinutes", 14);
        body.put("bankRungChanges", 2);
        body.put("bankBypassRequests", 1);
        body.putArray("lookaheadStretches").addObject().put("needS", 900).put("aheadS", 300).put("rung", "480p")
            .put("lat", 1.5);

        service.report(1L, ID, text(body));

        var summary = JSON.readTree(saved().getSummary());
        assertThat(summary.get("lookaheadMinutes").asLong()).isEqualTo(14);
        assertThat(summary.get("bankRungChanges").asLong()).isEqualTo(2);
        assertThat(summary.get("bankBypassRequests").asLong()).isEqualTo(1);
        var entry = summary.get("lookaheadStretches").get(0);
        assertThat(entry.get("needS").asLong()).isEqualTo(900);
        assertThat(entry.get("aheadS").asLong()).isEqualTo(300);
        assertThat(entry.get("rung").asString()).isEqualTo("480p");
        assertThat(entry.propertyNames()).containsExactlyInAnyOrder("needS", "aheadS", "rung");
    }

    @Test
    void aReportWithoutTheLookaheadRecordIsStoredAsBefore() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);

        service.report(1L, ID, compactExample());

        var summary = JSON.readTree(saved().getSummary());
        assertThat(summary.has("lookaheadMinutes")).isFalse();
        assertThat(summary.has("lookaheadStretches")).isFalse();
        assertThat(summary.has("bankRungChanges")).isFalse();
        assertThat(summary.has("bankBypassRequests")).isFalse();
    }

    @Test
    void theGearCountersAndTheEighthMinuteFigureAreKeptInTheStoredSummary() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);
        ObjectNode body = example();
        body.put("safetyDrops", 3);
        body.put("forcedSafety", 1);
        ((ArrayNode) body.withArray("minutes").get(0)).add(0).add(0).add(1200);

        service.report(1L, ID, text(body));

        var summary = JSON.readTree(saved().getSummary());
        assertThat(summary.get("safetyDrops").asLong()).isEqualTo(3);
        assertThat(summary.get("forcedSafety").asLong()).isEqualTo(1);
        assertThat(summary.get("minutes").get(0).get(7).asLong()).isEqualTo(1200);
    }

    @Test
    void aReportWithoutTheGearCountersIsStoredAsBeforeAndIsStillValid() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);

        service.report(1L, ID, compactExample());

        var summary = JSON.readTree(saved().getSummary());
        assertThat(summary.has("safetyDrops")).isFalse();
        assertThat(summary.has("forcedSafety")).isFalse();
    }

    @Test
    void aReportWithoutTheRungCountersIsStoredAsBeforeAndIsStillValid() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);

        service.report(1L, ID, compactExample());

        var summary = JSON.readTree(saved().getSummary());
        assertThat(summary.has("rebanksStarted")).isFalse();
        assertThat(summary.has("rebanksDone")).isFalse();
        assertThat(summary.has("rebanksUndone")).isFalse();
        assertThat(summary.has("heldUpgradePasses")).isFalse();
        assertThat(summary.has("heldUpgradedMs")).isFalse();
        assertThat(summary.has("shortBufferMs")).isFalse();
        assertThat(summary.has("releaseAheadMinS")).isFalse();
        assertThat(summary.has("depthReducedByHls")).isFalse();
        assertThat(summary.has("marksForgotten")).isFalse();
    }

    @Test
    void theStoredSummaryIsTheServersOwnSerialisationNotTheClientsText() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);
        ObjectNode body = example();
        body.put("somethingNew", "a field of a later release");
        String clientsText = "  " + text(body).replace(",", " , ") + "  ";

        service.report(1L, ID, clientsText);

        String summary = saved().getSummary();
        assertThat(summary).isEqualTo(compactExample());
        assertThat(summary).doesNotContain("somethingNew");
    }

    @Test
    void anUnknownEditionIsNotFound() {
        assertThatThrownBy(() -> service.report(1L, ID, compactExample()))
            .isExactlyInstanceOf(NotFoundException.class)
            .hasMessage("No such edition");
    }

    @Test
    void aReportBelowTheCapDeletesNothing() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(2_000L);

        assertThatCode(() -> service.report(1L, ID, compactExample())).doesNotThrowAnyException();
    }

    @Test
    void aReportThatTakesTheTableOneOverTheCapDeletesTheOldestRow() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(2_001L);
        when(repository.oldestIds(1L, PageRequest.of(0, 1))).thenReturn(List.of(5L));

        service.report(1L, ID, compactExample());

        verify(repository).deleteAllByIdInBatch(List.of(5L));
    }

    @Test
    void aReportThatTakesTheTableSeveralOverTheCapDeletesExactlyTheExcess() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(2_003L);
        when(repository.oldestIds(1L, PageRequest.of(0, 3))).thenReturn(List.of(5L, 6L, 9L));

        service.report(1L, ID, compactExample());

        verify(repository).deleteAllByIdInBatch(List.of(5L, 6L, 9L));
    }

    // report: a known viewing

    @Test
    void aLaterReportOfAKnownViewingReplacesTheSummaryWithTheNewSeqAndTime() {
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(stored(1, ID, "{}")));
        ObjectNode body = example();
        body.put("seq", 9);
        when(repository.replaceIfNewer(ID, 1L, 9, text(body), NOW, HealthFigures.of(HealthSamples.report(body))))
            .thenReturn(1);

        assertThatCode(() -> service.report(1L, ID, text(body))).doesNotThrowAnyException();
    }

    @Test
    void aReportThatIsNotNewerChangesNothingAndIsNotAnError() {
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(stored(1, ID, "{}")));
        when(repository.replaceIfNewer(ID, 1L, 4, compactExample(), NOW,
            HealthFigures.of(HealthSamples.report(example())))).thenReturn(0);

        assertThatCode(() -> service.report(1L, ID, compactExample())).doesNotThrowAnyException();
    }

    @Test
    void aKnownViewingReportedForAnotherEditionIsRefused() {
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(stored(1, ID, "{}")));
        ObjectNode body = example();
        body.put("editionId", EDITION_ID + 1);

        assertThatThrownBy(() -> service.report(1L, ID, text(body)))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    @Test
    void aLaterReportPassesTheFiguresOfThatReportToTheUpdate() {
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(stored(1, ID, "{}")));
        ObjectNode body = example();
        body.put("seq", 9);
        body.put("watchedMs", 200_000);
        body.put("stallCount", 0);
        body.put("reconnectCount", 0);
        body.put("stepsDown", 0);
        body.put("netErrors", 0);
        body.put("timeouts", 0);
        body.remove("startupMs");

        service.report(1L, ID, text(body));

        HealthFigures expected = new HealthFigures(200_000, 0, 9_400, null, false, "train", "person");
        verify(repository).replaceIfNewer(ID, 1L, 9, JSON.writeValueAsString(HealthSamples.report(body)), NOW,
            expected);
    }

    // report: the id

    @ParameterizedTest
    @ValueSource(strings = {
        "3F2B8C1E-5D4A-4E7B-9A60-1C2D3E4F5A6B",
        "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6",
        "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b0",
        "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6g",
        "3f2b8c1e5d4a4e7b9a601c2d3e4f5a6b",
        " 3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b",
        "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b\n",
        "",
        "1"})
    void anIdThatIsNotALowerCaseUuidIsRefused(String id) {
        assertThatThrownBy(() -> service.report(1L, id, compactExample()))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    @Test
    void noIdAtAllIsRefused() {
        assertThatThrownBy(() -> service.report(1L, null, compactExample()))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    // report: the body

    @Test
    void aBodyOfExactlyTwentyThousandCharactersIsAccepted() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);
        String body = compactExample() + " ".repeat(20_000 - compactExample().length());
        assertThat(body).hasSize(20_000);

        service.report(1L, ID, body);

        assertThat(saved().getSummary()).isEqualTo(compactExample());
    }

    @Test
    void aBodyOfTwentyThousandAndOneCharactersIsRefused() {
        String body = compactExample() + " ".repeat(20_001 - compactExample().length());
        assertThat(body).hasSize(20_001);

        assertThatThrownBy(() -> service.report(1L, ID, body))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    @Test
    void noBodyIsRefused() {
        assertThatThrownBy(() -> service.report(1L, ID, null))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "not json", "{", "null", "[]", "5", "\"text\"", "{}", "{\"seq\":\"abc\"}",
        "{\"seq\":4,\"minutes\":5}", "{\"seq\":4,\"client\":[]}"})
    void aBodyThatIsNotAReportIsRefused(String body) {
        assertThatThrownBy(() -> service.report(1L, ID, body))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    @Test
    void aReportOutsideTheRulesIsRefused() {
        ObjectNode body = example();
        body.put("environment", "plane");

        assertThatThrownBy(() -> service.report(1L, ID, text(body)))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    /** A report with its touch hint, exactly {@code length} characters serialised, padded through the user agent. */
    private static ObjectNode reportOfSerialisedLength(int length) {
        ObjectNode node = example();
        client(node).put("userAgent", "");
        // The touch hint is part of the serialisation too, so the boundary is proven with it present.
        client(node).put("touch", true);
        while (text(node).length() + 300 < length) {
            minutes(node).add(fullMinute());
        }
        int padding = length - text(node).length();
        client(node).put("userAgent", "u".repeat(padding));
        assertThat(text(node)).hasSize(length);
        return node;
    }

    @Test
    void aReportWhoseSerialisationIsExactlySixteenThousandCharactersIsStored() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);
        ObjectNode body = reportOfSerialisedLength(16_000);

        service.report(1L, ID, text(body));

        assertThat(saved().getSummary()).hasSize(16_000).isEqualTo(text(body));
    }

    @Test
    void aReportWhoseSerialisationIsSixteenThousandAndOneCharactersIsRefused() {
        ObjectNode body = reportOfSerialisedLength(16_001);

        assertThatThrownBy(() -> service.report(1L, ID, text(body)))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid health report");
    }

    // recent

    @Test
    void recentReturnsTheRowsWithTheirFilmAndTimesAndTheReportWithoutMinutes() {
        PlaybackHealth row = stored(1, ID, compactExample());
        when(repository.findTop20ByUserIdOrderByUpdatedAtDescIdDesc(1L)).thenReturn(List.of(row));

        PlaybackList list = service.recent();

        assertThat(list.playbacks()).hasSize(1);
        PlaybackRow first = list.playbacks().get(0);
        assertThat(first.playbackId()).isEqualTo(ID);
        assertThat(first.filmId()).isEqualTo(FILM_ID);
        assertThat(first.filmTitle()).isEqualTo("Blade Runner");
        assertThat(first.editionId()).isEqualTo(EDITION_ID);
        assertThat(first.startedAt()).isEqualTo(NOW.minusSeconds(600));
        assertThat(first.updatedAt()).isEqualTo(NOW.minusSeconds(60));
        ObjectNode expected = example();
        expected.remove("minutes");
        assertThat(first.report()).isEqualTo(expected);
        assertThat(first.report().has("minutes")).isFalse();
    }

    @Test
    void recentLeavesOutARowWhoseSummaryCannotBeReadAndKeepsTheOrderOfTheRest() {
        when(repository.findTop20ByUserIdOrderByUpdatedAtDescIdDesc(1L)).thenReturn(List.of(
            stored(3, "00000000-0000-4000-8000-000000000003", compactExample()),
            stored(2, "00000000-0000-4000-8000-000000000002", "not json"),
            stored(4, "00000000-0000-4000-8000-000000000004", "[1,2]"),
            stored(5, "00000000-0000-4000-8000-000000000005", ""),
            stored(1, "00000000-0000-4000-8000-000000000001", compactExample())));

        PlaybackList list = service.recent();

        assertThat(list.playbacks()).extracting(PlaybackRow::playbackId).containsExactly(
            "00000000-0000-4000-8000-000000000003", "00000000-0000-4000-8000-000000000001");
    }

    @Test
    void recentWithNothingStoredIsAnEmptyList() {
        assertThat(service.recent().playbacks()).isEmpty();
    }

    // one

    @Test
    void oneReturnsTheRowWithTheWholeReportIncludingMinutes() {
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(stored(1, ID, compactExample())));

        PlaybackRow row = service.one(ID);

        assertThat(row.playbackId()).isEqualTo(ID);
        assertThat(row.filmTitle()).isEqualTo("Blade Runner");
        assertThat(row.report()).isEqualTo(example());
        JsonNode minutes = row.report().get("minutes");
        assertThat(minutes.size()).isEqualTo(4);
        assertThat(minutes.get(3).size()).isEqualTo(7);
        assertThat(minutes.get(3).get(6).asLong()).isEqualTo(4);
    }

    @ParameterizedTest
    @ValueSource(strings = {"1", "", "3F2B8C1E-5D4A-4E7B-9A60-1C2D3E4F5A6B", "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b0"})
    void oneForAnIdThatIsNotAUuidIsNotFound(String id) {
        assertThatThrownBy(() -> service.one(id))
            .isExactlyInstanceOf(NotFoundException.class)
            .hasMessage("No such playback");
    }

    @Test
    void oneForAnIdThatIsNotAUuidIsNotFoundEvenWhenTheStoreWouldAnswerForIt() {
        // A repository that answers every lookup with a readable row, so only the id check can refuse "1".
        PlaybackHealthRepository answersEverything = mock(PlaybackHealthRepository.class,
            invocation -> Optional.of(stored(1, "1", compactExample())));
        PlaybackHealthService lenientStore = new PlaybackHealthService(answersEverything, editions, JSON, CLOCK);

        assertThatThrownBy(() -> lenientStore.one("1"))
            .isExactlyInstanceOf(NotFoundException.class)
            .hasMessage("No such playback");
    }

    @Test
    void oneForNoIdAtAllIsNotFound() {
        assertThatThrownBy(() -> service.one(null))
            .isExactlyInstanceOf(NotFoundException.class)
            .hasMessage("No such playback");
    }

    @Test
    void oneForAMissingRowIsNotFound() {
        assertThatThrownBy(() -> service.one(OTHER_ID))
            .isExactlyInstanceOf(NotFoundException.class)
            .hasMessage("No such playback");
    }

    @ParameterizedTest
    @ValueSource(strings = {"not json", "[1]", ""})
    void oneForARowWhoseSummaryCannotBeReadIsNotFound(String summary) {
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(stored(1, ID, summary)));

        assertThatThrownBy(() -> service.one(ID))
            .isExactlyInstanceOf(NotFoundException.class)
            .hasMessage("No such playback");
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void oneSaysWhetherAJourneyIsLinkedToTheRecordAndCarriesNoViewingId(boolean linked) {
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(stored(5, ID, compactExample())));
        when(repository.linkedToJourney(5L)).thenReturn(linked);

        PlaybackRow row = service.one(ID);

        assertThat(row.linkedToJourney()).isEqualTo(linked);
        assertThat(row.viewingId()).isNull();
    }

    // viewingId in the lists

    @Test
    void recentNamesTheFirstPartOfTheViewingForEveryPartAndTheRowItselfWhenItStandsAlone() {
        Instant start = NOW.minusSeconds(7_200);
        String third = "00000000-0000-4000-8000-000000000003";
        PlaybackHealth a = part(1, ID, start, start.plusSeconds(600), 100_000, 0, example());
        PlaybackHealth b = part(2, OTHER_ID, start.plusSeconds(606), start.plusSeconds(1_200), 90_000, 0, example());
        PlaybackHealth other = part(3, third, start.plusSeconds(100_000), start.plusSeconds(100_600), 90_000, 0,
            example());
        chartRows(List.of(a, b, other));
        when(repository.findTop20ByUserIdOrderByUpdatedAtDescIdDesc(1L)).thenReturn(List.of(other, b, a));

        List<PlaybackRow> rows = service.recent().playbacks();

        assertThat(rows).extracting(PlaybackRow::playbackId, PlaybackRow::viewingId, PlaybackRow::linkedToJourney)
            .containsExactly(tuple(third, third, null), tuple(OTHER_ID, ID, null), tuple(ID, ID, null));
    }

    @Test
    void queryNamesTheViewingOfAPartEvenWhenThePageCutsItsEarlierPartOff() {
        Instant start = NOW.minusSeconds(7_200);
        PlaybackHealth a = part(1, ID, start, start.plusSeconds(600), 100_000, 0, example());
        PlaybackHealth b = part(2, OTHER_ID, start.plusSeconds(606), start.plusSeconds(1_200), 90_000, 0, example());
        chartRows(List.of(a, b));
        answers(PageRequest.of(0, 1, NEWEST_FIRST), List.of(b), 2);

        PlaybackPage page = service.query(null, null, null, null, 0, 1);

        assertThat(page.playbacks()).extracting(PlaybackRow::playbackId, PlaybackRow::viewingId)
            .containsExactly(tuple(OTHER_ID, ID));
    }

    @Test
    void aReloadDraggedBackInsideTheSpanIsOneViewingInTheList() {
        Instant start = NOW.minusSeconds(7_200);
        ObjectNode first = example();
        first.put("startPositionMs", 133).put("endPositionMs", 3_434_903);
        ObjectNode second = example();
        second.put("startPositionMs", 3_053_222).put("endPositionMs", 4_000_000);
        PlaybackHealth a = part(1, ID, start, start.plusSeconds(600), 100_000, 0, first);
        PlaybackHealth b = part(2, OTHER_ID, start.plusSeconds(602), start.plusSeconds(1_200), 90_000, 0, second);
        chartRows(List.of(a, b));
        when(repository.findTop20ByUserIdOrderByUpdatedAtDescIdDesc(1L)).thenReturn(List.of(b, a));

        assertThat(service.recent().playbacks()).extracting(PlaybackRow::viewingId).containsExactly(ID, ID);
    }

    // delete

    private static final Instant PLAYING_CUTOFF = NOW.minusSeconds(120);

    @Test
    void deleteRemovesTheRecordWhenTheConditionalDeleteTookIt() {
        when(repository.deleteQuietByPlaybackId(ID, 1L, PLAYING_CUTOFF)).thenReturn(1);

        service.delete(ID);

        verify(repository).deleteQuietByPlaybackId(ID, 1L, PLAYING_CUTOFF);
    }

    @Test
    void deleteIsStillPlayingWhenNothingWasDeletedButTheRecordIsThere() {
        when(repository.deleteQuietByPlaybackId(ID, 1L, PLAYING_CUTOFF)).thenReturn(0);
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(stored(1, ID, compactExample())));

        assertThatThrownBy(() -> service.delete(ID))
            .isExactlyInstanceOf(ConflictException.class)
            .hasMessage("Still playing");
    }

    @Test
    void deleteIsNotFoundWhenNothingWasDeletedAndThereIsNoRecord() {
        when(repository.deleteQuietByPlaybackId(OTHER_ID, 1L, PLAYING_CUTOFF)).thenReturn(0);
        when(repository.findByPlaybackId(OTHER_ID)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.delete(OTHER_ID))
            .isExactlyInstanceOf(NotFoundException.class)
            .hasMessage("No such playback");
    }

    @Test
    void deleteOfAnotherUsersRecordIsNotFoundNotStillPlaying() {
        PlaybackHealth viewers = stored(1, ID, compactExample());
        viewers.setUserId(2L);
        when(repository.deleteQuietByPlaybackId(ID, 1L, PLAYING_CUTOFF)).thenReturn(0);
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(viewers));

        assertThatThrownBy(() -> service.delete(ID))
            .isExactlyInstanceOf(NotFoundException.class)
            .hasMessage("No such playback");
    }

    @Test
    void aRowCreatedAfterTheJoinWasReadNamesItselfAsItsViewing() {
        when(repository.findTop20ByUserIdOrderByUpdatedAtDescIdDesc(1L)).thenReturn(List.of(stored(1, ID,
            compactExample())));
        chartRows(List.of());

        assertThat(service.recent().playbacks()).extracting(PlaybackRow::viewingId).containsExactly(ID);
    }

    @ParameterizedTest
    @ValueSource(strings = {"1", "", "3F2B8C1E-5D4A-4E7B-9A60-1C2D3E4F5A6B", "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b0"})
    void deleteOfAMalformedIdIsABadRequestEvenWhenTheStoreWouldDeleteIt(String id) {
        // A repository that deletes one row for any id, so only the id check can refuse it.
        PlaybackHealthRepository deletesEverything = mock(PlaybackHealthRepository.class, invocation -> 1);
        PlaybackHealthService lenientStore = new PlaybackHealthService(deletesEverything, editions, JSON, CLOCK);

        assertThatThrownBy(() -> lenientStore.delete(id))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");
    }

    @Test
    void deleteOfNoIdAtAllIsABadRequest() {
        assertThatThrownBy(() -> service.delete(null))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");
    }

    // query (the filters' predicates, order and paging are proven against a real database in PlaybackHealthApiTest)

    private static final Sort NEWEST_FIRST = Sort.by(Sort.Direction.DESC, "startedAt")
        .and(Sort.by(Sort.Direction.DESC, "id"));

    @SuppressWarnings("unchecked")
    private void answers(Pageable pageable, List<PlaybackHealth> rows, long total) {
        when(repository.findAll(any(Specification.class), eq(pageable)))
            .thenReturn(new PageImpl<>(rows, pageable, total));
    }

    @Test
    void queryReturnsTheRowsWithoutMinutesAndTheTotalOfAllThatMatch() {
        answers(PageRequest.of(1, 2, NEWEST_FIRST),
            List.of(stored(3, ID, compactExample()), stored(2, OTHER_ID, compactExample())), 7);

        PlaybackPage result = service.query(null, null, null, null, 1, 2);

        assertThat(result.total()).isEqualTo(7);
        assertThat(result.playbacks()).extracting(PlaybackRow::playbackId).containsExactly(ID, OTHER_ID);
        assertThat(result.playbacks().get(0).report().has("minutes")).isFalse();
    }

    @Test
    void queryDefaultsToTheFirstPageOfTwentyNewestStartedFirst() {
        answers(PageRequest.of(0, 20, NEWEST_FIRST), List.of(stored(1, ID, compactExample())), 1);

        PlaybackPage result = service.query(NOW, 180_000L, true, null, null, null);

        assertThat(result.playbacks()).hasSize(1);
        assertThat(result.total()).isEqualTo(1);
    }

    @Test
    void queryLeavesOutARowWhoseSummaryCannotBeReadButStillCountsIt() {
        answers(PageRequest.of(0, 20, NEWEST_FIRST),
            List.of(stored(2, OTHER_ID, "not json"), stored(1, ID, compactExample())), 2);

        PlaybackPage result = service.query(null, null, null, null, null, null);

        assertThat(result.playbacks()).extracting(PlaybackRow::playbackId).containsExactly(ID);
        assertThat(result.total()).isEqualTo(2);
    }

    @Test
    void queryAcceptsTheLargestPageSize() {
        answers(PageRequest.of(0, 100, NEWEST_FIRST), List.of(), 0);

        assertThat(service.query(null, null, null, null, 0, 100).playbacks()).isEmpty();
    }

    @Test
    void queryAcceptsAMinimumWatchedTimeOfZero() {
        answers(PageRequest.of(0, 20, NEWEST_FIRST), List.of(), 0);

        assertThat(service.query(null, 0L, null, null, null, null).total()).isZero();
    }

    @Test
    void queryRefusesAPageBelowZero() {
        assertThatThrownBy(() -> service.query(null, null, null, null, -1, null))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");
    }

    @ParameterizedTest
    @ValueSource(ints = {0, -1, 101})
    void queryRefusesASizeOutsideOneToAHundred(int size) {
        assertThatThrownBy(() -> service.query(null, null, null, null, null, size))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");
    }

    @Test
    void queryAcceptsASizeOfOne() {
        answers(PageRequest.of(0, 1, NEWEST_FIRST), List.of(), 0);

        assertThat(service.query(null, null, null, null, 0, 1).playbacks()).isEmpty();
    }

    @Test
    void queryRefusesAnOffsetBeyondWhatTheDatabaseTakes() {
        assertThatThrownBy(() -> service.query(null, null, null, null, Integer.MAX_VALUE, 2))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");
    }

    @Test
    void queryAcceptsAnOffsetOfExactlyIntegerMaxValue() {
        answers(PageRequest.of(Integer.MAX_VALUE, 1, NEWEST_FIRST), List.of(), 0);

        assertThat(service.query(null, null, null, null, Integer.MAX_VALUE, 1).total()).isZero();
    }

    @Test
    void queryRefusesAnOffsetOneAboveIntegerMaxValue() {
        // 2^30 pages of 2 is 2^31, one more than Integer.MAX_VALUE.
        assertThatThrownBy(() -> service.query(null, null, null, null, 1 << 30, 2))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");
    }

    @Test
    void queryRefusesANegativeMinimumWatchedTime() {
        assertThatThrownBy(() -> service.query(null, -1L, null, null, null, null))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");
    }

    // chart

    @SuppressWarnings("unchecked")
    private void chartRows(List<PlaybackHealth> rows) {
        Sort oldestFirst = Sort.by(Sort.Direction.ASC, "startedAt").and(Sort.by(Sort.Direction.ASC, "id"));
        when(repository.findAll(any(Specification.class), eq(oldestFirst))).thenReturn(rows);
    }

    private static PlaybackHealth longRow(long rowId, String playbackId, String summary) {
        PlaybackHealth row = stored(rowId, playbackId, summary);
        row.setWatchedMs(200_000);
        return row;
    }

    @Test
    void chartCarriesTheStoredFiguresTheRungTimesAndTheUserAgent() {
        ObjectNode report = example();
        report.put("watchedMs", 200_000);
        PlaybackHealth row = stored(1, ID, text(report));
        row.setFigures(HealthFigures.of(HealthSamples.report(report)));
        chartRows(List.of(row));

        ChartRow chart = service.chart(NOW).sessions().get(0);

        assertThat(chart.playbackId()).isEqualTo(ID);
        assertThat(chart.filmId()).isEqualTo(FILM_ID);
        assertThat(chart.filmTitle()).isEqualTo("Blade Runner");
        assertThat(chart.startedAt()).isEqualTo(NOW.minusSeconds(600));
        assertThat(chart.watchedMs()).isEqualTo(200_000);
        assertThat(chart.stallCount()).isEqualTo(2);
        assertThat(chart.stallMs()).isEqualTo(9_400);
        assertThat(chart.startupMs()).isEqualTo(2_380);
        assertThat(chart.environment()).isEqualTo("train");
        assertThat(chart.rungMs()).containsEntry("480p", 58_000L).containsEntry("360p", 113_000L);
        assertThat(chart.userAgent()).startsWith("Mozilla/5.0");
        assertThat(chart.touch()).isNull();
        assertThat(chart.endedAt()).isEqualTo(NOW.minusSeconds(60));
        assertThat(chart.parts()).containsExactly(new ChartPart(ID, NOW.minusSeconds(600), NOW.minusSeconds(60),
            200_000, "train"));
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void chartCarriesTheTouchHintAsTheReportStatesIt(boolean touch) {
        ObjectNode report = example();
        client(report).put("touch", touch);
        chartRows(List.of(longRow(1, ID, text(report))));

        assertThat(service.chart(null).sessions().get(0).touch()).isEqualTo(touch);
    }

    @Test
    void chartKeepsARowWhoseSummaryCannotBeReadWithoutRungsOrUserAgent() {
        chartRows(List.of(longRow(1, ID, "not json")));

        ChartRow chart = service.chart(null).sessions().get(0);

        assertThat(chart.playbackId()).isEqualTo(ID);
        assertThat(chart.rungMs()).isNull();
        assertThat(chart.userAgent()).isNull();
        assertThat(chart.touch()).isNull();
    }

    @Test
    void chartKeepsARowWhoseReportHasNoClient() {
        chartRows(List.of(longRow(1, ID, "{\"seq\":1}")));

        ChartRow chart = service.chart(null).sessions().get(0);
        assertThat(chart.userAgent()).isNull();
        assertThat(chart.touch()).isNull();
    }

    private static PlaybackHealth part(long rowId, String playbackId, Instant startedAt, Instant updatedAt,
                                       long watchedMs, long stalls, ObjectNode report) {
        PlaybackHealth row = stored(rowId, playbackId, text(report));
        row.setStartedAt(startedAt);
        row.setUpdatedAt(updatedAt);
        row.setFigures(new HealthFigures(watchedMs, stalls, stalls * 1_000, startedAt.equals(NOW) ? 500L : 900L,
            stalls > 0, "train", "person"));
        return row;
    }

    @Test
    void chartJoinsTheTwoPartsOfOneViewingAndSumsTheirFigures() {
        ObjectNode first = example();
        first.set("rungMs", JSON.createObjectNode().put("480p", 1_000L).put("360p", 2_000L));
        ObjectNode second = example();
        second.set("rungMs", JSON.createObjectNode().put("480p", 10_000L).put("720p", 5_000L));
        Instant start = NOW.minusSeconds(7_200);
        chartRows(List.of(
            part(1, ID, start, start.plusSeconds(600), 100_000, 1, first),
            part(2, OTHER_ID, start.plusSeconds(606), start.plusSeconds(1_200), 90_000, 2, second)));

        List<ChartRow> sessions = service.chart(null).sessions();

        assertThat(sessions).hasSize(1);
        ChartRow viewing = sessions.get(0);
        assertThat(viewing.playbackId()).isEqualTo(ID);
        assertThat(viewing.startedAt()).isEqualTo(start);
        assertThat(viewing.endedAt()).isEqualTo(start.plusSeconds(1_200));
        assertThat(viewing.watchedMs()).isEqualTo(190_000);
        assertThat(viewing.stallCount()).isEqualTo(3);
        assertThat(viewing.stallMs()).isEqualTo(3_000);
        assertThat(viewing.startupMs()).isEqualTo(900);
        assertThat(viewing.rungMs()).containsOnly(Map.entry("480p", 11_000L), Map.entry("360p", 2_000L),
            Map.entry("720p", 5_000L));
        assertThat(viewing.parts()).extracting(ChartPart::playbackId).containsExactly(ID, OTHER_ID);
        assertThat(viewing.parts()).extracting(ChartPart::watchedMs).containsExactly(100_000L, 90_000L);
    }

    @Test
    void chartDropsAViewingWhoseJoinedTotalIsUnderThreeMinutes() {
        Instant start = NOW.minusSeconds(7_200);
        chartRows(List.of(
            part(1, ID, start, start.plusSeconds(600), 90_000, 0, example()),
            part(2, OTHER_ID, start.plusSeconds(606), start.plusSeconds(1_200), 89_999, 0, example())));

        assertThat(service.chart(null).sessions()).isEmpty();
    }

    @Test
    void aPartWithAnUnreadableSummaryNeverJoinsAViewing() {
        Instant start = NOW.minusSeconds(7_200);
        PlaybackHealth broken = part(2, OTHER_ID, start.plusSeconds(606), start.plusSeconds(1_200), 90_000, 0,
            example());
        broken.setSummary("not json");
        chartRows(List.of(part(1, ID, start, start.plusSeconds(600), 200_000, 0, example()), broken));

        List<ChartRow> sessions = service.chart(null).sessions();
        ChartRow only = sessions.get(0);

        assertThat(sessions).hasSize(1);
        assertThat(only.parts()).hasSize(1);
        assertThat(only.rungMs()).containsEntry("480p", 58_000L);
    }

    @Test
    void anUnreadableRowWarnsOnceHoweverOftenTheWindowIsRead() {
        ch.qos.logback.classic.Logger logger =
            (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(PlaybackHealthService.class);
        ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender =
            new ch.qos.logback.core.read.ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            chartRows(List.of(longRow(1, ID, "not json")));

            service.chart(null);
            service.chart(null);
            service.playbackCounts();

            assertThat(appender.list).filteredOn(e -> e.getLevel() == ch.qos.logback.classic.Level.WARN)
                .hasSize(1);
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    void theSetOfRowsAlreadyWarnedAboutIsCappedAtTheTableSize() {
        ch.qos.logback.classic.Logger logger =
            (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(PlaybackHealthService.class);
        ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> appender =
            new ch.qos.logback.core.read.ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            List<PlaybackHealth> rows = new java.util.ArrayList<>();
            for (int i = 0; i < PlaybackHealthService.MAX_ROWS + 1; i++) {
                rows.add(longRow(i, new java.util.UUID(0, i).toString(), "not json"));
            }
            chartRows(rows);

            service.chart(null);

            assertThat(appender.list).filteredOn(e -> e.getLevel() == ch.qos.logback.classic.Level.WARN)
                .hasSize(PlaybackHealthService.MAX_ROWS);
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    void aFilmSessionIsThreeMinutes() {
        assertThat(PlaybackHealthService.FILM_SESSION_MIN_MS).isEqualTo(180_000L);
    }

    // source: person or robot

    private static ObjectNode headless() {
        ObjectNode report = example();
        client(report).put("userAgent", "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/150.0.0.0 Safari/537.36");
        return report;
    }

    @Test
    void theFirstReportOfAHeadlessClientIsStoredAsARobot() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);

        service.report(1L, ID, text(headless()));

        assertThat(saved().getSource()).isEqualTo("robot");
    }

    @Test
    void theFirstReportOfAnOrdinaryBrowserIsStoredAsAPerson() {
        knownEdition();
        when(repository.countByUserId(1L)).thenReturn(1L);

        service.report(1L, ID, compactExample());

        assertThat(saved().getSource()).isEqualTo("person");
    }

    @Test
    void aLaterReportPassesTheSourceOfThatReportToTheUpdate() {
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(stored(1, ID, "{}")));
        ObjectNode body = headless();
        body.put("seq", 9);

        service.report(1L, ID, text(body));

        verify(repository).replaceIfNewer(ID, 1L, 9, JSON.writeValueAsString(HealthSamples.report(body)), NOW,
            HealthFigures.of(HealthSamples.report(body)));
        assertThat(HealthFigures.of(HealthSamples.report(body)).source()).isEqualTo("robot");
    }

    @Test
    void recentOneAndQueryCarryTheStoredSourceOfARow() {
        PlaybackHealth row = stored(1, ID, compactExample());
        row.setSource("robot");
        when(repository.findTop20ByUserIdOrderByUpdatedAtDescIdDesc(1L)).thenReturn(List.of(row));
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(row));
        answers(PageRequest.of(0, 20, NEWEST_FIRST), List.of(row), 1);
        chartRows(List.of(row));

        assertThat(service.recent().playbacks().get(0).source()).isEqualTo("robot");
        assertThat(service.one(ID).source()).isEqualTo("robot");
        assertThat(service.query(null, null, null, "robot", null, null).playbacks().get(0).source())
            .isEqualTo("robot");
    }

    @ParameterizedTest
    @ValueSource(strings = {"person", "robot"})
    void queryAcceptsEachSource(String source) {
        answers(PageRequest.of(0, 20, NEWEST_FIRST), List.of(), 0);

        assertThat(service.query(null, null, null, source, null, null).total()).isZero();
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "Robot", "both", "all"})
    void queryRefusesAnyOtherSource(String source) {
        assertThatThrownBy(() -> service.query(null, null, null, source, null, null))
            .isExactlyInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");
    }

    @Test
    void chartRowTakesTheSourceOfItsFirstPart() {
        PlaybackHealth first = longRow(1, ID, text(headless()));
        first.setSource("robot");
        chartRows(List.of(first));

        assertThat(service.chart(null).sessions().get(0).source()).isEqualTo("robot");
    }

    @Test
    void theCountsLeaveOutRobotsAndKeepPeople() {
        PlaybackHealth robot = longRow(1, ID, text(headless()));
        robot.setSource("robot");
        PlaybackHealth person = longRow(2, OTHER_ID, compactExample());
        person.setFilmId(FILM_ID + 1);
        chartRows(List.of(robot, person));

        assertThat(service.playbackCounts().films()).isEqualTo(1);
    }

    // whose record

    @Test
    void aViewersFirstReportIsStampedWithTheViewerAndTrimsOnlyTheViewersRecords() {
        knownEdition();
        when(repository.countByUserId(2L)).thenReturn(2_001L);
        when(repository.oldestIds(2L, PageRequest.of(0, 1))).thenReturn(List.of(5L));

        service.report(2L, ID, compactExample());

        assertThat(saved().getUserId()).isEqualTo(2L);
        verify(repository).deleteAllByIdInBatch(List.of(5L));
    }

    @Test
    void aReportForAnotherUsersRecordIsNotFoundAndChangesNothing() {
        PlaybackHealth owners = stored(1, ID, compactExample());
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(owners));

        assertThatThrownBy(() -> service.report(2L, ID, compactExample()))
            .isInstanceOf(NotFoundException.class).hasMessage("No such playback");

        verify(repository).findByPlaybackId(ID);
        verifyNoMoreInteractions(repository);
    }

    @Test
    void theOwnerCannotReplaceAViewersRecordEither() {
        PlaybackHealth viewers = stored(1, ID, compactExample());
        viewers.setUserId(2L);
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(viewers));

        assertThatThrownBy(() -> service.report(1L, ID, compactExample()))
            .isInstanceOf(NotFoundException.class).hasMessage("No such playback");

        verify(repository).findByPlaybackId(ID);
        verifyNoMoreInteractions(repository);
    }

    @Test
    void oneViewersRecordIsNotFoundForAdmin() {
        PlaybackHealth viewers = stored(1, ID, compactExample());
        viewers.setUserId(2L);
        when(repository.findByPlaybackId(ID)).thenReturn(Optional.of(viewers));

        assertThatThrownBy(() -> service.one(ID)).isInstanceOf(NotFoundException.class)
            .hasMessage("No such playback");
    }

    @Test
    void playingNowListsBothPeopleOnTheSameEditionAndOneRowForEachOfThem() {
        PlaybackHealth owners = stored(3, ID, compactExample());
        PlaybackHealth viewers = stored(2, OTHER_ID, compactExample());
        viewers.setUserId(2L);
        PlaybackHealth reload = stored(1, "7a1b2c3d-0000-4000-8000-0123456789ab", compactExample());
        reload.setUserId(2L);
        when(repository.updatedSince(NOW.minus(Duration.ofMinutes(2)), PageRequest.ofSize(200)))
            .thenReturn(List.of(owners, viewers, reload));

        assertThat(service.playingNow()).extracting(PlayingNow::playbackId).containsExactly(ID, OTHER_ID);
    }
}
