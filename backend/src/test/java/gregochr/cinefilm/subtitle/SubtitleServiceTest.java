package gregochr.cinefilm.subtitle;

import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.config.ServiceUnavailableException;
import gregochr.cinefilm.film.SubtitleStream;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaFileRepository;
import gregochr.cinefilm.library.CommandRunner;
import gregochr.cinefilm.library.LibraryRoot;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

class SubtitleServiceTest {

    private static final long FILE_ID = 7L;
    private static final Duration TIMEOUT = SubtitleService.TIMEOUT;
    private static final String VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n";
    private static final Duration LONG = Duration.ofSeconds(30);

    /** Counts the requests that came to wait for another's extraction. */
    private static class Watched extends SubtitleService {
        final CountDownLatch waiting;
        /** Set to have the next waiter give up at once, leaving the others their full wait. */
        final AtomicBoolean nextGivesUp = new AtomicBoolean();

        Watched(SubtitleServiceTest test, int waiters, Duration acquire, Duration shared) {
            super(test.files, new LibraryRoot(test.library.toString()), test.runner,
                new TransactionTemplate(mock(PlatformTransactionManager.class)), "ffmpeg", test.cache.toString(),
                acquire, shared);
            waiting = new CountDownLatch(waiters);
        }

        @Override
        Duration sharedTimeout() {
            return nextGivesUp.compareAndSet(true, false) ? Duration.ZERO : super.sharedTimeout();
        }

        @Override
        Path await(CompletableFuture<Path> extraction) {
            waiting.countDown();
            return super.await(extraction);
        }
    }

    /** ffmpeg runs that stay inside until the gate opens. */
    private final CountDownLatch gate = new CountDownLatch(1);
    private final AtomicInteger inside = new AtomicInteger();
    private final AtomicInteger most = new AtomicInteger();

    @TempDir
    Path base;

    private Path library;
    private Path cache;
    private Path video;
    private MediaFileRepository files;
    private CommandRunner runner;
    private SubtitleService service;
    private MediaFile mediaFile;

    @BeforeEach
    void setUp() throws IOException {
        library = Files.createDirectory(base.resolve("library"));
        cache = base.resolve("cache");
        video = Files.writeString(library.resolve("Heat.m4v"), "0123456789");
        files = mock(MediaFileRepository.class);
        runner = mock(CommandRunner.class);
        service = new SubtitleService(files, new LibraryRoot(library.toString()), runner,
            new TransactionTemplate(mock(PlatformTransactionManager.class)), "ffmpeg", cache.toString());
        mediaFile = file(edition(film(1L, "Heat", 1995, NOW), 2L, "Original", 100, null), "Heat.m4v");
        mediaFile.setId(FILE_ID);
        mediaFile.setSizeBytes(10L);
        mediaFile.setModifiedAt(Instant.ofEpochMilli(1_700_000_000_123L));
        mediaFile.getSubtitleStreams().get(0).setIndex(3);
        when(files.findById(FILE_ID)).thenReturn(Optional.of(mediaFile));
    }

    /**
     * The command for stream 3 of the Heat file. Everything is checked except the last element, the temporary output
     * file, whose name is random.
     */
    private List<String> ffmpegCommand() throws IOException {
        List<String> expected = List.of("ffmpeg", "-v", "error", "-nostdin", "-y", "-i", video.toRealPath().toString(),
            "-map", "0:3", "-f", "webvtt");
        return argThat(command -> command.size() == expected.size() + 1
            && command.subList(0, expected.size()).equals(expected));
    }

    private void ffmpegWrites(String content) throws IOException {
        when(runner.run(ffmpegCommand(), eq(TIMEOUT))).thenAnswer(invocation -> {
            List<String> command = invocation.getArgument(0);
            Files.writeString(Path.of(command.get(command.size() - 1)), content);
            return new CommandRunner.Result(0, "", false);
        });
    }

