package gregochr.cinefilm.subtitle;

import static gregochr.cinefilm.TestData.CLOCK;
import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaKind;
import gregochr.cinefilm.film.Presence;
import gregochr.cinefilm.library.LibraryLock;
import gregochr.cinefilm.subtitle.DriftCheckService.Outcome;
import gregochr.cinefilm.subtitle.drift.DriftDirection;
import gregochr.cinefilm.subtitle.drift.SpeechMap;
import gregochr.cinefilm.subtitle.drift.SpeechMaps;
import gregochr.cinefilm.web.JsonEtag;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.LoggerFactory;
import org.springframework.transaction.PlatformTransactionManager;

/** The drift check's rules for one download, with the repositories faked and a real measure underneath. */
@ExtendWith(MockitoExtension.class)
class DriftCheckServiceTest {

    private static final double SLOW = DriftDirection.SLOW_TO_FAST.k();
    private static final double K = 23.976 / 25;
    private static final long EDITION_ID = 40L;
    private static final long FILE_ID = 10L;
    private static final long MAP_ID = 3L;
    private static final long MAP_SIZE = 4_000_000L;

    @Mock
    private SubtitleSidecarRepository sidecars;
    @Mock
    private EditionRepository editions;
    @Mock
    private FilmRates rates;
    @Mock
    private SpeechMaps speechMaps;
    @Mock
    private DriftCheckRepository results;
    @Mock
    private PlatformTransactionManager transactions;

    private final LibraryLock lock = new LibraryLock();
    private final Logger serviceLog = (Logger) LoggerFactory.getLogger(DriftCheckService.class);
    private final ListAppender<ILoggingEvent> logged = new ListAppender<>();
    private DriftCheckService service;
    private Edition edition;
    private MediaFile file;
    private SubtitleSidecar row;
    private SpeechMap map;

    @BeforeEach
    void setUp() {
        logged.start();
        serviceLog.addAppender(logged);
        service = new DriftCheckService(sidecars, editions, rates, speechMaps, results, lock, CLOCK, transactions);
        edition = TestData.edition(TestData.film(1L, "Taken", 2008, NOW), EDITION_ID, "Original", 100 * MIN, null);
        file = TestData.file(edition, "Taken.m4v");
        file.setId(FILE_ID);
        row = new SubtitleSidecar();
        row.setId(5L);
        row.setPath("opensubtitles:" + EDITION_ID + ":777");
        row.setOrigin(SubtitleSidecar.Origin.OPENSUBTITLES);
        row.setKind(SubtitleKind.FORCED);
        row.setMediaFileId(FILE_ID);
        row.setWholeEdition(true);
        row.setCuesText(cuesText());
        row.setCueCount(10);
        map = new SpeechMap();
        map.setId(MAP_ID);
        map.setSourceSize(MAP_SIZE);
        map.setStretches(stretchesAt(1.0));
    }

    @AfterEach
    void detachLog() {
        serviceLog.detachAppender(logged);
    }

    private static List<SubtitleCue> cues() {
        List<SubtitleCue> cues = new ArrayList<>();
        for (int i = 0; i < 10; i++) {
            long start = 600_000 + i * 60_000L;
            cues.add(new SubtitleCue(start, start + 2_000, "Line " + i));
        }
        return cues;
    }

    private static String cuesText() {
        return SrtParser.format(cues());
    }

    /** Foreign speech under each cue once the cues are scaled by {@code scale}: the file fits the map at that scale. */
    private static String stretchesAt(double scale) {
        return stretchesAt(scale, 0);
    }

    private static String stretchesAt(double scale, long shiftMs) {
        StringBuilder json = new StringBuilder("[");
        for (SubtitleCue cue : cues()) {
            long start = Math.round(cue.startMs() * scale) + shiftMs;
            json.append(json.length() > 1 ? "," : "").append("{\"start_ms\":").append(start).append(",\"end_ms\":")
                .append(start + 2_000).append(",\"vad_p\":0.9,\"p_en\":0.0,\"no_speech_p\":0.0}");
        }
        return json.append("]").toString();
    }

