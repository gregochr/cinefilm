package gregochr.cinefilm.subtitle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import gregochr.cinefilm.subtitle.DriftCheckService.Outcome;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.LoggerFactory;

/** The drift job: when it runs, what it asks the service for, and when it asks for the retime. */
@ExtendWith(MockitoExtension.class)
class DriftCheckJobTest {

    @Mock
    private DriftCheckService service;
    @Mock
    private SubtitleRetimeJob retimeJob;

    private final List<Runnable> queued = new ArrayList<>();
    private final List<Duration> pauses = new ArrayList<>();
    private final Executor executor = queued::add;
    private final Logger jobLog = (Logger) LoggerFactory.getLogger(DriftCheckJob.class);
    private final ListAppender<ILoggingEvent> logged = new ListAppender<>();

    @BeforeEach
    void attachLog() {
        logged.start();
        jobLog.addAppender(logged);
    }

    @AfterEach
    void detachLog() {
        jobLog.detachAppender(logged);
    }

    private List<String> messages() {
        return logged.list.stream().map(ILoggingEvent::getFormattedMessage).toList();
    }

    private DriftCheckJob job(String setting) {
        return job(setting, executor);
    }

    private DriftCheckJob job(String setting, Executor on) {
        return new DriftCheckJob(service, retimeJob, new BusyRetry(pauses::add), on, setting);
    }

    @Test
    void withTheSettingOffNothingIsStartedOrAsked() {
        assertThat(job("off").start()).isFalse();
        assertThat(job("sometimes").start()).isFalse();
        assertThat(job(null).start()).isFalse();

        assertThat(queued).isEmpty();
        verifyNoInteractions(service, retimeJob);
    }

    @Test
    void startingQueuesOneRunAtATimeAndAFinishedRunAllowsTheNext() {
        when(service.candidateIds()).thenReturn(List.of());
        DriftCheckJob report = job("report");

        assertThat(report.start()).isTrue();
        assertThat(report.start()).isFalse();
        queued.remove(0).run();
        assertThat(report.start()).isTrue();
    }

    @Test
    void aRefusedRunFreesTheJobAndTheErrorReachesTheCaller() {
        Executor refusing = task -> {
            throw new IllegalStateException("full");
        };
        DriftCheckJob report = job("report", refusing);

        assertThatThrownBy(report::start).isInstanceOf(IllegalStateException.class).hasMessage("full");
        assertThatThrownBy(report::start).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void aRunVisitsEveryCandidateCountsWhatHappenedAndLogsOneLine() {
        when(service.candidateIds()).thenReturn(List.of(1L, 2L, 3L, 4L, 5L, 6L));
        when(service.check(1L)).thenReturn(Outcome.MEASURED);
        when(service.check(2L)).thenReturn(Outcome.REUSED);
        when(service.check(3L)).thenReturn(Outcome.FLAGGED);
        when(service.check(4L)).thenReturn(Outcome.CLEARED);
        when(service.check(5L)).thenReturn(Outcome.SKIPPED);
        when(service.check(6L)).thenThrow(new IllegalStateException("boom"));

        job("report").run();

        assertThat(messages()).containsExactly("Could not check download 6 for drift: IllegalStateException",
            "Drift check (REPORT) finished: 1 measured, 1 reused, 1 flagged, 1 cleared, 1 skipped, "
                + "0 left for the next run (library busy), 1 failed");
        verifyNoInteractions(retimeJob);
    }

    @Test
    void underAutoARunThatFlaggedSomethingStartsTheRetime() {
        when(service.candidateIds()).thenReturn(List.of(1L, 2L));
        when(service.check(1L)).thenReturn(Outcome.SKIPPED);
        when(service.check(2L)).thenReturn(Outcome.FLAGGED);

        job("auto").run();

        verify(retimeJob).start();
        verifyNoMoreInteractions(retimeJob);
    }

    @Test
    void underAutoARunThatFlaggedNothingDoesNotStartTheRetime() {
        when(service.candidateIds()).thenReturn(List.of(1L));
        when(service.check(1L)).thenReturn(Outcome.CLEARED);

        job("auto").run();

        verifyNoInteractions(retimeJob);
    }

    @Test
    void aBusyLibraryIsTriedAgainThenStopsTheRunLeavingTheRestForTheNextOne() {
        when(service.candidateIds()).thenReturn(List.of(1L, 2L, 3L));
        when(service.check(1L)).thenReturn(Outcome.BUSY, Outcome.BUSY, Outcome.BUSY, Outcome.BUSY);

        job("report").run();

        assertThat(pauses).containsExactly(Duration.ofSeconds(5), Duration.ofSeconds(10), Duration.ofSeconds(20));
        assertThat(messages()).contains("Drift check stops: the library is busy",
            "Drift check (REPORT) finished: 0 measured, 0 reused, 0 flagged, 0 cleared, 0 skipped, "
                + "1 left for the next run (library busy), 0 failed");
    }

    @Test
    void aBusyLibraryThatFreesUpIsVisitedAgain() {
        when(service.candidateIds()).thenReturn(List.of(1L));
        when(service.check(1L)).thenReturn(Outcome.BUSY, Outcome.MEASURED);

        job("report").run();

        assertThat(messages()).containsExactly("Drift check (REPORT) finished: 1 measured, 0 reused, 0 flagged, "
            + "0 cleared, 0 skipped, 0 left for the next run (library busy), 0 failed");
    }

    @Test
    void aFailureToListTheCandidatesIsLoggedAndCountedAndNothingThrows() {
        when(service.candidateIds()).thenThrow(new IllegalStateException("db down"));

        job("report").run();

        assertThat(messages()).hasSize(2);
        assertThat(messages().get(1)).endsWith("0 left for the next run (library busy), 1 failed");
    }
}
