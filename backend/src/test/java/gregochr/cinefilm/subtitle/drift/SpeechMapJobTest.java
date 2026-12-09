package gregochr.cinefilm.subtitle.drift;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import gregochr.cinefilm.credits.PlaybackGuard;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.library.LibraryRoot;
import gregochr.cinefilm.subtitle.drift.SpeechMapRepository.DueFile;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.mockito.Captor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.LoggerFactory;

/**
 * The speech map job: the files it is handed are mapped in order, one at a time, by a child process it starts, polls
 * and stops (on playback, on the 3 hour limit, on interruption); nothing is stored from a child that was stopped,
 * failed, wrote a bad map, or mapped a file that changed; a failed file is left alone for 6 hours unless it changes.
 * The child is a fake that the test scripts; the last tests start a real short-lived child.
 */
@ExtendWith(MockitoExtension.class)
class SpeechMapJobTest {

    private static final Instant START = Instant.parse("2026-12-08T10:00:00Z");
    private static final Path HEAT_FILE = Path.of("/library/Heat.mkv");
    private static final Path TAKEN_FILE = Path.of("/library/Taken.mkv");
    private static final DueFile HEAT = new DueFile(7L, "Heat.mkv", 1000L);
    private static final DueFile TAKEN = new DueFile(8L, "Taken.mkv", 2000L);
    private static final String MAP = "{\"model\":\"tiny\",\"stretches\":[{\"start_ms\":0,\"end_ms\":1500,"
        + "\"vad_p\":0.9,\"p_en\":0.1,\"no_speech_p\":0.02}],\"versions\":{\"faster_whisper\":\"1.2.1\"},"
        + "\"settings\":{\"compute_type\":\"int8\"},\"cpu_seconds\":12.5,\"wall_seconds\":20.0}";
    private static final Duration POLL = Duration.ofSeconds(30);

    @Mock
    private SpeechMapRepository maps;

    @Mock
    private MediaFileRepository files;

    @Mock
    private LibraryRoot root;

    @Mock
    private PlaybackGuard guard;

    @Captor
    private ArgumentCaptor<SpeechMap> saved;

