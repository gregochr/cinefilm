package gregochr.cinefilm.subtitle;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * The nightly drift check, 07:30 in the application time zone: after the retime (05:45), the checks (06:30) and the
 * timing fits (07:00), so it measures the cues as retimed and at the offset fitted. Switched off with the scan schedule
 * ({@code cinefilm.scan.schedule=false}, as in tests); the job itself does nothing while
 * {@code cinefilm.subtitles.drift} is {@code off}.
 */
@Component
@ConditionalOnProperty(name = "cinefilm.scan.schedule", havingValue = "true", matchIfMissing = true)
public class DriftCheckScheduler {

    private final DriftCheckJob job;

    /** Creates the scheduler. */
    public DriftCheckScheduler(DriftCheckJob job) {
        this.job = job;
    }

    /** Starts a run. */
    @Scheduled(cron = "0 30 7 * * *", zone = "${cinefilm.time-zone}")
    public void daily() {
        job.start();
    }
}