    @Test
    void theCommandIsAnArgumentListWithEachPathAsOneElementAndAnIntegerStreamNumber() {
        assertThat(SubtitleService.command("/usr/bin/ffmpeg", Path.of("/media/a; rm -rf ~.m4v"), 3,
            Path.of("/cache/out.tmp"))).containsExactly("/usr/bin/ffmpeg", "-v", "error", "-nostdin", "-y", "-i",
                "/media/a; rm -rf ~.m4v", "-map", "0:3", "-f", "webvtt", "/cache/out.tmp");
    }

    @Test
    void extractsTheStreamToWebVttOnFirstRequestAndReturnsTheCachedFile() throws IOException {
        ffmpegWrites(VTT);

        Path vtt = service.vtt(FILE_ID, 3);

        assertThat(vtt).hasContent(VTT);
        assertThat(vtt.getParent()).isEqualTo(cache.toAbsolutePath().resolve("subtitles"));
        assertThat(vtt.getFileName().toString()).isEqualTo("7-3-10-1700000000123.vtt");
        ArgumentCaptor<List<String>> command = ArgumentCaptor.captor();
        verify(runner).run(command.capture(), eq(TIMEOUT));
        assertThat(command.getValue().subList(0, 9)).containsExactly("ffmpeg", "-v", "error", "-nostdin", "-y", "-i",
            video.toRealPath().toString(), "-map", "0:3");
        assertThat(SubtitleService.TIMEOUT.toSeconds()).isEqualTo(60);
    }

    @Test
    void aSecondRequestIsServedFromTheCacheWithoutRunningFfmpeg() throws IOException {
        ffmpegWrites(VTT);

        Path first = service.vtt(FILE_ID, 3);
        Path second = service.vtt(FILE_ID, 3);

        assertThat(second).isEqualTo(first);
        verify(runner, times(1)).run(ffmpegCommand(), eq(TIMEOUT));
    }

    @Test
    void aChangedFileIsExtractedAgainBecauseItsSizeAndTimeAreInTheCacheName() throws IOException {
        ffmpegWrites(VTT);
        service.vtt(FILE_ID, 3);
        mediaFile.setSizeBytes(11L);

        Path again = service.vtt(FILE_ID, 3);

        assertThat(again.getFileName().toString()).isEqualTo("7-3-11-1700000000123.vtt");
        verify(runner, times(2)).run(ffmpegCommand(), eq(TIMEOUT));
    }

    @Test
    void aFileWithNoRecordedSizeOrTimeStillGetsACacheName() throws IOException {
        mediaFile.setSizeBytes(null);
        mediaFile.setModifiedAt(null);
        ffmpegWrites(VTT);

        assertThat(service.vtt(FILE_ID, 3).getFileName().toString()).isEqualTo("7-3-0-0.vtt");
    }

    @Test
    void noTemporaryFileIsLeftBehind() throws IOException {
        ffmpegWrites(VTT);

        Path vtt = service.vtt(FILE_ID, 3);

        try (var listing = Files.list(vtt.getParent())) {
            assertThat(listing.map(p -> p.getFileName().toString())).containsExactly(vtt.getFileName().toString());
        }
    }

    @Test
    void anUnknownMediaFileIsNotFoundAndNeverRunsFfmpeg() throws IOException {
        assertThatThrownBy(() -> service.vtt(99L, 3)).isInstanceOf(NotFoundException.class)
            .hasMessage("No such media file");
        verifyNoInteractions(runner);
    }

    @Test
    void aStreamIndexThatIsNotInTheDatabaseIsNotFoundEvenIfTheFileHasIt() throws IOException {
        assertThatThrownBy(() -> service.vtt(FILE_ID, 4)).isInstanceOf(NotFoundException.class)
            .hasMessage("No such subtitle stream");
        assertThatThrownBy(() -> service.vtt(FILE_ID, -1)).isInstanceOf(NotFoundException.class)
            .hasMessage("No such subtitle stream");
        verifyNoInteractions(runner);
    }

