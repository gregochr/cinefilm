package gregochr.cinefilm.subtitle.drift;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.AbstractExecutorService;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

/** The hourly start hands the job to its own thread, and the thread stops with the application. */
@ExtendWith(MockitoExtension.class)
class SpeechMapSchedulerTest {

    @Mock
    private SpeechMapJob job;

    /** An executor the test controls: tasks wait in a list, and shutdown is recorded. */
    private static final class Queue extends AbstractExecutorService {
        final List<Runnable> queued = new ArrayList<>();
        boolean down;

        @Override
        public void execute(Runnable command) {
            queued.add(command);
        }

        @Override
        public void shutdown() {
            down = true;
        }

        @Override
        public List<Runnable> shutdownNow() {
            down = true;
            return Collections.emptyList();
        }

        @Override
        public boolean isShutdown() {
            return down;
        }

        @Override
        public boolean isTerminated() {
            return down;
        }

        @Override
        public boolean awaitTermination(long timeout, TimeUnit unit) {
            return down;
        }
    }

    @Test
    void theHourlyStartQueuesOneRunAndDoesNotRunItOnTheCallersThread() {
        Queue queue = new Queue();
        SpeechMapScheduler scheduler = new SpeechMapScheduler(job, queue);

        scheduler.hourly();

        verify(job, never()).run();
        assertThat(queue.queued).hasSize(1);
        queue.queued.get(0).run();
        verify(job).run();
    }

    @Test
    void theSchedulerExistsOnlyWhenTheSwitchIsNotOffAndTheScanScheduleIsOn() {
        ApplicationContextRunner runner = new ApplicationContextRunner().withUserConfiguration(SpeechMapScheduler.class)
            .withBean(SpeechMapJob.class, () -> job);

        runner.withPropertyValues("cinefilm.subtitles.drift=off")
            .run(context -> assertThat(context).doesNotHaveBean(SpeechMapScheduler.class));
        runner.run(context -> assertThat(context).doesNotHaveBean(SpeechMapScheduler.class));
        for (String off : new String[] {"OFF", "Off", " off ", "bogus", ""}) {
            runner.withPropertyValues("cinefilm.subtitles.drift=" + off)
                .run(context -> assertThat(context).doesNotHaveBean(SpeechMapScheduler.class));
        }
        for (String on : new String[] {"REPORT", " Auto "}) {
            runner.withPropertyValues("cinefilm.subtitles.drift=" + on)
                .run(context -> assertThat(context).hasSingleBean(SpeechMapScheduler.class));
        }
        runner.withPropertyValues("cinefilm.subtitles.drift=report")
            .run(context -> assertThat(context).hasSingleBean(SpeechMapScheduler.class));
        runner.withPropertyValues("cinefilm.subtitles.drift=auto")
            .run(context -> assertThat(context).hasSingleBean(SpeechMapScheduler.class));
        runner.withPropertyValues("cinefilm.subtitles.drift=report", "cinefilm.scan.schedule=false")
            .run(context -> assertThat(context).doesNotHaveBean(SpeechMapScheduler.class));
    }

    @Test
    void stoppingShutsTheThreadDown() {
        Queue queue = new Queue();

        new SpeechMapScheduler(job, queue).stop();

        assertThat(queue.isShutdown()).isTrue();
    }

    @Test
    void theDefaultSchedulerRunsTheJobOnAThreadOfItsOwn() {
        SpeechMapScheduler scheduler = new SpeechMapScheduler(job);
        try {
            scheduler.hourly();

            verify(job, timeout(10_000)).run();
        } finally {
            scheduler.stop();
        }
    }
}