    private void rowIs() {
        when(sidecars.findById(5L)).thenReturn(Optional.of(row));
    }

    /** The row, its edition and the film's rate are there; the map is not asked for. */
    private void upToTheRate() {
        rowIs();
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of(edition));
        when(rates.forEdition(EDITION_ID)).thenReturn(25.0);
    }

    /** The row, its edition and its one present file are there; neither the rate nor the map is asked for. */
    private void upToTheEdition() {
        rowIs();
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of(edition));
    }

    private void everythingIsThere() {
        upToTheRate();
        when(speechMaps.currentMap(FILE_ID)).thenReturn(Optional.of(map));
    }

    private DriftCheck resultMatchingTheRow(boolean flagged) {
        DriftCheck result = new DriftCheck();
        result.setId(9L);
        result.setSidecarId(5L);
        result.setCuesHash(JsonEtag.etag(cuesText().getBytes(StandardCharsets.UTF_8)));
        result.setPlayedK(1.0);
        result.setOffsetMs(0);
        result.setSpeechMapId(MAP_ID);
        result.setSpeechMapSize(MAP_SIZE);
        result.setFOne(0.5);
        result.setFKhat(0.6);
        result.setKhat(DriftDirection.SLOW_TO_FAST);
        result.setFlagged(flagged);
        result.setMeasuredAt(NOW.minusSeconds(3600));
        return result;
    }

    private DriftCheck savedResult() {
        ArgumentCaptor<DriftCheck> captor = ArgumentCaptor.forClass(DriftCheck.class);
        verify(results).save(captor.capture());
        return captor.getValue();
    }

    @Test
    void theCandidatesAreTheRepositorysDriftCandidatesWithAtLeastEightCues() {
        when(sidecars.findDriftCandidateIds(8)).thenReturn(List.of(5L, 6L));

        assertThat(service.candidateIds()).containsExactly(5L, 6L);
    }

    @Test
    void aBusyLockLeavesTheRowForTheNextRun() {
        lock.tryAcquire(LibraryLock.SCAN);

        assertThat(service.check(5L)).isEqualTo(Outcome.BUSY);

        assertThat(lock.holder()).isEqualTo(LibraryLock.SCAN);
        verifyNoInteractions(sidecars, editions, rates, speechMaps, results);
    }

    @Test
    void theLockIsHeldWhileTheRowIsReadAndGivenBackAfterwards() {
        List<String> heldWhenRead = new ArrayList<>();
        when(sidecars.findById(5L)).thenAnswer(call -> {
            heldWhenRead.add(lock.holder());
            return Optional.empty();
        });

        service.check(5L);

        assertThat(heldWhenRead).containsExactly(LibraryLock.SUBTITLE);
        assertThat(lock.holder()).isNull();
    }

    @Test
    void aFlaggedFileStoresTheResultAndTheFlagWithThePlayedKItWasMeasuredAt() {
        everythingIsThere();
        map.setStretches(stretchesAt(K));
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        Outcome outcome = service.check(5L);

        assertThat(outcome).isEqualTo(Outcome.FLAGGED);
        DriftCheck result = savedResult();
        assertThat(result.getSidecarId()).isEqualTo(5L);
        assertThat(result.getCuesHash()).isEqualTo(JsonEtag.etag(cuesText().getBytes(StandardCharsets.UTF_8)));
        assertThat(result.getPlayedK()).isEqualTo(1.0);
        assertThat(result.getOffsetMs()).isZero();
        assertThat(result.getSpeechMapId()).isEqualTo(MAP_ID);
        assertThat(result.getSpeechMapSize()).isEqualTo(MAP_SIZE);
        assertThat(result.getFOne()).isZero();
        assertThat(result.getFKhat()).isEqualTo(1.0);
        assertThat(result.getKhat()).isEqualTo(DriftDirection.SLOW_TO_FAST);
        assertThat(result.isFlagged()).isTrue();
        assertThat(result.getMeasuredAt()).isEqualTo(NOW);
        assertThat(row.getDriftK()).isEqualTo(SLOW);
        assertThat(row.getDriftPlayedK()).isEqualTo(1.0);
        verify(sidecars).save(row);
        assertThat(logged.list).extracting(ILoggingEvent::getFormattedMessage).singleElement().asString()
            .startsWith("Drift check: download 5 fits the speech better with its cues scaled by " + SLOW);
    }

    @Test
    void aFileThatFitsTheMapTheOtherWayIsFlaggedTheOtherWay() {
        everythingIsThere();
        map.setStretches(stretchesAt(25 / 23.976));
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.FLAGGED);

        assertThat(row.getDriftK()).isEqualTo(DriftDirection.FAST_TO_SLOW.k());
    }

    @Test
    void aFileThatIsNotFlaggedStoresOnlyTheResult() {
        everythingIsThere();
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        Outcome outcome = service.check(5L);

        assertThat(outcome).isEqualTo(Outcome.MEASURED);
        assertThat(savedResult().isFlagged()).isFalse();
        assertThat(row.getDriftK()).isNull();
        verify(sidecars, never()).save(row);
        assertThat(logged.list).isEmpty();
    }

    @Test
    void aFlagThatTheNewResultDoesNotRepeatIsCleared() {
        everythingIsThere();
        row.setDriftK(SLOW);
        row.setDriftPlayedK(1.0);
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        Outcome outcome = service.check(5L);

        assertThat(outcome).isEqualTo(Outcome.CLEARED);
        assertThat(row.getDriftK()).isNull();
        assertThat(row.getDriftPlayedK()).isNull();
        verify(sidecars).save(row);
    }

    @Test
    void aFlagMeasuredAtAnotherPlayedKIsReplacedByTheNewOne() {
        everythingIsThere();
        map.setStretches(stretchesAt(K));
        row.setDriftK(SLOW);
        row.setDriftPlayedK(23.976 / 25);
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.FLAGGED);

        assertThat(row.getDriftPlayedK()).isEqualTo(1.0);
    }

    @Test
    void aCurrentResultIsReusedWithoutReadingTheMapsStretches() {
        everythingIsThere();
        // Stretches that cannot be read: a reused result must not need them.
        map.setStretches("not json");
        row.setDriftK(SLOW);
        row.setDriftPlayedK(1.0);
        DriftCheck stored = resultMatchingTheRow(true);
        when(results.findBySidecarId(5L)).thenReturn(Optional.of(stored));

        Outcome outcome = service.check(5L);

        assertThat(outcome).isEqualTo(Outcome.REUSED);
        verify(results, never()).save(stored);
        verify(sidecars, never()).save(row);
    }

    @Test
    void aCurrentResultThatTheRowsFlagDoesNotMatchSetsTheFlagWithoutMeasuringAgain() {
        everythingIsThere();
        map.setStretches("not json");
        DriftCheck stored = resultMatchingTheRow(true);
        when(results.findBySidecarId(5L)).thenReturn(Optional.of(stored));

        Outcome outcome = service.check(5L);

        assertThat(outcome).isEqualTo(Outcome.FLAGGED);
        assertThat(row.getDriftK()).isEqualTo(SLOW);
        verify(results, never()).save(stored);
    }

    /** One part of the key that, changed, makes a stored result stale. */
    enum KeyPart { CUES, PLAYED_K, OFFSET, MAP_ID, MAP_SIZE }

    @ParameterizedTest
    @EnumSource(KeyPart.class)
    void aResultIsMadeAgainWhenAnyPartOfItsKeyChanges(KeyPart changed) {
        everythingIsThere();
        DriftCheck stored = resultMatchingTheRow(false);
        switch (changed) {
            case CUES -> stored.setCuesHash("W/\"0000000000000000\"");
            case PLAYED_K -> stored.setPlayedK(K);
            case OFFSET -> stored.setOffsetMs(100);
            case MAP_ID -> stored.setSpeechMapId(MAP_ID + 1);
            case MAP_SIZE -> stored.setSpeechMapSize(MAP_SIZE + 1);
            default -> throw new IllegalStateException();
        }
        when(results.findBySidecarId(5L)).thenReturn(Optional.of(stored));

        Outcome outcome = service.check(5L);

        assertThat(outcome).isEqualTo(Outcome.MEASURED);
        DriftCheck result = savedResult();
        assertThat(result).isSameAs(stored);
        assertThat(result.getCuesHash()).isEqualTo(JsonEtag.etag(cuesText().getBytes(StandardCharsets.UTF_8)));
        assertThat(result.getPlayedK()).isEqualTo(1.0);
        assertThat(result.getOffsetMs()).isZero();
        assertThat(result.getSpeechMapId()).isEqualTo(MAP_ID);
        assertThat(result.getSpeechMapSize()).isEqualTo(MAP_SIZE);
        // The row's default map has speech where the cues are as they play: f(1) is 1, and the stored 0.5 was replaced.
        assertThat(result.getFOne()).isEqualTo(1.0);
        assertThat(result.getMeasuredAt()).isEqualTo(NOW);
    }

    @Test
    void theOffsetTheFileNowPlaysWithIsTheOneMeasuredAt() {
        everythingIsThere();
        row.setOffsetMs(5_000);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.AUTO);
        // The foreign speech sits 5 s after each cue at k-hat: beyond the measure's 2 s search, only the offset the
        // file plays with puts the cues on it.
        map.setStretches(stretchesAt(K, 5_000));
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        Outcome outcome = service.check(5L);

        assertThat(outcome).isEqualTo(Outcome.FLAGGED);
        assertThat(savedResult().getOffsetMs()).isEqualTo(5_000);
    }

    /** A row retimed for its frame rate (stated 23.976 on a 25 fps film: played k K) that carries a stored flag. */
    private DriftCheck retimedRowWithAFlag() {
        row.setTimedFps(23.976);
        row.setRetime(RetimeChoice.AUTO);
        row.setOriginalCuesText(cuesText());
        row.setCuesText(CueScaler.scale(cuesText(), K));
        row.setRetimedBy(K);
        row.setDriftK(K);
        row.setDriftPlayedK(K);
        DriftCheck stored = resultMatchingTheRow(true);
        stored.setPlayedK(K);
        return stored;
    }

    @Test
    void aRowRetimedByItsStatedKIsNotMeasuredAndItsFlagItsPlayedKAndItsResultGo() {
        everythingIsThere();
        DriftCheck stored = retimedRowWithAFlag();
        when(results.findBySidecarId(5L)).thenReturn(Optional.of(stored));

        assertThat(service.check(5L)).isEqualTo(Outcome.CLEARED);

        assertThat(row.getDriftK()).isNull();
        assertThat(row.getDriftPlayedK()).isNull();
        verify(sidecars).save(row);
        verify(results).delete(stored);
        verify(results, never()).save(stored);
        assertThat(row.getRetimedBy()).isEqualTo(K);
        assertThat(row.getDrift()).isNull();
    }

    @Test
    void anUndoneRowRetimedByItsStatedKLosesItsFlagAndKeepsTheUndo() {
        everythingIsThere();
        DriftCheck stored = retimedRowWithAFlag();
        row.setDrift(DriftChoice.OFF);
        when(results.findBySidecarId(5L)).thenReturn(Optional.of(stored));

        assertThat(service.check(5L)).isEqualTo(Outcome.CLEARED);

        assertThat(row.getDriftK()).isNull();
        assertThat(row.getDriftPlayedK()).isNull();
        assertThat(row.getDrift()).isEqualTo(DriftChoice.OFF);
        verify(sidecars).save(row);
        verify(results).delete(stored);
    }

    @Test
    void aRowRetimedByItsStatedKThatIsNotFlaggedIsSkippedAndItsStrayResultGoes() {
        everythingIsThere();
        row.setTimedFps(23.976);
        row.setRetime(RetimeChoice.AUTO);
        row.setRetimedBy(K);
        DriftCheck stray = resultMatchingTheRow(false);
        when(results.findBySidecarId(5L)).thenReturn(Optional.of(stray));

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verify(results).delete(stray);
        verify(sidecars, never()).save(row);
    }

    @Test
    void aRowRetimedByItsStatedKWithNothingStoredIsSkippedUntouched() {
        everythingIsThere();
        row.setTimedFps(23.976);
        row.setRetime(RetimeChoice.AUTO);
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verify(results).findBySidecarId(5L);
        verifyNoMoreInteractions(results);
        verify(sidecars, never()).save(row);
    }

    @Test
    void aRetimedRowWithNoMapKeepsItsFlag() {
        upToTheEdition();
        retimedRowWithAFlag();
        when(speechMaps.currentMap(FILE_ID)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        assertThat(row.getDriftK()).isEqualTo(K);
        assertThat(row.getDriftPlayedK()).isEqualTo(K);
        verifyNoInteractions(results);
        verify(sidecars, never()).save(row);
    }

    @Test
    void aRetimedRowWhoseRetimeIsNotDecidedYetKeepsItsFlag() {
        everythingIsThere();
        retimedRowWithAFlag();
        row.setRetime(null);

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        assertThat(row.getDriftK()).isEqualTo(K);
        assertThat(row.getDriftPlayedK()).isEqualTo(K);
        verifyNoInteractions(results);
        verify(sidecars, never()).save(row);
    }

    @Test
    void aRowOnAnEditionThatIsNotMeasuredKeepsItsFlag() {
        rowIs();
        retimedRowWithAFlag();
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of());

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        assertThat(row.getDriftK()).isEqualTo(K);
        verifyNoInteractions(results);
        verify(sidecars, never()).save(row);
    }

    @Test
    void aFlaggedRowAtItsOriginalSpeedIsFlaggedAsBefore() {
        everythingIsThere();
        map.setStretches(stretchesAt(K));
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.FLAGGED);

        assertThat(row.getDriftK()).isEqualTo(SLOW);
        assertThat(row.getDriftPlayedK()).isEqualTo(1.0);
        verify(sidecars).save(row);
        savedResult();
        verify(results).findBySidecarId(5L);
        verifyNoMoreInteractions(results);
    }

    @Test
    void anOffRowIsMeasuredAtPlayedKOneEvenWithAStatedRate() {
        everythingIsThere();
        row.setTimedFps(23.976);
        row.setRetime(RetimeChoice.OFF);
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.MEASURED);

        assertThat(savedResult().getPlayedK()).isEqualTo(1.0);
    }

    @Test
    void aRowAtItsOriginalSpeedThatKeepsTheOriginalCuesIsMeasuredFromThem() {
        everythingIsThere();
        row.setRetime(RetimeChoice.OFF);
        row.setOriginalCuesText(cuesText());
        row.setCuesText(SrtParser.format(cues().subList(0, 9)));
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.MEASURED);

        assertThat(savedResult().getCuesHash()).isEqualTo(JsonEtag.etag(cuesText().getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    void anUndecidedRowWithAStatedKOtherThanOneIsNotMeasured() {
        everythingIsThere();
        row.setTimedFps(23.976);

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verifyNoInteractions(results);
    }

    @Test
    void anUndecidedRowWithNoStatedRateIsMeasuredAtPlayedKOne() {
        everythingIsThere();
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.MEASURED);

        assertThat(savedResult().getPlayedK()).isEqualTo(1.0);
    }

    @Test
    void anUnknownFilmRateMeansPlayedKOneEvenForARetimedRow() {
        rowIs();
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of(edition));
        when(rates.forEdition(EDITION_ID)).thenReturn(null);
        when(speechMaps.currentMap(FILE_ID)).thenReturn(Optional.of(map));
        row.setTimedFps(23.976);
        row.setRetime(RetimeChoice.AUTO);
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.MEASURED);

        assertThat(savedResult().getPlayedK()).isEqualTo(1.0);
    }

    @Test
    void aRowAlreadyCorrectedForItsFlagIsNotMeasuredAndKeepsItsFlag() {
        everythingIsThere();
        row.setRetime(RetimeChoice.AUTO);
        row.setDriftK(SLOW);
        row.setDriftPlayedK(1.0);
        row.setOriginalCuesText(cuesText());
        row.setRetimedBy(SLOW);

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        assertThat(row.getDriftK()).isEqualTo(SLOW);
        assertThat(row.getDriftPlayedK()).isEqualTo(1.0);
        verifyNoInteractions(results);
        verify(sidecars, never()).save(row);
    }

    @Test
    void anUndoneFlagIsNeverMeasuredAgainAndKeepsItsFlagAtItsOriginalSpeed() {
        everythingIsThere();
        row.setDrift(DriftChoice.OFF);
        row.setDriftK(SLOW);
        row.setDriftPlayedK(1.0);

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        assertThat(row.getDriftK()).isEqualTo(SLOW);
        assertThat(row.getDriftPlayedK()).isEqualTo(1.0);
        verifyNoInteractions(results);
        verify(sidecars, never()).save(row);
    }

    @Test
    void theOwnersOwnFileIsNotMeasured() {
        rowIs();
        row.setOrigin(SubtitleSidecar.Origin.FILE);

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verifyNoInteractions(editions, rates, speechMaps, results);
    }

    @Test
    void aFullDownloadIsNotMeasured() {
        rowIs();
        row.setKind(SubtitleKind.FULL);

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verifyNoInteractions(editions, rates, speechMaps, results);
    }

    @Test
    void aRowThatIsGoneIsNotMeasured() {
        when(sidecars.findById(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verifyNoInteractions(editions, rates, speechMaps, results);
    }

    @Test
    void sevenCuesAreNotMeasuredAndEightAre() {
        everythingIsThere();
        row.setCueCount(7);
        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);
        verifyNoInteractions(speechMaps, results);

        row.setCueCount(8);
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());
        assertThat(service.check(5L)).isEqualTo(Outcome.MEASURED);
    }

    @Test
    void aRowWhoseTextHasFewerCuesThanItsCountSaysIsNotMeasured() {
        everythingIsThere();
        row.setCuesText(SrtParser.format(cues().subList(0, 3)));
        DriftCheck fresh = new DriftCheck();
        when(results.findBySidecarId(5L)).thenReturn(Optional.of(fresh));

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verify(results, never()).save(fresh);
    }

    @Test
    void anEditionThatIsGoneIsNotMeasured() {
        rowIs();
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of());

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verifyNoInteractions(rates, speechMaps, results);
    }

    @Test
    void aSplitEditionIsNotMeasured() {
        rowIs();
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of(edition));
        MediaFile second = TestData.file(edition, "Taken-2.m4v");
        second.setId(11L);
        second.setPartNumber(2);

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verifyNoInteractions(rates, speechMaps, results);
    }

    @Test
    void anEditionWhoseOnlyOriginalFileIsMissingIsNotMeasured() {
        rowIs();
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of(edition));
        file.setPresence(Presence.MISSING);

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verifyNoInteractions(rates, speechMaps, results);
    }

    @Test
    void aRenditionIsNotCountedAsAPart() {
        everythingIsThere();
        MediaFile rendition = TestData.file(edition, "Taken-720.mp4");
        rendition.setId(12L);
        rendition.setKind(MediaKind.PREMADE_720);
        when(results.findBySidecarId(5L)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.MEASURED);
    }

    @Test
    void aFilmWithNoCurrentMapIsNotMeasured() {
        upToTheEdition();
        when(speechMaps.currentMap(FILE_ID)).thenReturn(Optional.empty());

        assertThat(service.check(5L)).isEqualTo(Outcome.SKIPPED);

        verifyNoInteractions(results);
    }
}