    @Test
    void aSourceThatHasGoneFromDiskIsNotFound() throws IOException {
        Files.delete(video);

        assertThatThrownBy(() -> service.vtt(FILE_ID, 3)).isInstanceOf(NotFoundException.class)
            .hasMessage("Media file is not available");
        verifyNoInteractions(runner);
    }

    @Test
    void aSourcePathThatEscapesTheLibraryRootIsNeverPassedToFfmpeg() throws IOException {
        Files.writeString(base.resolve("secret.m4v"), "secret");
        mediaFile.setPath("../secret.m4v");

        assertThatThrownBy(() -> service.vtt(FILE_ID, 3)).isInstanceOf(NotFoundException.class)
            .hasMessage("Media file is not available");
        verifyNoInteractions(runner);
    }

    @Test
    void aFailedExtractionIsNotFoundAndNothingIsCached() throws IOException {
        when(runner.run(ffmpegCommand(), eq(TIMEOUT))).thenReturn(new CommandRunner.Result(1, "", false));

        assertThatThrownBy(() -> service.vtt(FILE_ID, 3)).isInstanceOf(NotFoundException.class)
            .hasMessage("Subtitles could not be extracted");
        try (var listing = Files.list(cache.resolve("subtitles"))) {
            assertThat(listing).isEmpty();
        }
    }

    @Test
    void aFailedFfmpegThatLeftAPartialFileBehindIsStillNotFoundAndNothingIsCached() throws IOException {
        when(runner.run(ffmpegCommand(), eq(TIMEOUT))).thenAnswer(invocation -> {
            List<String> command = invocation.getArgument(0);
            Files.writeString(Path.of(command.get(command.size() - 1)), "WEBVTT\n\npartial");
            return new CommandRunner.Result(1, "", false);
        });

        assertThatThrownBy(() -> service.vtt(FILE_ID, 3)).isInstanceOf(NotFoundException.class)
            .hasMessage("Subtitles could not be extracted");
        try (var listing = Files.list(cache.resolve("subtitles"))) {
            assertThat(listing).isEmpty();
        }
    }

    @Test
    void aTimedOutExtractionIsNotFound() throws IOException {
        when(runner.run(ffmpegCommand(), eq(TIMEOUT))).thenReturn(new CommandRunner.Result(-1, "", true));

        assertThatThrownBy(() -> service.vtt(FILE_ID, 3)).isInstanceOf(NotFoundException.class)
            .hasMessage("Subtitles could not be extracted");
    }

    @Test
    void aSuccessfulExitThatWroteNothingIsNotFound() throws IOException {
        when(runner.run(ffmpegCommand(), eq(TIMEOUT))).thenReturn(new CommandRunner.Result(0, "", false));

        assertThatThrownBy(() -> service.vtt(FILE_ID, 3)).isInstanceOf(NotFoundException.class)
            .hasMessage("Subtitles could not be extracted");
    }

    @Test
    void ffmpegNotBeingInstalledIsNotFound() throws IOException {
        when(runner.run(ffmpegCommand(), eq(TIMEOUT))).thenThrow(new IOException("Cannot run program \"ffmpeg\""));

        assertThatThrownBy(() -> service.vtt(FILE_ID, 3)).isInstanceOf(NotFoundException.class)
            .hasMessage("Subtitles could not be extracted");
    }

    @Test
    void aCacheFolderThatCannotBeCreatedIsNotFound() throws IOException {
        Files.writeString(cache, "a file where the cache folder should be");

        assertThatThrownBy(() -> service.vtt(FILE_ID, 3)).isInstanceOf(NotFoundException.class)
            .hasMessage("Subtitles could not be extracted");
    }

    private static void open(CountDownLatch latch) throws InterruptedException {
        assertThat(latch.await(20, TimeUnit.SECONDS)).isTrue();
    }

