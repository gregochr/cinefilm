package gregochr.cinefilm.subtitle;

import static gregochr.cinefilm.TestData.CLOCK;
import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.library.LibraryLock;
import gregochr.cinefilm.subtitle.SubtitleRetimeService.Outcome;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.transaction.PlatformTransactionManager;

/** The retime service's rules, with the repositories faked. */
@ExtendWith(MockitoExtension.class)
class SubtitleRetimeServiceUnitTest {

    private static final double K = 23.976 / 25;
    private static final long EDITION_ID = 40L;
    private static final String ORIGINAL = SrtParser.format(List.of(new SubtitleCue(100_000, 102_000, "Hello"),
        new SubtitleCue(6_000_000, 6_002_000, "Later")));
    /** The original's two cues times {@link #K}, rounded to the millisecond. */
    private static final String SCALED = SrtParser.format(List.of(new SubtitleCue(95_904, 97_822, "Hello"),
        new SubtitleCue(5_754_240, 5_756_158, "Later")));

    @Mock
    private SubtitleSidecarRepository sidecars;
    @Mock
    private EditionRepository editions;
    @Mock
    private FilmRates rates;
    @Mock
    private ForcedDownloadCheckRepository downloadChecks;
    @Mock
    private ForcedSubtitleAlignmentRepository alignments;
    @Mock
    private SidecarTimingService timing;
    @Mock
    private PlatformTransactionManager transactions;

    private final LibraryLock lock = new LibraryLock();
    private SubtitleRetimeService service;
    private Edition edition;
    private SubtitleSidecar row;

    @BeforeEach
    void setUp() {
        service = new SubtitleRetimeService(sidecars, editions, rates, downloadChecks, alignments, timing, lock, CLOCK,
            transactions);
        edition = TestData.edition(TestData.film(1L, "Taken", 2008, NOW), EDITION_ID, "Original", 100 * MIN, null);
        var part = TestData.file(edition, "Taken.m4v");
        part.setId(10L);
        part.getSubtitleStreams().clear();
        row = new SubtitleSidecar();
        row.setId(5L);
        row.setPath("opensubtitles:" + EDITION_ID + ":777");
        row.setOrigin(SubtitleSidecar.Origin.OPENSUBTITLES);
        row.setMediaFileId(10L);
        row.setWholeEdition(true);
        row.setCuesText(ORIGINAL);
        row.setCueCount(2);
        row.setLastEndMs(6_002_000);
        row.setTimedFps(23.976);
        row.setUpdatedAt(NOW.minusSeconds(60));
    }