    private final Logger jobLog = (Logger) LoggerFactory.getLogger(SpeechMapJob.class);
    private final ListAppender<ILoggingEvent> logged = new ListAppender<>();
    private final List<FakeChild> children = new ArrayList<>();
    private final List<List<String>> started = new ArrayList<>();
    private Instant now = START;
    private final Clock clock = new Clock() {
        @Override
        public ZoneId getZone() {
            return ZoneId.of("UTC");
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    };
    private SpeechMapJob job;

    /** A child the test scripts: it ends after a number of full polls, or at once when stopped. */
    private final class FakeChild implements SpeechMapLauncher.Running {
        int pollsBeforeEnd;
        boolean ignoresTerm;
        Duration exitsAfterTerm = Duration.ZERO;
        Duration extraOnFirstPoll = Duration.ZERO;
        boolean interrupts;
        int exit;
        String out = MAP;
        String err = "";
        boolean outUnreadable;
        boolean destroyed;
        boolean killed;
        boolean closed;
        boolean ended;
        final List<Duration> waits = new ArrayList<>();

        @Override
        public boolean waitFor(Duration limit) throws InterruptedException {
            waits.add(limit);
            if (interrupts) {
                throw new InterruptedException("stop");
            }
            if (destroyed && !ignoresTerm && limit.compareTo(exitsAfterTerm) >= 0) {
                ended = true;
                return true;
            }
            if (!destroyed && pollsBeforeEnd == 0) {
                ended = true;
                return true;
            }
            pollsBeforeEnd = Math.max(0, pollsBeforeEnd - 1);
            now = now.plus(limit).plus(extraOnFirstPoll);
            extraOnFirstPoll = Duration.ZERO;
            return false;
        }

        @Override
        public int exitValue() {
            return exit;
        }

        @Override
        public String stdout() throws IOException {
            if (outUnreadable) {
                throw new IOException("gone");
            }
            return out;
        }

        @Override
        public String stderrTail() {
            return err;
        }

        @Override
        public boolean isAlive() {
            return !ended && !killed;
        }

        @Override
        public void destroy() {
            destroyed = true;
        }

        @Override
        public void destroyForcibly() {
            killed = true;
        }

        @Override
        public void close() {
            closed = true;
        }
    }

    private FakeChild child() {
        FakeChild child = new FakeChild();
        children.add(child);
        return child;
    }

    @BeforeEach
    void setUp() throws IOException {
        SpeechMapLauncher fake = command -> {
            started.add(command);
            return children.get(started.size() - 1);
        };
        job = new SpeechMapJob(maps, files, root, guard, fake, clock, "/py", "/speech_map.py", "/models/tiny", POLL,
            Duration.ofHours(3), Duration.ofSeconds(10));
        logged.start();
        jobLog.addAppender(logged);
    }

    private void resolves(DueFile... dues) {
        for (DueFile due : dues) {
            when(root.resolveFile(due.path())).thenReturn(Optional.of(Path.of("/library/" + due.path())));
        }
    }

    private void due(DueFile... dues) {
        when(maps.findDue("tiny")).thenReturn(List.of(dues));
        resolves(dues);
    }

    @AfterEach
    void detachLog() {
        jobLog.detachAppender(logged);
    }

    private List<String> messages() {
        return logged.list.stream().map(ILoggingEvent::getFormattedMessage).toList();
    }

    private MediaFile fileOfSize(long size) {
        MediaFile file = new MediaFile();
        file.setSizeBytes(size);
        return file;
    }

    @Test
    void filesAreMappedInTheOrderGivenAndEachMapIsStoredWithItsSize() {
        due(TAKEN, HEAT);
        when(files.findById(8L)).thenReturn(Optional.of(fileOfSize(2000L)));
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1000L)));
        when(maps.findByMediaFileIdAndModel(8L, "tiny")).thenReturn(Optional.empty());
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.empty());
        child();
        child();

        job.run();

        assertThat(started).containsExactly(
            List.of("nice", "-n", "19", "/py", "/speech_map.py", "--media", "/library/Taken.mkv", "--model-dir",
                "/models/tiny"),
            List.of("nice", "-n", "19", "/py", "/speech_map.py", "--media", "/library/Heat.mkv", "--model-dir",
                "/models/tiny"));
        verify(maps, atLeastOnce()).save(saved.capture());
        assertThat(saved.getAllValues()).extracting(SpeechMap::getMediaFileId).containsExactly(8L, 7L);
        SpeechMap taken = saved.getAllValues().get(0);
        assertThat(taken.getMediaFileId()).isEqualTo(8L);
        assertThat(taken.getModel()).isEqualTo("tiny");
        assertThat(taken.getSourceSize()).isEqualTo(2000L);
        assertThat(taken.getStretches()).isEqualTo(
            "[{\"start_ms\":0,\"end_ms\":1500,\"vad_p\":0.9,\"p_en\":0.1,\"no_speech_p\":0.02}]");
        assertThat(taken.getVersions()).isEqualTo("{\"faster_whisper\":\"1.2.1\"}");
        assertThat(taken.getSettings()).isEqualTo("{\"compute_type\":\"int8\"}");
        assertThat(taken.getMadeAt()).isEqualTo(START);
        assertThat(taken.getCpuSeconds()).isEqualTo(12.5);
        assertThat(taken.getWallSeconds()).isEqualTo(20.0);
        assertThat(saved.getAllValues().get(1).getMediaFileId()).isEqualTo(7L);
        assertThat(children).allSatisfy(c -> assertThat(c.closed).isTrue());
        assertThat(messages()).containsExactly("Speech map of file 8 made in 0 s", "Speech map of file 7 made in 0 s");
    }

    @Test
    void aResizedFileHasItsOldRowReplacedNotAddedTo() {
        SpeechMap old = new SpeechMap();
        old.setId(99L);
        old.setSourceSize(500L);
        due(HEAT);
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1000L)));
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.of(old));
        child();

        job.run();

        verify(maps).save(saved.capture());
        assertThat(saved.getValue()).isSameAs(old);
        assertThat(old.getId()).isEqualTo(99L);
        assertThat(old.getSourceSize()).isEqualTo(1000L);
    }

    @Test
    void aMapThatEndsAfterSeveralPollsReportsItsWallTime() {
        due(HEAT);
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1000L)));
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.empty());
        FakeChild slow = child();
        slow.pollsBeforeEnd = 4;

        job.run();

        assertThat(slow.waits).containsExactly(POLL, POLL, POLL, POLL, POLL);
        assertThat(messages()).containsExactly("Speech map of file 7 made in 120 s");
    }

    @Test
    void busyBeforeTheStartLeavesTheChildUnstarted() {
        when(maps.findDue("tiny")).thenReturn(List.of(HEAT));
        doThrow(new PlaybackGuard.Busy("a film is being transcoded")).when(guard).check();

        job.run();

        assertThat(started).isEmpty();
        verify(maps, never()).save(any());
        verifyNoInteractions(files);
        assertThat(messages()).containsExactly("Speech maps wait: a film is being transcoded");
    }

    @Test
    void busyWhileTheChildRunsStopsItKeepsNothingAndEndsTheRun() {
        when(maps.findDue("tiny")).thenReturn(List.of(HEAT, TAKEN));
        resolves(HEAT);
        doNothing().doNothing().doThrow(new PlaybackGuard.Busy("a film was played in the last 5 minutes"))
            .when(guard).check();
        FakeChild running = child();
        running.pollsBeforeEnd = 10;
        running.out = MAP;

        job.run();

        assertThat(started).hasSize(1);
        assertThat(running.destroyed).isTrue();
        assertThat(running.killed).isFalse();
        assertThat(running.waits).containsExactly(POLL, POLL, Duration.ofSeconds(10));
        assertThat(running.closed).isTrue();
        verify(maps, never()).save(any());
        verifyNoInteractions(files);
        assertThat(messages()).containsExactly("Speech maps wait: a film was played in the last 5 minutes");
    }

    @Test
    void aChildThatIgnoresTheRequestToStopIsKilledAfterTenSeconds() {
        due(HEAT);
        doNothing().doThrow(new PlaybackGuard.Busy("busy")).when(guard).check();
        FakeChild stubborn = child();
        stubborn.pollsBeforeEnd = 10;
        stubborn.ignoresTerm = true;

        job.run();

        assertThat(stubborn.destroyed).isTrue();
        assertThat(stubborn.killed).isTrue();
        assertThat(stubborn.closed).isTrue();
        verify(maps, never()).save(any());
    }

    @Test
    void aChildThatRunsForThreeHoursIsKilledAndNothingIsStored() {
        due(HEAT);
        FakeChild forever = child();
        forever.pollsBeforeEnd = Integer.MAX_VALUE;
        forever.ignoresTerm = true;

        job.run();

        assertThat(forever.waits).hasSize(360 + 1);
        assertThat(forever.destroyed).isTrue();
        assertThat(forever.killed).isTrue();
        assertThat(messages()).containsExactly(
            "Could not make the speech map of file 7: the map maker ran longer than 3 hours and was stopped");
        verify(maps, never()).save(any());
    }

    private static List<String> command(String file) {
        return List.of("nice", "-n", "19", "/py", "/speech_map.py", "--media", "/library/" + file, "--model-dir",
            "/models/tiny");
    }

    /** Heat fails at once at the start time, then a run is made after the given wait, with a child that succeeds. */
    private void failThenRunAfter(Duration wait) {
        due(HEAT);
        child().exit = 1;
        job.run();
        assertThat(started).containsExactly(command("Heat.mkv"));
        now = START.plus(wait);
        child();
        job.run();
    }

    private void theSecondRunStoresAMap() {
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1000L)));
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.empty());
    }

    @Test
    void aFailedFileIsStillHeldBackOneMillisecondBeforeSixHours() {
        failThenRunAfter(Duration.ofHours(6).minusMillis(1));

        assertThat(started).containsExactly(command("Heat.mkv"));
    }

    @Test
    void aFailedFileIsMappedAgainAtExactlySixHours() {
        theSecondRunStoresAMap();
        failThenRunAfter(Duration.ofHours(6));

        assertThat(started).containsExactly(command("Heat.mkv"), command("Heat.mkv"));
        verify(maps).save(saved.capture());
        assertThat(saved.getValue().getMediaFileId()).isEqualTo(7L);
    }

    @Test
    void aFailedFileIsMappedAgainOneMillisecondAfterSixHours() {
        theSecondRunStoresAMap();
        failThenRunAfter(Duration.ofHours(6).plusMillis(1));

        assertThat(started).containsExactly(command("Heat.mkv"), command("Heat.mkv"));
    }

    @Test
    void aFailedFileOfTheSameSizeStaysHeldBackAndAnotherSizeIsMappedAtOnce() {
        when(maps.findDue("tiny")).thenReturn(List.of(HEAT), List.of(HEAT),
            List.of(new DueFile(7L, "Heat.mkv", 1001L)));
        resolves(HEAT);
        child().exit = 1;
        child();
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1001L)));
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.empty());

        job.run();
        job.run();
        assertThat(started).containsExactly(command("Heat.mkv"));

        job.run();

        assertThat(started).containsExactly(command("Heat.mkv"), command("Heat.mkv"));
    }

    /** Runs the real job on a child that never ends; its first 5 s poll takes the given extra time. */
    private FakeChild neverEndingWithFirstPollTaking(Duration extra) {
        due(HEAT);
        FakeChild forever = child();
        forever.pollsBeforeEnd = Integer.MAX_VALUE;
        forever.extraOnFirstPoll = extra;
        SpeechMapJob real = new SpeechMapJob(maps, files, root, guard, command -> forever, clock, "/py", "/s", "/m");
        real.run();
        return forever;
    }

    private static final int POLLS_IN_THREE_HOURS = 3 * 3600 / 5;

    @Test
    void theRealJobDoesNotStopAChildOneMillisecondBeforeThreeHours() {
        FakeChild child = neverEndingWithFirstPollTaking(Duration.ofMillis(-1));

        assertThat(child.waits).hasSize(POLLS_IN_THREE_HOURS + 1 + 1);
        assertThat(child.waits.get(POLLS_IN_THREE_HOURS)).isEqualTo(Duration.ofSeconds(5));
        assertThat(child.waits.get(POLLS_IN_THREE_HOURS + 1)).isEqualTo(Duration.ofSeconds(10));
        assertThat(child.destroyed).isTrue();
    }

    @Test
    void theRealJobStopsAChildAtExactlyThreeHours() {
        FakeChild child = neverEndingWithFirstPollTaking(Duration.ZERO);

        assertThat(child.waits).hasSize(POLLS_IN_THREE_HOURS + 1);
        assertThat(child.waits.get(POLLS_IN_THREE_HOURS)).isEqualTo(Duration.ofSeconds(10));
        assertThat(child.destroyed).isTrue();
        assertThat(messages()).containsExactly(
            "Could not make the speech map of file 7: the map maker ran longer than 3 hours and was stopped");
    }

    @Test
    void theRealJobStopsAChildOneMillisecondAfterThreeHours() {
        FakeChild child = neverEndingWithFirstPollTaking(Duration.ofMillis(1));

        assertThat(child.waits).hasSize(POLLS_IN_THREE_HOURS + 1);
        assertThat(child.waits.get(POLLS_IN_THREE_HOURS)).isEqualTo(Duration.ofSeconds(10));
    }

    private FakeChild busyChildThatEndsAfterTerm(Duration exitsAfter) {
        due(HEAT);
        doNothing().doThrow(new PlaybackGuard.Busy("busy")).when(guard).check();
        FakeChild running = child();
        running.pollsBeforeEnd = 10;
        running.exitsAfterTerm = exitsAfter;
        SpeechMapJob defaults = new SpeechMapJob(maps, files, root, guard, command -> running, clock, "/py", "/s",
            "/m");
        defaults.run();
        return running;
    }

    @Test
    void aChildThatEndsJustInsideTheTenSecondGraceIsNotKilled() {
        FakeChild running = busyChildThatEndsAfterTerm(Duration.ofSeconds(10).minusMillis(1));

        assertThat(running.destroyed).isTrue();
        assertThat(running.killed).isFalse();
    }

    @Test
    void aChildThatEndsExactlyAtTheTenSecondGraceIsNotKilled() {
        FakeChild running = busyChildThatEndsAfterTerm(Duration.ofSeconds(10));

        assertThat(running.killed).isFalse();
    }

    @Test
    void aChildThatEndsJustAfterTheTenSecondGraceIsKilled() {
        FakeChild running = busyChildThatEndsAfterTerm(Duration.ofSeconds(10).plusMillis(1));

        assertThat(running.destroyed).isTrue();
        assertThat(running.killed).isTrue();
    }

    @Test
    void aFailedFileThatChangedSizeIsTriedAgainAtOnce() {
        when(maps.findDue("tiny")).thenReturn(List.of(HEAT), List.of(new DueFile(7L, "Heat.mkv", 1500L)));
        resolves(HEAT);
        FakeChild bad = child();
        bad.exit = 1;
        FakeChild good = child();
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1500L)));
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.empty());

        job.run();
        job.run();

        assertThat(started).hasSize(2);
        assertThat(good.closed).isTrue();
        verify(maps).save(saved.capture());
        assertThat(saved.getValue().getSourceSize()).isEqualTo(1500L);
    }

    @Test
    void aNonZeroExitStoresNothingAndLogsTheEndOfStandardError() {
        due(HEAT, TAKEN);
        FakeChild bad = child();
        bad.exit = 2;
        bad.err = "Traceback: no audio stream";
        FakeChild good = child();
        when(files.findById(8L)).thenReturn(Optional.of(fileOfSize(2000L)));
        when(maps.findByMediaFileIdAndModel(8L, "tiny")).thenReturn(Optional.empty());

        job.run();

        assertThat(messages().get(0)).isEqualTo(
            "Could not make the speech map of file 7: the map maker exited with 2: Traceback: no audio stream");
        verify(maps).save(saved.capture());
        assertThat(saved.getValue().getMediaFileId()).isEqualTo(8L);
        assertThat(good.closed).isTrue();
        assertThat(bad.closed).isTrue();
    }

    @Test
    void outputThatIsNotAGoodMapStoresNothing() {
        due(HEAT);
        FakeChild garbage = child();
        garbage.out = "not json";

        job.run();

        assertThat(messages()).containsExactly("Could not make the speech map of file 7: the output is not JSON");
        verify(maps, never()).save(any());
    }

    @Test
    void outputThatCannotBeReadStoresNothing() {
        due(HEAT);
        FakeChild unreadable = child();
        unreadable.outUnreadable = true;

        job.run();

        assertThat(messages()).containsExactly(
            "Could not make the speech map of file 7: the map maker's output could not be read: gone");
        verify(maps, never()).save(any());
    }

    @Test
    void aFileThatChangedSizeWhileMappedGetsNoMap() {
        due(HEAT);
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1001L)));
        child();

        job.run();

        assertThat(messages()).containsExactly(
            "Speech map of file 7 not stored: the file changed or went while it was mapped");
        verify(maps, never()).save(any());
    }

    @Test
    void aFileDeletedWhileMappedGetsNoMap() {
        due(HEAT);
        when(files.findById(7L)).thenReturn(Optional.empty());
        child();

        job.run();

        verify(maps, never()).save(any());
    }

    @Test
    void aFileThatCannotBeFoundOnDiskFailsWithoutStartingAChild() {
        when(maps.findDue("tiny")).thenReturn(List.of(new DueFile(9L, "Gone.mkv", 5L)));
        when(root.resolveFile("Gone.mkv")).thenReturn(Optional.empty());

        job.run();

        assertThat(started).isEmpty();
        assertThat(messages()).containsExactly(
            "Could not make the speech map of file 9: the film file cannot be found");
    }

    @Test
    void aChildThatCannotBeStartedFailsTheFile() {
        due(HEAT);
        SpeechMapLauncher broken = command -> {
            throw new IOException("no such program");
        };
        SpeechMapJob brokenJob = new SpeechMapJob(maps, files, root, guard, broken, clock, "/py", "/s", "/m", POLL,
            Duration.ofHours(3), Duration.ofSeconds(10));

        brokenJob.run();

        assertThat(messages()).containsExactly(
            "Could not make the speech map of file 7: the map maker could not be started: no such program");
    }

    @Test
    void aStoppedThreadKillsTheChildAndEndsTheRunAsABusyOne() {
        due(HEAT);
        FakeChild stopped = child();
        stopped.interrupts = true;

        job.run();

        assertThat(stopped.killed).isTrue();
        assertThat(stopped.closed).isTrue();
        assertThat(Thread.interrupted()).isTrue();
        assertThat(messages()).containsExactly("Speech maps wait: the run was interrupted");
    }

    @Test
    void aRunThatStartsWhileAnotherIsGoingDoesNothing() {
        due(HEAT);
        FakeChild only = child();
        only.pollsBeforeEnd = 1;
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1000L)));
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.empty());
        doNothing().doAnswer(invocation -> {
            job.run();
            return null;
        }).when(guard).check();

        job.run();

        assertThat(started).hasSize(1);
    }

    @Test
    void aGuardThatFailsForAnyOtherReasonStillLeavesNoChildRunning() {
        due(HEAT);
        doNothing().doThrow(new IllegalStateException("pool closed")).when(guard).check();
        FakeChild running = child();
        running.pollsBeforeEnd = 10;

        job.run();

        assertThat(running.killed).isTrue();
        assertThat(running.closed).isTrue();
        assertThat(messages()).containsExactly(
            "Could not make the speech map of file 7: IllegalStateException: pool closed");
    }

    @Test
    void aFileWhoseMapCannotBeSavedIsBackedOffAndTheNextFileIsStillMapped() {
        due(HEAT, TAKEN);
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1000L)));
        when(files.findById(8L)).thenReturn(Optional.of(fileOfSize(2000L)));
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.empty());
        when(maps.findByMediaFileIdAndModel(8L, "tiny")).thenReturn(Optional.empty());
        when(maps.save(any())).thenThrow(new IllegalStateException("file deleted")).thenReturn(new SpeechMap());
        child();
        child();
        child();

        job.run();
        job.run();

        assertThat(started).hasSize(3);
        assertThat(started.get(2)).contains("/library/Taken.mkv");
        verify(maps, atLeastOnce()).save(saved.capture());
        assertThat(saved.getAllValues()).extracting(SpeechMap::getMediaFileId).containsExactly(7L, 8L, 8L);
        assertThat(messages()).contains("Could not make the speech map of file 7: IllegalStateException: file deleted");
    }

    @Test
    void theRealJobPollsEveryFiveSecondsAndLeavesTheChildTenSecondsToStop() {
        due(HEAT);
        doNothing().doNothing().doThrow(new PlaybackGuard.Busy("busy")).when(guard).check();
        FakeChild running = child();
        running.pollsBeforeEnd = 10;
        SpeechMapLauncher fake = command -> running;
        SpeechMapJob defaults = new SpeechMapJob(maps, files, root, guard, fake, clock, "/py", "/s", "/m");

        defaults.run();

        assertThat(running.waits).containsExactly(Duration.ofSeconds(5), Duration.ofSeconds(5),
            Duration.ofSeconds(10));
    }

    @Test
    void aRunThatCannotListItsFilesLogsAnErrorAndCanRunAgain() {
        when(maps.findDue("tiny")).thenThrow(new IllegalStateException("database down"))
            .thenReturn(List.of(HEAT));
        resolves(HEAT);
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1000L)));
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.empty());
        child();

        job.run();
        job.run();

        assertThat(logged.list.get(0).getFormattedMessage()).isEqualTo("Speech map run failed");
        verify(maps).save(saved.capture());
        assertThat(saved.getValue().getMediaFileId()).isEqualTo(7L);
    }

    @Test
    void aRealChildThatWritesALotAndAMapIsReadWithoutBlocking(@TempDir Path dir) throws IOException {
        Path maker = script(dir, "maker.sh", "head -c 3000000 /dev/zero >&2\n"
            + "printf '{\"model\":\"tiny\",\"stretches\":[{\"start_ms\":1,\"end_ms\":2}]}'\n");
        due(HEAT);
        when(files.findById(7L)).thenReturn(Optional.of(fileOfSize(1000L)));
        when(maps.findByMediaFileIdAndModel(7L, "tiny")).thenReturn(Optional.empty());
        SpeechMapJob real = new SpeechMapJob(maps, files, root, guard, advancing(Duration.ofHours(1)),
            clock, maker.toString(), "unused", "/m", Duration.ofSeconds(5), Duration.ofHours(10),
            Duration.ofSeconds(5));

        real.run();

        verify(maps).save(saved.capture());
        assertThat(saved.getValue().getStretches()).isEqualTo("[{\"start_ms\":1,\"end_ms\":2}]");
    }

    @Test
    void aRealChildThatRunsTooLongIsKilledAndNothingIsStored(@TempDir Path dir) throws IOException {
        Path maker = script(dir, "slow.sh", "exec sleep 60\n");
        due(HEAT);
        SpeechMapJob real = new SpeechMapJob(maps, files, root, guard, advancing(Duration.ofHours(1)),
            clock, maker.toString(), "unused", "/m", Duration.ofMillis(50), Duration.ofHours(3),
            Duration.ofSeconds(5));

        real.run();

        assertThat(messages()).containsExactly(
            "Could not make the speech map of file 7: the map maker ran longer than 3 hours and was stopped");
        verify(maps, never()).save(any());
    }

    /** The real launcher whose children's waits also move the test clock on, so no real clock is read. */
    private SpeechMapLauncher advancing(Duration step) {
        SpeechMapLauncher real = new ProcessSpeechMapLauncher();
        return command -> {
            SpeechMapLauncher.Running child = real.start(command);
            return new SpeechMapLauncher.Running() {
                @Override
                public boolean waitFor(Duration limit) throws InterruptedException {
                    boolean ended = child.waitFor(limit);
                    if (!ended) {
                        now = now.plus(step);
                    }
                    return ended;
                }

                @Override
                public int exitValue() {
                    return child.exitValue();
                }

                @Override
                public String stdout() throws IOException {
                    return child.stdout();
                }

                @Override
                public String stderrTail() throws IOException {
                    return child.stderrTail();
                }

                @Override
                public boolean isAlive() {
                    return child.isAlive();
                }

                @Override
                public void destroy() {
                    child.destroy();
                }

                @Override
                public void destroyForcibly() {
                    child.destroyForcibly();
                }

                @Override
                public void close() {
                    child.close();
                }
            };
        };
    }

    private static Path script(Path dir, String name, String body) throws IOException {
        Path file = dir.resolve(name);
        Files.writeString(file, "#!/bin/sh\n" + body);
        assertThat(file.toFile().setExecutable(true)).isTrue();
        return file;
    }
}