    private CountDownLatch ffmpegHolds(int expected, int exit) throws IOException {
        CountDownLatch entered = new CountDownLatch(expected);
        doAnswer(invocation -> {
            List<String> command = invocation.getArgument(0);
            most.accumulateAndGet(inside.incrementAndGet(), Math::max);
            entered.countDown();
            open(gate);
            Files.writeString(Path.of(command.get(command.size() - 1)), VTT);
            inside.decrementAndGet();
            return new CommandRunner.Result(exit, "", false);
        }).when(runner).run(any(), eq(TIMEOUT));
        return entered;
    }

    /** Lets the file have subtitle streams 3, 4, 5 and so on, so that each request has its own cache file. */
    private void streams(int count) {
        SubtitleStream first = mediaFile.getSubtitleStreams().get(0);
        for (int i = 1; i < count; i++) {
            SubtitleStream next = new SubtitleStream();
            next.setIndex(first.getIndex() + i);
            mediaFile.getSubtitleStreams().add(next);
        }
    }

    @Test
    void theLimitsAreTwoAtOnceAndAWaitLongerThanOneExtraction() {
        assertThat(SubtitleService.MAX_CONCURRENT).isEqualTo(2);
        assertThat(SubtitleService.ACQUIRE_TIMEOUT).isEqualTo(Duration.ofSeconds(70))
            .isGreaterThan(SubtitleService.TIMEOUT);
    }

    @Test
    void requestsForTheSameFileWhileItIsBeingExtractedShareOneRun() throws Exception {
        CountDownLatch entered = ffmpegHolds(1, 0);
        Watched watched = new Watched(this, 2, LONG, LONG);
        try (ExecutorService pool = Executors.newFixedThreadPool(3)) {
            Future<Path> first = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(entered);
            Future<Path> second = pool.submit(() -> watched.vtt(FILE_ID, 3));
            Future<Path> third = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(watched.waiting);
            gate.countDown();

            assertThat(second.get(20, TimeUnit.SECONDS)).isEqualTo(first.get(20, TimeUnit.SECONDS));
            assertThat(third.get(20, TimeUnit.SECONDS)).hasContent(VTT);
        }
        verify(runner, times(1)).run(ffmpegCommand(), eq(TIMEOUT));
    }