    private void rowIs() {
        when(sidecars.findById(5L)).thenReturn(Optional.of(row));
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of(edition));
    }

    private void filmRateIs(Double fps) {
        when(rates.forEdition(EDITION_ID)).thenReturn(fps);
    }

    /** Ten cues, irregularly spaced so that no offset but the right one lines two files up. */
    private static List<SubtitleCue> tenCues(double scale) {
        List<SubtitleCue> cues = new ArrayList<>();
        for (int i = 0; i < 10; i++) {
            long start = Math.round((60_000 + i * 37_000L + i * i * 911L % 5_000) * scale);
            cues.add(new SubtitleCue(start, start + 2_000, "Line " + i));
        }
        return cues;
    }

    /** The timing check will never fit the download: the rates decide. */
    private void neverFit() {
        when(timing.offFitsState(1L, 5L)).thenReturn(OffFitsState.NEVER);
    }

    /** The timing check has fitted the row, reading the film's track: its cue starts are the ten cues scaled. */
    private void checkReadTrack(double readScale) {
        row.setCuesText(SrtParser.format(tenCues(1.0)));
        when(timing.offFitsState(1L, 5L)).thenReturn(OffFitsState.ready(
            tenCues(readScale).stream().map(SubtitleCue::startMs).toList(), null));
    }

    private SubtitleSidecar saved() {
        ArgumentCaptor<SubtitleSidecar> captor = ArgumentCaptor.forClass(SubtitleSidecar.class);
        verify(sidecars).save(captor.capture());
        return captor.getValue();
    }

    private ForcedDownloadCheck downloadCheck(String verdict) {
        ForcedDownloadCheck check = new ForcedDownloadCheck();
        check.setSidecarId(5L);
        check.setServedVersion(ServedSubtitles.version(edition, Downloads.pick(row)));
        check.setVerdict(verdict);
        when(downloadChecks.findBySidecarId(5L)).thenReturn(Optional.of(check));
        return check;
    }

    private ForcedSubtitleAlignment alignment(TimingFit.Verdict verdict) {
        ForcedSubtitleAlignment fit = new ForcedSubtitleAlignment();
        fit.setSidecarId(5L);
        fit.setSidecarIdentity(TimingKeys.identity(row));
        fit.setReferenceKey("10:key");
        fit.setVerdict(verdict);
        when(alignments.findBySidecarId(5L)).thenReturn(Optional.of(fit));
        return fit;
    }

    private void retimedAlready() {
        row.setCuesText(SCALED);
        row.setOriginalCuesText(ORIGINAL);
        row.setRetimedBy(K);
        row.setRetimedForFps(25.0);
        row.setRetime(RetimeChoice.AUTO);
    }

    @Test
    void theCandidatesAreTheRepositorysRetimeCandidates() {
        when(sidecars.findRetimeCandidateIds()).thenReturn(List.of(5L, 6L));

        assertThat(service.candidateIds()).containsExactly(5L, 6L);
    }

    @Test
    void withTheSwitchOffNothingIsReadOrWritten() {
        retimedAlready();
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);

        Outcome outcome = service.process(5L, RetimeMode.OFF);

        assertThat(outcome).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
        assertThat(row.getOffsetMs()).isEqualTo(900);
        assertThat(lock.holder()).isNull();
        verifyNoInteractions(sidecars, editions, rates, downloadChecks, alignments);
    }

    @Test
    void aDownloadStatedFor23976OnA25FpsFilmIsRewrittenFromTheOriginalByK() {
        neverFit();
        rowIs();
        filmRateIs(25.0);
        row.setOffsetMs(1_500);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.AUTO);

        Outcome outcome = service.process(5L, RetimeMode.ON);

        assertThat(outcome).isEqualTo(Outcome.REWRITTEN);
        SubtitleSidecar written = saved();
        assertThat(written).isSameAs(row);
        assertThat(SrtParser.cues(written.getCuesText())).containsExactly(new SubtitleCue(95_904, 97_822, "Hello"),
            new SubtitleCue(5_754_240, 5_756_158, "Later"));
        assertThat(written.getOriginalCuesText()).isEqualTo(ORIGINAL);
        assertThat(written.getRetimedBy()).isEqualTo(K);
        assertThat(written.getRetimedForFps()).isEqualTo(25.0);
        assertThat(written.getLastEndMs()).isEqualTo(5_756_158);
        assertThat(written.getOffsetMs()).isZero();
        assertThat(written.getOffsetSource()).isNull();
        assertThat(written.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(written.getUpdatedAt()).isEqualTo(NOW);
    }

    @Test
    void theLockIsTakenBeforeTheRowIsReadAndGivenBackAfterTheWrite() {
        neverFit();
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of(edition));
        filmRateIs(25.0);
        List<String> heldWhenRead = new ArrayList<>();
        when(sidecars.findById(5L)).thenAnswer(call -> {
            heldWhenRead.add(lock.holder());
            return Optional.of(row);
        });

        service.process(5L, RetimeMode.ON);

        assertThat(heldWhenRead).containsExactly(LibraryLock.SUBTITLE);
        assertThat(lock.holder()).isNull();
    }

    @Test
    void aBusyLockLeavesTheRowForTheNextRun() {
        lock.tryAcquire(LibraryLock.SCAN);

        Outcome outcome = service.process(5L, RetimeMode.ON);

        assertThat(outcome).isEqualTo(Outcome.BUSY);
        assertThat(lock.holder()).isEqualTo(LibraryLock.SCAN);
        verifyNoInteractions(sidecars, editions, rates, downloadChecks, alignments);
    }

    @Test
    void aRetimedRowIsNeverScaledTwice() {
        retimedAlready();
        rowIs();
        filmRateIs(25.0);

        Outcome outcome = service.process(5L, RetimeMode.ON);

        assertThat(outcome).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
        assertThat(row.getOriginalCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isEqualTo(K);
    }

    @Test
    void aFilmFileReplacedAtAnotherRateRewritesFromTheOriginal() {
        // Stated 25: retimed on a 23.976 film by 25/23.976; the file is replaced by a 24.0 fps one, so k becomes 25/24.
        row.setTimedFps(25.0);
        row.setOriginalCuesText(ORIGINAL);
        row.setCuesText(CueScaler.scale(ORIGINAL, 25 / 23.976));
        row.setRetimedBy(25 / 23.976);
        row.setRetimedForFps(23.976);
        row.setRetime(RetimeChoice.AUTO);
        rowIs();
        filmRateIs(24.0);

        Outcome outcome = service.process(5L, RetimeMode.ON);

        assertThat(outcome).isEqualTo(Outcome.REWRITTEN);
        assertThat(row.getRetimedBy()).isEqualTo(25 / 24.0);
        assertThat(row.getRetimedForFps()).isEqualTo(24.0);
        assertThat(row.getOriginalCuesText()).isEqualTo(ORIGINAL);
        assertThat(SrtParser.cues(row.getCuesText())).containsExactly(new SubtitleCue(104_167, 106_250, "Hello"),
            new SubtitleCue(6_250_000, 6_252_083, "Later"));
        assertThat(row.getLastEndMs()).isEqualTo(6_252_083);
    }

    @Test
    void aFilmFileReplacedAtAMatchingRateRestoresTheRow() {
        retimedAlready();
        rowIs();
        filmRateIs(23.976);

        Outcome outcome = service.process(5L, RetimeMode.ON);

        assertThat(outcome).isEqualTo(Outcome.RESTORED);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getOriginalCuesText()).isNull();
        assertThat(row.getRetimedBy()).isNull();
        assertThat(row.getRetimedForFps()).isNull();
        assertThat(row.getLastEndMs()).isEqualTo(6_002_000);
    }

    @Test
    void aRowDecidedOnButNeverRetimedWhoseRateNowMatchesIsLeftAlone() {
        row.setRetime(RetimeChoice.AUTO);
        rowIs();
        filmRateIs(23.976);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void anUnknownFilmRateLeavesARetimedRowAsItIs() {
        retimedAlready();
        rowIs();
        filmRateIs(null);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
        assertThat(row.getRetimedBy()).isEqualTo(K);
    }

    @Test
    void anUnknownStatedRateLeavesARetimedRowAsItIs() {
        retimedAlready();
        row.setTimedFps(null);
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetimedBy()).isEqualTo(K);
    }

    @Test
    void aDownloadWhoseEditionWasDeletedHasNoRateAndIsLeftAlone() {
        when(sidecars.findById(5L)).thenReturn(Optional.of(row));
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of());

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
    }

    @Test
    void aMissingRowAndAFileBesideTheFilmAreLeftAlone() {
        when(sidecars.findById(5L)).thenReturn(Optional.empty());
        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        row.setOrigin(SubtitleSidecar.Origin.FILE);
        when(sidecars.findById(6L)).thenReturn(Optional.of(row));
        assertThat(service.process(6L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
    }

    @Test
    void retimeOffOnARetimedRowRestoresItEvenWhenTheFilmRateIsUnknown() {
        retimedAlready();
        row.setRetime(RetimeChoice.OFF);
        rowIs();

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.OFF);
    }

    @Test
    void retimeOffOnARowThatWasNeverRetimedWritesNothing() {
        row.setRetime(RetimeChoice.OFF);
        rowIs();

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void aRowThatFitsAsItIsIsRestoredLikeOneSetOff() {
        retimedAlready();
        row.setRetime(RetimeChoice.OFF_FITS);
        rowIs();

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);
    }

    @Test
    void anOwnerOffsetDecidesOffAndTheCuesAreNotTouched() {
        row.setOffsetMs(-800);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        rowIs();
        filmRateIs(25.0);

        Outcome outcome = service.process(5L, RetimeMode.ON);

        assertThat(outcome).isEqualTo(Outcome.DECIDED_OFF);
        SubtitleSidecar written = saved();
        assertThat(written.getRetime()).isEqualTo(RetimeChoice.OFF);
        assertThat(written.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(written.getOffsetMs()).isEqualTo(-800);
        assertThat(written.getRetimedBy()).isNull();
    }

    @Test
    void anOwnerVerificationDecidesOff() {
        row.setOwnerVerifiedAt(NOW.minusSeconds(5));
        row.setVerifiedParts("10");
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.DECIDED_OFF);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.OFF);
        assertThat(row.getOwnerVerifiedAt()).isEqualTo(NOW.minusSeconds(5));
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void noOwnerTimingDecidesAuto() {
        neverFit();
        rowIs();
        filmRateIs(25.0);

        service.process(5L, RetimeMode.ON);

        assertThat(row.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(row.getRetimedBy()).isEqualTo(K);
    }

    @Test
    void aRowWhoseRateNeedsNoRetimeStaysUndecided() {
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        rowIs();
        filmRateIs(23.976);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isNull();
    }

    @Test
    void aDownloadTheTimingCheckWillNeverFitIsDecidedByTheRatesAtOnce() {
        neverFit();
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.AUTO);
    }

    @Test
    void aDownloadTheTimingCheckWillFitButHasNotYetWaitsAndNothingIsWritten() {
        when(timing.offFitsState(1L, 5L)).thenReturn(OffFitsState.PENDING);
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getRetime()).isNull();
        assertThat(row.getRetimedBy()).isNull();
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        verify(sidecars).findById(5L);
        verifyNoMoreInteractions(sidecars);
    }

    @Test
    void originalCuesThatFitTheFilmsTrackTheCheckReadAreSetToFitAsIsAndNothingIsRewritten() {
        checkReadTrack(1.0);
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.DECIDED_FITS);

        SubtitleSidecar written = saved();
        assertThat(written.getRetime()).isEqualTo(RetimeChoice.OFF_FITS);
        assertThat(written.getRetimedBy()).isNull();
        assertThat(written.getOriginalCuesText()).isNull();
        assertThat(SrtParser.cues(written.getCuesText())).isEqualTo(tenCues(1.0));
    }

    @Test
    void originalCuesThatDoNotFitTheFilmsTrackAreRetimedAsUsual() {
        checkReadTrack(1.0427);
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);

        assertThat(saved().getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(row.getRetimedBy()).isEqualTo(K);
    }

    @Test
    void aFitThatFoundNoTrackInTheFilmFileIsDecidedByTheRates() {
        when(timing.offFitsState(1L, 5L)).thenReturn(OffFitsState.ready(List.of(), "No English track"));
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);
        assertThat(saved().getRetime()).isEqualTo(RetimeChoice.AUTO);
    }

    @Test
    void aRowThatWasRetimedAndNowFitsAsIsIsPutBack() {
        checkReadTrack(1.0);
        row.setOriginalCuesText(SrtParser.format(tenCues(1.0)));
        row.setCuesText(CueScaler.scale(row.getOriginalCuesText(), K));
        row.setRetimedBy(K);
        row.setRetimedForFps(25.0);
        alignment(TimingFit.Verdict.CHECK);
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);

        assertThat(row.getRetime()).isEqualTo(RetimeChoice.OFF_FITS);
        assertThat(row.getRetimedBy()).isNull();
        assertThat(SrtParser.cues(row.getCuesText())).isEqualTo(tenCues(1.0));
    }

    @Test
    void theEditionsAndFilmsOfRewrittenDownloadsAreListedOnceEachInIdOrder() {
        SubtitleSidecar other = new SubtitleSidecar();
        other.setId(6L);
        other.setPath("opensubtitles:" + EDITION_ID + ":778");
        other.setOrigin(SubtitleSidecar.Origin.OPENSUBTITLES);
        SubtitleSidecar file = new SubtitleSidecar();
        file.setId(7L);
        file.setPath("movie.srt");
        file.setOrigin(SubtitleSidecar.Origin.FILE);
        other.setPath("opensubtitles:41:778");
        var second = TestData.edition(edition.getFilm(), 41L, "Extended", 100 * MIN, null);
        when(sidecars.findAllById(Set.of(8L, 7L, 6L, 5L))).thenReturn(List.of(file, other, row));
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID, 41L))).thenReturn(List.of(second, edition));

        assertThat(service.touchedEditions(Set.of(8L, 7L, 6L, 5L))).containsExactly(
            new SubtitleRetimeService.TouchedEdition(EDITION_ID, 1L),
            new SubtitleRetimeService.TouchedEdition(41L, 1L));
    }

    @Test
    void aDownloadWhoseEditionIsGoneIsLeftOutOfTheTouchedEditions() {
        when(sidecars.findAllById(Set.of(5L))).thenReturn(List.of(row));
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of());

        assertThat(service.touchedEditions(Set.of(5L))).isEmpty();
    }

    @Test
    void anOwnerEditWinsOverAnEnglishTrackAndAnAlreadyDecidedRowIsNeverDecidedAgain() {
        retimedAlready();
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        row.setOwnerVerifiedAt(NOW.minusSeconds(5));
        row.setVerifiedParts("10");
        rowIs();
        filmRateIs(25.0);

        Outcome outcome = service.process(5L, RetimeMode.ON);

        // A later nudge and verify on a retimed row leave it retimed: nothing changed, so nothing is reset.
        assertThat(outcome).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(row.getRetimedBy()).isEqualTo(K);
        assertThat(row.getOffsetMs()).isEqualTo(900);
        assertThat(row.getOffsetSource()).isEqualTo(SubtitleSidecar.OffsetSource.OWNER);
        assertThat(row.isVerifiedFor(List.of(10L))).isTrue();
    }

    @Test
    void restoreAfterAVerificationTakesTheVerificationAndTheOwnersOffsetAway() {
        retimedAlready();
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        row.setOwnerVerifiedAt(NOW.minusSeconds(5));
        row.setVerifiedParts("10");
        rowIs();

        Outcome outcome = service.process(5L, RetimeMode.RESTORE);

        assertThat(outcome).isEqualTo(Outcome.RESTORED);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.isVerifiedFor(List.of(10L))).isFalse();
        assertThat(row.getOwnerVerifiedAt()).isNull();
        assertThat(row.getVerifiedParts()).isNull();
        assertThat(row.getOffsetMs()).isZero();
        assertThat(row.getOffsetSource()).isNull();
        assertThat(row.getUpdatedAt()).isEqualTo(NOW);
    }

    @Test
    void aRewriteTakesTheOwnersVerificationAndOffsetAwayLikeARestore() {
        // A new k on a row the owner verified and nudged after its last rewrite: those were set on the old cues.
        retimedAlready();
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        row.setOwnerVerifiedAt(NOW.minusSeconds(5));
        row.setVerifiedParts("10");
        row.setTimedFps(24.0);
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);
        assertThat(row.getRetimedBy()).isEqualTo(24.0 / 25);
        assertThat(row.getOwnerVerifiedAt()).isNull();
        assertThat(row.getOffsetMs()).isZero();
        assertThat(row.getOffsetSource()).isNull();
    }

    @Test
    void restoreDecidesNothingAndLeavesARowThatWasNeverRetimedAlone() {
        rowIs();

        assertThat(service.process(5L, RetimeMode.RESTORE)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isNull();
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void restoreOfADownloadWhoseEditionWasDeletedStillPutsTheCuesBackAndDropsItsCheck() {
        retimedAlready();
        when(sidecars.findById(5L)).thenReturn(Optional.of(row));
        when(editions.findWithFilesByIdIn(Set.of(EDITION_ID))).thenReturn(List.of());
        ForcedDownloadCheck check = downloadCheck("CHECK");

        assertThat(service.process(5L, RetimeMode.RESTORE)).isEqualTo(Outcome.RESTORED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        verify(downloadChecks).delete(check);
    }

    @Test
    void aFailingCheckIsCarriedOverToTheNewServedVersionAndMarkedOutdated() {
        neverFit();
        rowIs();
        filmRateIs(25.0);
        ForcedDownloadCheck check = downloadCheck("CHECK");
        String before = ServedSubtitles.version(edition, Downloads.pick(row));

        service.process(5L, RetimeMode.ON);

        String after = ServedSubtitles.version(edition, Downloads.pick(row));
        assertThat(after).isNotEqualTo(before);
        assertThat(check.getServedVersion()).isEqualTo(after);
        assertThat(check.getStaleSince()).isEqualTo(NOW);
        verify(downloadChecks).save(check);
    }

    @Test
    void anAgreeingCheckIsRemovedSoItProvesNothingAboutTheNewCues() {
        neverFit();
        rowIs();
        filmRateIs(25.0);
        ForcedDownloadCheck check = downloadCheck("AGREES");

        service.process(5L, RetimeMode.ON);

        verify(downloadChecks).delete(check);
    }

    @Test
    void aFailingFitIsReKeyedToTheNewIdentityAndMarkedOutdated() {
        neverFit();
        rowIs();
        filmRateIs(25.0);
        ForcedSubtitleAlignment fit = alignment(TimingFit.Verdict.CHECK);
        String before = TimingKeys.identity(row);

        service.process(5L, RetimeMode.ON);

        String after = TimingKeys.identity(row);
        assertThat(after).isNotEqualTo(before);
        assertThat(fit.getSidecarIdentity()).isEqualTo(after);
        assertThat(fit.getReferenceKey()).isEqualTo("10:key");
        assertThat(fit.getStaleSince()).isEqualTo(NOW);
        assertThat(fit.isCurrent(after, "10:key")).isTrue();
        verify(alignments).save(fit);
    }

    @Test
    void anAlignedFitIsRemovedSoItProvesNothingAboutTheNewCues() {
        neverFit();
        rowIs();
        filmRateIs(25.0);
        ForcedSubtitleAlignment fit = alignment(TimingFit.Verdict.ALIGNED);

        service.process(5L, RetimeMode.ON);

        verify(alignments).delete(fit);
    }

    @Test
    void aRestoredRowsFailingFitIsReKeyedBackToTheOriginalIdentity() {
        String originalIdentity = TimingKeys.identity(row);
        retimedAlready();
        rowIs();
        ForcedSubtitleAlignment fit = alignment(TimingFit.Verdict.TOO_FEW);

        service.process(5L, RetimeMode.RESTORE);

        assertThat(fit.getSidecarIdentity()).isEqualTo(originalIdentity);
        assertThat(fit.getStaleSince()).isEqualTo(NOW);
    }

    @Test
    void whatPlaysAfterARewriteIsTheFilmTimelineCuesWithThePartStartAndOffsetApplied() {
        neverFit();
        rowIs();
        filmRateIs(25.0);

        service.process(5L, RetimeMode.ON);
        row.setOffsetMs(1_000);

        ServedSubtitle served = ServedSubtitles.of(edition, Downloads.pick(row));
        assertThat(served.cues()).containsExactly(new SubtitleCue(96_904, 98_822, "Hello"),
            new SubtitleCue(5_755_240, 5_757_158, "Later"));
        assertThat(ServedSubtitles.originalCues(edition, Downloads.pick(row))).containsExactly(
            new SubtitleCue(101_000, 103_000, "Hello"), new SubtitleCue(6_001_000, 6_003_000, "Later"));
    }

    @Test
    void theCommitHappensWhileTheLockIsStillHeld() {
        neverFit();
        rowIs();
        filmRateIs(25.0);
        List<String> heldAtCommit = new ArrayList<>();
        doAnswer(call -> {
            heldAtCommit.add(lock.holder());
            return null;
        }).when(transactions).commit(any());

        service.process(5L, RetimeMode.ON);

        assertThat(heldAtCommit).containsExactly(LibraryLock.SUBTITLE);
        assertThat(lock.holder()).isNull();
    }

    @Test
    void aFailureRollsBackReleasesTheLockAndReachesTheCaller() {
        when(sidecars.findById(5L)).thenThrow(new IllegalStateException("db down"));

        assertThatThrownBy(() -> service.process(5L, RetimeMode.ON)).isInstanceOf(IllegalStateException.class)
            .hasMessage("db down");

        verify(transactions).rollback(null);
        assertThat(lock.holder()).isNull();
    }

    @Test
    void aCheckThatWasAlreadyNotCurrentIsLeftAsItIsWhenTheOwnerHadNudgedTheOffset() {
        retimedAlready();
        row.setTimedFps(24.0);
        rowIs();
        filmRateIs(25.0);
        ForcedDownloadCheck check = downloadCheck("CHECK");
        String madeFor = check.getServedVersion();
        row.setOffsetMs(700);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);

        service.process(5L, RetimeMode.ON);

        assertThat(check.getServedVersion()).isEqualTo(madeFor);
        assertThat(check.getStaleSince()).isNull();
    }

    @Test
    void aFitThatWasAlreadyNotCurrentIsLeftAsItIs() {
        neverFit();
        rowIs();
        filmRateIs(25.0);
        ForcedSubtitleAlignment fit = alignment(TimingFit.Verdict.CHECK);
        fit.setSidecarIdentity("two versions old");

        service.process(5L, RetimeMode.ON);

        assertThat(fit.getSidecarIdentity()).isEqualTo("two versions old");
        assertThat(fit.getStaleSince()).isNull();
    }

    @Test
    void theOwnersOffOnARetimedRowRestoresItAtOnceWhateverTheGlobalSwitchSays() {
        retimedAlready();
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        row.setOwnerVerifiedAt(NOW.minusSeconds(5));
        rowIs();
        lock.tryAcquire(LibraryLock.SUBTITLE);

        Outcome outcome = service.applyChoice(row, false);

        assertThat(outcome).isEqualTo(Outcome.RESTORED);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.OFF);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getOriginalCuesText()).isNull();
        assertThat(row.getRetimedBy()).isNull();
        assertThat(row.getOffsetMs()).isZero();
        assertThat(row.getOwnerVerifiedAt()).isNull();
        // The caller's lock is the one held: the call neither takes nor gives it back.
        assertThat(lock.holder()).isEqualTo(LibraryLock.SUBTITLE);
    }

    @Test
    void theOwnersOffOnAFitsAsItIsRowChangesNothing() {
        row.setRetime(RetimeChoice.OFF_FITS);

        Outcome outcome = service.applyChoice(row, false);

        assertThat(outcome).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.OFF_FITS);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getUpdatedAt()).isEqualTo(NOW.minusSeconds(60));
    }

    @Test
    void theOwnersOffOnARowThatWasNeverRetimedOnlySetsOff() {
        rowIs();

        Outcome outcome = service.applyChoice(row, false);

        assertThat(outcome).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.OFF);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void theOwnersOnRetimesAtOnceResetsTheOffsetAndClearsTheVerification() {
        row.setRetime(RetimeChoice.OFF);
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        row.setOwnerVerifiedAt(NOW.minusSeconds(5));
        row.setVerifiedParts("10");
        rowIs();
        filmRateIs(25.0);

        Outcome outcome = service.applyChoice(row, true);

        assertThat(outcome).isEqualTo(Outcome.REWRITTEN);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
        assertThat(row.getOriginalCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isEqualTo(K);
        assertThat(row.getOffsetMs()).isZero();
        assertThat(row.getOffsetSource()).isNull();
        assertThat(row.getOwnerVerifiedAt()).isNull();
        assertThat(row.getVerifiedParts()).isNull();
    }

    @Test
    void theOwnersOnDecidesAnUndecidedRowAtOnceEvenWhileTheTimingCheckHasNotFittedIt() {
        // An accepted owner override: the job would wait for the timing check's fit here, the owner's click does not.
        rowIs();
        filmRateIs(25.0);

        Outcome outcome = service.applyChoice(row, true);

        assertThat(outcome).isEqualTo(Outcome.REWRITTEN);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
    }

    @Test
    void theOwnersOnLeavesAFitsAsItIsRowAsItIsAndRewritesNothing() {
        row.setRetime(RetimeChoice.OFF_FITS);

        assertThat(service.applyChoice(row, true)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.OFF_FITS);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
    }

    @Test
    void theOwnersOnWhenTheRatesMatchSetsAutoAndWritesNothingElse() {
        row.setRetime(RetimeChoice.OFF);
        row.setTimedFps(25.0);
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        rowIs();
        filmRateIs(25.0);

        Outcome outcome = service.applyChoice(row, true);

        assertThat(outcome).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getOffsetMs()).isEqualTo(900);
        assertThat(row.getOffsetSource()).isEqualTo(SubtitleSidecar.OffsetSource.OWNER);
        assertThat(row.getUpdatedAt()).isEqualTo(NOW.minusSeconds(60));
    }

    @Test
    void theOwnersOnWithAnUnknownRateSetsAutoAndLeavesTheCuesAsTheyAre() {
        row.setRetime(RetimeChoice.OFF);
        rowIs();
        filmRateIs(null);

        assertThat(service.applyChoice(row, true)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void aVerifyOrNudgeAfterTheOwnersOnLeavesTheRowRetimedAndTheNextRunChangesNothing() {
        // Turn on, then the next run: the owner turned it on, it was retimed, then verified and nudged it.
        retimedAlready();
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        row.setOwnerVerifiedAt(NOW.minusSeconds(5));
        row.setVerifiedParts("10");
        rowIs();
        filmRateIs(25.0);

        Outcome outcome = service.process(5L, RetimeMode.ON);

        assertThat(outcome).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
        assertThat(row.getOriginalCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isEqualTo(K);
        assertThat(row.getOffsetMs()).isEqualTo(900);
        assertThat(row.getOffsetSource()).isEqualTo(SubtitleSidecar.OffsetSource.OWNER);
        assertThat(row.isVerifiedFor(List.of(10L))).isTrue();
        assertThat(row.getUpdatedAt()).isEqualTo(NOW.minusSeconds(60));
    }

    @Test
    void aJobRunAfterTheOwnersOffFindsTheChoiceAndNeverRetimesTheRowAgain() {
        // The job reads the row again under the lock: the owner's OFF is there to be seen, so it rewrites nothing,
        // even with the rates saying k is not 1.
        row.setRetime(RetimeChoice.OFF);
        rowIs();

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetime()).isEqualTo(RetimeChoice.OFF);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void aDownloadThatArrivesIsDecidedAndRewrittenByTheJobsOwnEntryUnderItsOwnLock() {
        neverFit();
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);

        assertThat(row.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
        assertThat(row.getOriginalCuesText()).isEqualTo(ORIGINAL);
        assertThat(lock.holder()).isNull();
    }

    @Test
    void aDownloadThatArrivesWhileAnotherHoldsTheLibraryIsLeftRawForTheJob() {
        lock.tryAcquire(LibraryLock.SCAN);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.BUSY);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
        assertThat(lock.holder()).isEqualTo(LibraryLock.SCAN);
    }

    @Test
    void aForcedDownloadThatArrivesOnAFilmWithAnEnglishTrackWaitsForTheTimingFit() {
        when(timing.offFitsState(1L, 5L)).thenReturn(OffFitsState.PENDING);
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
        assertThat(row.getRetime()).isNull();
    }

    // ---- the drift flag (docs/engineering/subtitle-drift-check-plan.md, "What a flag does") ----

    private static final double FAST = 25 / 23.976;

    private SubtitleRetimeService withDrift(String setting) {
        return new SubtitleRetimeService(sidecars, editions, rates, downloadChecks, alignments, timing, lock, CLOCK,
            transactions, setting);
    }

    /** A flag measured at {@code playedK}, asking for {@code factor} on top. */
    private void flagged(double playedK, double factor) {
        row.setDriftPlayedK(playedK);
        row.setDriftK(factor);
    }

    /** The row as the flag's rewrite leaves it: the original kept, the cues scaled by {@code by}. */
    private void correctedBy(double by) {
        row.setOriginalCuesText(ORIGINAL);
        row.setCuesText(CueScaler.scale(ORIGINAL, by));
        row.setRetimedBy(by);
        row.setRetime(RetimeChoice.AUTO);
    }

    @Test
    void aFlaggedRowWithAStatedKOfOneIsRewrittenByTheFlagsFactorAndASecondRunLeavesItAlone() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        neverFit();
        rowIs();
        filmRateIs(25.0);

        Outcome first = auto.process(5L, RetimeMode.ON);

        assertThat(first).isEqualTo(Outcome.REWRITTEN);
        SubtitleSidecar written = saved();
        assertThat(written.getRetimedBy()).isEqualTo(FAST);
        assertThat(written.getRetime()).isEqualTo(RetimeChoice.AUTO);
        assertThat(written.getOriginalCuesText()).isEqualTo(ORIGINAL);
        assertThat(written.getCuesText()).isEqualTo(CueScaler.scale(ORIGINAL, FAST));
        assertThat(written.getRetimedForFps()).isEqualTo(25.0);

        Outcome second = auto.process(5L, RetimeMode.ON);

        assertThat(second).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getCuesText()).isEqualTo(CueScaler.scale(ORIGINAL, FAST));
        assertThat(row.getRetimedBy()).isEqualTo(FAST);
        // The one save is the first run's (saved() verified it once): the second wrote nothing.
    }

    @Test
    void theTargetIsTheStatedKTimesTheFlagsFactorAndIsWhatRetimedByIsComparedWith() {
        SubtitleRetimeService auto = withDrift("auto");
        retimedAlready();
        flagged(K, K);
        rowIs();
        filmRateIs(25.0);

        Outcome first = auto.process(5L, RetimeMode.ON);

        assertThat(first).isEqualTo(Outcome.REWRITTEN);
        assertThat(row.getRetimedBy()).isEqualTo(K * K);
        // Never scaled twice: from the kept original, not from the cues the stated k made.
        assertThat(row.getOriginalCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getCuesText()).isEqualTo(CueScaler.scale(ORIGINAL, K * K));

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getRetimedBy()).isEqualTo(K * K);
        assertThat(row.getCuesText()).isEqualTo(CueScaler.scale(ORIGINAL, K * K));
    }

    @Test
    void aFlagThatUndoesTheStatedKRestoresTheOriginalAndStaysThere() {
        SubtitleRetimeService auto = withDrift("auto");
        retimedAlready();
        flagged(K, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void aFlagMeasuredAtAnotherPlayedKIsIgnoredAndTheRowStaysAtItsStatedK() {
        SubtitleRetimeService auto = withDrift("auto");
        retimedAlready();
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getRetimedBy()).isEqualTo(K);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
    }

    @Test
    void aCorrectedRowWhoseFlagNoLongerAppliesGoesBackToItsStatedK() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(23.976);
        correctedBy(FAST);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);

        assertThat(row.getRetimedBy()).isEqualTo(K);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
    }

    /** A row the flag corrected while one of its two rates was unknown: the stated one (true) or the film's. */
    private void correctedWithAnUnknownRate(boolean statedUnknown) {
        row.setTimedFps(statedUnknown ? null : 25.0);
        correctedBy(FAST);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(statedUnknown ? 25.0 : null);
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void theOwnersUndoPutsACorrectedRowWithAnUnknownRateBackAtOnce(boolean statedUnknown) {
        correctedWithAnUnknownRate(statedUnknown);
        row.setDrift(DriftChoice.OFF);

        assertThat(withDrift("auto").process(5L, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);

        SubtitleSidecar written = saved();
        assertThat(written.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(written.getRetimedBy()).isNull();
        assertThat(written.getOriginalCuesText()).isNull();
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void theSwitchLeavingAutoPutsACorrectedRowWithAnUnknownRateBack(boolean statedUnknown) {
        correctedWithAnUnknownRate(statedUnknown);

        assertThat(withDrift("report").process(5L, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);

        SubtitleSidecar written = saved();
        assertThat(written.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(written.getRetimedBy()).isNull();
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aCorrectedRowWithAnUnknownRateStaysWhileTheFlagStillApplies(boolean statedUnknown) {
        correctedWithAnUnknownRate(statedUnknown);

        assertThat(withDrift("auto").process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getRetimedBy()).isEqualTo(FAST);
        assertThat(row.getCuesText()).isEqualTo(CueScaler.scale(ORIGINAL, FAST));
    }

    @Test
    void aRetimedRowOfUnknownRateThatNoFlagCorrectedIsStillLeftAsItIs() {
        retimedAlready();
        row.setTimedFps(null);
        rowIs();
        filmRateIs(25.0);

        assertThat(withDrift("auto").process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getRetimedBy()).isEqualTo(K);
    }

    @ParameterizedTest
    @EnumSource(value = RetimeChoice.class, names = {"OFF", "OFF_FITS"})
    void anOffOrOffFitsRowIsNeverRewrittenForDrift(RetimeChoice choice) {
        SubtitleRetimeService auto = withDrift("auto");
        row.setRetime(choice);
        flagged(1.0, FAST);
        rowIs();

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
        verify(sidecars, never()).save(row);
    }

    @Test
    void aRowTheOwnerTimedIsNeverRewrittenForDrift() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(25.0);
        row.setRetime(RetimeChoice.AUTO);
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getOffsetMs()).isEqualTo(900);
        verify(sidecars, never()).save(row);
    }

    @Test
    void aRowTheOwnerVerifiedIsNeverRewrittenForDriftEither() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(25.0);
        row.setRetime(RetimeChoice.AUTO);
        row.setOwnerVerifiedAt(NOW);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getOwnerVerifiedAt()).isEqualTo(NOW);
    }

    @Test
    void anUndecidedFlaggedRowWhoseTimingTheOwnerSetIsDecidedOffNotRewritten() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(25.0);
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.DECIDED_OFF);

        assertThat(saved().getRetime()).isEqualTo(RetimeChoice.OFF);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void aCorrectedRowWhoseTimingTheOwnerSetsAfterwardsKeepsItsCuesAndItsOffsetWhenTheSwitchLeavesAuto() {
        SubtitleRetimeService auto = withDrift("auto");
        correctedBy(FAST);
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(withDrift("report").process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getCuesText()).isEqualTo(CueScaler.scale(ORIGINAL, FAST));
        assertThat(row.getOffsetMs()).isEqualTo(900);
        assertThat(row.getOffsetSource()).isEqualTo(SubtitleSidecar.OffsetSource.OWNER);
        verify(sidecars, never()).save(row);
    }

    @Test
    void theOwnersUndoPutsACorrectedRowTheyTimedBackToItsStatedKAndClearsWhatTheyTimed() {
        SubtitleRetimeService auto = withDrift("auto");
        correctedBy(FAST);
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        row.setDrift(DriftChoice.OFF);
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        row.setOwnerVerifiedAt(NOW);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);

        // The offset and the check were set on the corrected cues, which are gone.
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
        assertThat(row.getOffsetMs()).isZero();
        assertThat(row.getOffsetSource()).isNull();
        assertThat(row.getOwnerVerifiedAt()).isNull();
    }

    @Test
    void aRowTheFlagRestoredToItsOriginalCuesKeepsWhatTheOwnerSetsAfterwards() {
        SubtitleRetimeService auto = withDrift("auto");
        // Stated 23.976 on a 25 fps film (played k K); the flag asks for 25/23.976, so the target is exactly 1 and the
        // fix restored the original cues, leaving no retimed_by.
        row.setRetime(RetimeChoice.AUTO);
        flagged(K, FAST);
        row.setOffsetMs(900);
        row.setOffsetSource(SubtitleSidecar.OffsetSource.OWNER);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
        assertThat(row.getOffsetMs()).isEqualTo(900);
        assertThat(row.getOffsetSource()).isEqualTo(SubtitleSidecar.OffsetSource.OWNER);
        verify(sidecars, never()).save(row);
    }

    @Test
    void anUndoneFlagPutsACorrectedRowBackToItsStatedKAtOnce() {
        SubtitleRetimeService auto = withDrift("auto");
        correctedBy(FAST);
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        row.setDrift(DriftChoice.OFF);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
    }

    @Test
    void underRestoreTheOwnersUndoPutsTheOriginalCuesBackNotTheStatedKsRewrite() {
        SubtitleRetimeService service = withDrift("auto");
        row.setTimedFps(23.976);
        correctedBy(K * K);
        flagged(K, K);
        rowIs();

        assertThat(service.applyDriftUndo(row, RetimeMode.RESTORE)).isEqualTo(Outcome.RESTORED);

        assertThat(row.getDrift()).isEqualTo(DriftChoice.OFF);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
    }

    /** Stated 23.976 on a 25 fps film (played k K), flagged FAST: the target is 1, so the fix is the original cues. */
    private void targetOneRowRestoredByTheFlag() {
        row.setRetime(RetimeChoice.AUTO);
        flagged(K, FAST);
        rowIs();
        filmRateIs(25.0);
    }

    @Test
    void aTargetOneRowTheOwnerUndidEndsAtItsStatedK() {
        SubtitleRetimeService auto = withDrift("auto");
        targetOneRowRestoredByTheFlag();

        assertThat(auto.applyDriftUndo(row, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);

        assertThat(row.getDrift()).isEqualTo(DriftChoice.OFF);
        assertThat(row.getRetimedBy()).isEqualTo(K);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
        assertThat(row.getOriginalCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void aTargetOneRowGoesBackToItsStatedKWhenTheSwitchLeavesAuto() {
        SubtitleRetimeService report = withDrift("report");
        targetOneRowRestoredByTheFlag();

        assertThat(report.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);

        assertThat(row.getRetimedBy()).isEqualTo(K);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
    }

    @ParameterizedTest
    @ValueSource(strings = {"auto", "report", "off"})
    void theOwnersUndoSetsDriftOffAndPutsACorrectedRowBackAtOnceWhateverTheSwitchSays(String setting) {
        SubtitleRetimeService service = withDrift(setting);
        correctedBy(FAST);
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(service.applyDriftUndo(row, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);

        assertThat(row.getDrift()).isEqualTo(DriftChoice.OFF);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
        assertThat(service.applyDriftUndo(row, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
        assertThat(row.getDrift()).isEqualTo(DriftChoice.OFF);
    }

    @Test
    void theOwnersUndoOfAFlagNotYetAppliedOnlyRecordsTheChoice() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.applyDriftUndo(row, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getDrift()).isEqualTo(DriftChoice.OFF);
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);
    }

    @ParameterizedTest
    @ValueSource(strings = {"auto", "report", "off", "sometimes"})
    void theSwitchIsReadForTheAdminsLine(String setting) {
        assertThat(withDrift(setting).driftMode()).isEqualTo(DriftMode.parse(setting));
    }

    @Test
    void anUndoneFlagPutsACorrectedRowWithAStatedKBackToThatKByARewrite() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(23.976);
        correctedBy(K * K);
        flagged(K, K);
        row.setDrift(DriftChoice.OFF);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);

        assertThat(row.getRetimedBy()).isEqualTo(K);
        assertThat(row.getCuesText()).isEqualTo(SCALED);
    }

    @ParameterizedTest
    @ValueSource(strings = {"report", "off", "sometimes"})
    void unlessTheSwitchIsAutoAFlagRewritesNothing(String setting) {
        SubtitleRetimeService notAuto = withDrift(setting);
        row.setTimedFps(25.0);
        row.setRetime(RetimeChoice.AUTO);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(notAuto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
        assertThat(row.getRetimedBy()).isNull();
        verify(sidecars, never()).save(row);
    }

    @Test
    void theDefaultServiceNeverAppliesAFlag() {
        row.setTimedFps(25.0);
        row.setRetime(RetimeChoice.AUTO);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(service.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getRetimedBy()).isNull();
    }

    @Test
    void notInAutoACorrectedRowGoesBackToItsStatedK() {
        SubtitleRetimeService report = withDrift("report");
        correctedBy(FAST);
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        rowIs();
        filmRateIs(25.0);

        assertThat(report.process(5L, RetimeMode.ON)).isEqualTo(Outcome.RESTORED);

        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void aFlaggedRowWithAnUnknownRateIsStillRewrittenForItsFlag() {
        SubtitleRetimeService auto = withDrift("auto");
        flagged(1.0, FAST);
        row.setTimedFps(null);
        neverFit();
        rowIs();
        filmRateIs(null);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);

        SubtitleSidecar written = saved();
        assertThat(written.getRetimedBy()).isEqualTo(FAST);
        assertThat(written.getRetimedForFps()).isNull();
        assertThat(written.getCuesText()).isEqualTo(CueScaler.scale(ORIGINAL, FAST));
        assertThat(written.getRetime()).isEqualTo(RetimeChoice.AUTO);
    }

    @Test
    void anUnflaggedRowWithAnUnknownRateIsStillLeftAlone() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(null);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        verify(sidecars, never()).save(row);
    }

    @Test
    void anUndecidedFlaggedRowWaitsForTheTimingFitAsAnyOtherDoes() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        when(timing.offFitsState(1L, 5L)).thenReturn(OffFitsState.PENDING);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.UNCHANGED);

        assertThat(row.getRetime()).isNull();
        assertThat(row.getCuesText()).isEqualTo(ORIGINAL);
    }

    @Test
    void anUndecidedFlaggedRowThatAlreadyFitsIsDecidedOffFitsNotRewritten() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        checkReadTrack(1.0);
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.DECIDED_FITS);

        assertThat(saved().getRetime()).isEqualTo(RetimeChoice.OFF_FITS);
        assertThat(row.getRetimedBy()).isNull();
    }

    @Test
    void anUndecidedRowWithAStatedKOtherThanOneGetsOnlyItsStatedKWhateverItsFlag() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(23.976);
        flagged(1.0, FAST);
        neverFit();
        rowIs();
        filmRateIs(25.0);

        assertThat(auto.process(5L, RetimeMode.ON)).isEqualTo(Outcome.REWRITTEN);

        // The flag was measured at another k than the one the row will play at, so only the stated k applies.
        assertThat(saved().getRetimedBy()).isEqualTo(K);
    }

    @Test
    void aFlagIsLoggedWhenItIsApplied() {
        SubtitleRetimeService auto = withDrift("auto");
        row.setTimedFps(25.0);
        flagged(1.0, FAST);
        neverFit();
        rowIs();
        filmRateIs(25.0);
        ch.qos.logback.classic.Logger log =
            (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(SubtitleRetimeService.class);
        ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent> logged =
            new ch.qos.logback.core.read.ListAppender<>();
        logged.start();
        log.addAppender(logged);
        try {
            auto.process(5L, RetimeMode.ON);
        } finally {
            log.detachAppender(logged);
        }

        assertThat(logged.list).extracting(event -> event.getFormattedMessage())
            .containsExactly("Drift fix applied to download 5: its cues are scaled by " + FAST);
    }
}
