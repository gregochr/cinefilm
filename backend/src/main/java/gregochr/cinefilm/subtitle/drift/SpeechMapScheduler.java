package gregochr.cinefilm.subtitle.drift;

import jakarta.annotation.PreDestroy;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Starts {@link SpeechMapJob} every hour, on a thread of its own (a map takes up to 3 hours and must not hold up the
 * other scheduled jobs). It exists only when {@code cinefilm.subtitles.drift} is not {@code off}, and, like the other
 * schedulers, not when the scan schedule is off (tests). A run that is still going makes the next start do nothing.
 */
@Component
@ConditionalOnProperty(name = "cinefilm.scan.schedule", havingValue = "true", matchIfMissing = true)
@ConditionalOnExpression("'${cinefilm.subtitles.drift:off}' != 'off'")
public class SpeechMapScheduler {

    private final SpeechMapJob job;
    private final ExecutorService executor;

    /** Creates the scheduler with its own single daemon thread. */
    @Autowired
    public SpeechMapScheduler(SpeechMapJob job) {
        this(job, Executors.newSingleThreadExecutor(runnable -> {
            Thread thread = new Thread(runnable, "speech-map");
            thread.setDaemon(true);
            return thread;
        }));
    }

    SpeechMapScheduler(SpeechMapJob job, ExecutorService executor) {
        this.job = job;
        this.executor = executor;
    }

    /** Starts a run in the background. */
    @Scheduled(fixedDelayString = "PT1H", initialDelayString = "PT5M")
    public void hourly() {
        executor.execute(job::run);
    }

    /** Stops the thread when the context closes. */
    @PreDestroy
    void stop() {
        executor.shutdownNow();
    }
}