    @Test
    void theyShareItsFailureAndALaterRequestTriesAgain() throws Exception {
        CountDownLatch entered = ffmpegHolds(1, 1);
        Watched watched = new Watched(this, 1, LONG, LONG);
        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            Future<Path> first = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(entered);
            Future<Path> second = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(watched.waiting);
            gate.countDown();

            for (Future<Path> request : List.of(first, second)) {
                assertThat(request).failsWithin(Duration.ofSeconds(20)).withThrowableThat()
                    .withCauseInstanceOf(NotFoundException.class)
                    .withMessageContaining("Subtitles could not be extracted");
            }
        }
        ffmpegWrites(VTT);
        assertThat(watched.vtt(FILE_ID, 3)).hasContent(VTT);
    }

    @Test
    void anUnexpectedFailureReachesTheWaiterAndClearsTheWay() throws Exception {
        CountDownLatch entered = new CountDownLatch(1);
        when(runner.run(any(), eq(TIMEOUT))).thenAnswer(invocation -> {
            entered.countDown();
            open(gate);
            throw new IllegalStateException("boom");
        });
        Watched watched = new Watched(this, 1, LONG, LONG);
        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            Future<Path> first = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(entered);
            Future<Path> second = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(watched.waiting);
            gate.countDown();

            for (Future<Path> request : List.of(first, second)) {
                assertThat(request).failsWithin(Duration.ofSeconds(20)).withThrowableThat()
                    .withCauseInstanceOf(IllegalStateException.class);
            }
        }
        // A new run, not the old failure held for ever.
        assertThatThrownBy(() -> watched.vtt(FILE_ID, 3)).isInstanceOf(IllegalStateException.class);
        verify(runner, times(2)).run(ffmpegCommand(), eq(TIMEOUT));
    }

    @Test
    void anErrorStillLetsTheWaiterGo() throws Exception {
        CountDownLatch entered = new CountDownLatch(1);
        when(runner.run(any(), eq(TIMEOUT))).thenAnswer(invocation -> {
            entered.countDown();
            open(gate);
            throw new StackOverflowError("boom");
        });
        Watched watched = new Watched(this, 1, LONG, LONG);
        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            Future<Path> first = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(entered);
            Future<Path> second = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(watched.waiting);
            gate.countDown();

            assertThat(first).failsWithin(Duration.ofSeconds(20)).withThrowableThat()
                .withCauseInstanceOf(StackOverflowError.class);
            assertThat(second).failsWithin(Duration.ofSeconds(20)).withThrowableThat()
                .withCauseInstanceOf(NotFoundException.class);
        }
    }

    @Test
    void atMostTwoExtractionsRunAtOnceAndTheThirdWaitsItsTurn() throws Exception {
        streams(3);
        CountDownLatch entered = ffmpegHolds(2, 0);
        Watched watched = new Watched(this, 0, LONG, LONG);
        try (ExecutorService pool = Executors.newFixedThreadPool(3)) {
            List<Future<Path>> requests = new ArrayList<>();
            requests.add(pool.submit(() -> watched.vtt(FILE_ID, 3)));
            requests.add(pool.submit(() -> watched.vtt(FILE_ID, 4)));
            open(entered);
            requests.add(pool.submit(() -> watched.vtt(FILE_ID, 5)));
            untilQueued(watched);
            assertThat(inside).hasValue(2);
            gate.countDown();

            for (Future<Path> request : requests) {
                assertThat(request.get(20, TimeUnit.SECONDS)).hasContent(VTT);
            }
        }
        assertThat(most).hasValue(2);
    }

    private static void untilQueued(SubtitleService watched) {
        long deadline = System.nanoTime() + LONG.toNanos();
        while (watched.waitingForSlot() == 0) {
            assertThat(System.nanoTime()).isLessThan(deadline);
            Thread.onSpinWait();
        }
    }

    @Test
    void withNoSlotInTimeARequestIsToldToTryLaterButACachedFileNeedsNone() throws Exception {
        streams(4);
        ffmpegWrites(VTT);
        Watched watched = new Watched(this, 0, Duration.ZERO, LONG);
        Path cached = watched.vtt(FILE_ID, 3);
        CountDownLatch entered = ffmpegHolds(2, 0);
        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            Future<Path> one = pool.submit(() -> watched.vtt(FILE_ID, 4));
            Future<Path> two = pool.submit(() -> watched.vtt(FILE_ID, 5));
            open(entered);

            assertThatThrownBy(() -> watched.vtt(FILE_ID, 6)).isInstanceOf(ServiceUnavailableException.class)
                .hasMessage("Subtitles are not available right now");
            assertThat(watched.vtt(FILE_ID, 3)).isEqualTo(cached);
            gate.countDown();
            one.get(20, TimeUnit.SECONDS);
            two.get(20, TimeUnit.SECONDS);
        }
        // The refused one was forgotten, and tries again now that there is room.
        assertThat(watched.vtt(FILE_ID, 6)).hasContent(VTT);
    }

    @Test
    void anInterruptWhileWaitingForASlotKeepsTheFlagAndForgetsTheRequest() throws Exception {
        ffmpegWrites(VTT);
        Thread.currentThread().interrupt();

        assertThatThrownBy(() -> service.vtt(FILE_ID, 3)).isInstanceOf(ServiceUnavailableException.class);

        assertThat(Thread.interrupted()).isTrue();
        assertThat(service.vtt(FILE_ID, 3)).hasContent(VTT);
    }

    @Test
    void oneWaitersInterruptDoesNotDisturbTheOthers() throws Exception {
        CountDownLatch entered = ffmpegHolds(1, 0);
        Watched watched = new Watched(this, 2, LONG, LONG);
        try (ExecutorService pool = Executors.newFixedThreadPool(3)) {
            Future<Path> first = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(entered);
            Future<Boolean> interrupted = pool.submit(() -> {
                Thread.currentThread().interrupt();
                assertThatThrownBy(() -> watched.vtt(FILE_ID, 3)).isInstanceOf(ServiceUnavailableException.class);
                return Thread.interrupted();
            });
            assertThat(interrupted.get(20, TimeUnit.SECONDS)).isTrue();
            Future<Path> patient = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(watched.waiting);
            gate.countDown();

            assertThat(patient.get(20, TimeUnit.SECONDS)).isEqualTo(first.get(20, TimeUnit.SECONDS));
        }
        verify(runner, times(1)).run(ffmpegCommand(), eq(TIMEOUT));
    }

    @Test
    void aWaiterGivesUpRatherThanHangForEver() throws Exception {
        CountDownLatch entered = ffmpegHolds(1, 0);
        Watched watched = new Watched(this, 1, LONG, Duration.ZERO);
        try (ExecutorService pool = Executors.newSingleThreadExecutor()) {
            Future<Path> first = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(entered);

            assertThatThrownBy(() -> watched.vtt(FILE_ID, 3)).isInstanceOf(ServiceUnavailableException.class)
                .hasMessage("Subtitles are not available right now");
            gate.countDown();
            assertThat(first.get(20, TimeUnit.SECONDS)).hasContent(VTT);
        }
    }

    @Test
    void aFileThatAppearedSinceTheFirstLookIsNotExtractedAgain() throws Exception {
        ffmpegWrites(VTT);
        Path written = service.vtt(FILE_ID, 3);
        AtomicInteger looks = new AtomicInteger();
        Watched watched = new Watched(this, 0, LONG, LONG) {
            @Override
            boolean isCached(Path cached) {
                return looks.incrementAndGet() > 1 && super.isCached(cached);
            }
        };

        assertThat(watched.vtt(FILE_ID, 3)).isEqualTo(written);

        assertThat(looks).hasValue(2);
        verify(runner, times(1)).run(ffmpegCommand(), eq(TIMEOUT));
    }

    @Test
    void aFailedExtractionGivesItsSlotBack() throws IOException {
        Watched watched = new Watched(this, 0, Duration.ZERO, LONG);
        when(runner.run(ffmpegCommand(), eq(TIMEOUT))).thenReturn(new CommandRunner.Result(1, "", false));
        for (int i = 0; i < SubtitleService.MAX_CONCURRENT; i++) {
            assertThatThrownBy(() -> watched.vtt(FILE_ID, 3)).isInstanceOf(NotFoundException.class);
        }
        reset(runner);
        ffmpegWrites(VTT);

        assertThat(watched.vtt(FILE_ID, 3)).hasContent(VTT);
    }

    @Test
    void theServiceAsBuiltInProductionWaitsLongEnoughAndInTurn() {
        assertThat(service.acquireTimeout()).isEqualTo(SubtitleService.ACQUIRE_TIMEOUT);
        assertThat(service.sharedTimeout())
            .isGreaterThan(SubtitleService.ACQUIRE_TIMEOUT.plus(SubtitleService.TIMEOUT));
        assertThat(service.firstComeFirstServed()).isTrue();
    }

    @Test
    void oneWaiterGivingUpLeavesAnotherWaitingForTheResult() throws Exception {
        CountDownLatch entered = ffmpegHolds(1, 0);
        Watched watched = new Watched(this, 1, LONG, LONG);
        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            Future<Path> first = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(entered);
            Future<Path> patient = pool.submit(() -> watched.vtt(FILE_ID, 3));
            open(watched.waiting);
            watched.nextGivesUp.set(true);

            assertThatThrownBy(() -> watched.vtt(FILE_ID, 3)).isInstanceOf(ServiceUnavailableException.class);
            assertThat(patient).isNotDone();
            gate.countDown();

            assertThat(patient.get(20, TimeUnit.SECONDS)).isEqualTo(first.get(20, TimeUnit.SECONDS));
        }
    }
}
