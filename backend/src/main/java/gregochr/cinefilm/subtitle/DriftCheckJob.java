package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.subtitle.DriftCheckService.Outcome;
import java.util.EnumMap;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * Measures the forced downloads for drift (docs/engineering/subtitle-drift-check-plan.md), nightly
 * ({@link DriftCheckScheduler}, after the retime run and the timing fits), one download at a time and one run at a
 * time, in the background. {@code cinefilm.subtitles.drift} is {@code report} (the default: measure and store, rewrite
 * nothing), {@code auto} (as report, and a run that flagged a download starts the retime at once, which applies the
 * flag) or {@code off} (nothing is read or written). A row whose lock stays busy through {@link BusyRetry} stops the
 * run; the rest is visited on the next. Nothing here throws to its caller.
 */
@Service
public class DriftCheckJob {

    private static final Logger LOG = LoggerFactory.getLogger(DriftCheckJob.class);

    private final DriftCheckService service;
    private final SubtitleRetimeJob retimeJob;
    private final BusyRetry retry;
    private final Executor executor;
    private final DriftMode mode;
    private final AtomicBoolean running = new AtomicBoolean();

    /** Creates the job; the executor is {@code timingCheckExecutor}, so a run never overlaps a timing check. */
    public DriftCheckJob(DriftCheckService service, SubtitleRetimeJob retimeJob, BusyRetry retry,
                         @Qualifier("timingCheckExecutor") Executor executor,
                         @Value("${cinefilm.subtitles.drift:report}") String setting) {
        this.service = service;
        this.retimeJob = retimeJob;
        this.retry = retry;
        this.executor = executor;
        this.mode = DriftMode.parse(setting);
    }

    /**
     * Asks for a run in the background.
     *
     * @return true when this call started a run; false when the setting is off or a run was already going
     */
    public boolean start() {
        if (mode == DriftMode.OFF || !running.compareAndSet(false, true)) {
            return false;
        }
        try {
            executor.execute(this::worker);
        } catch (RuntimeException e) {
            running.set(false);
            throw e;
        }
        return true;
    }

    private void worker() {
        try {
            run();
        } finally {
            running.set(false);
        }
    }

    /** One pass over every download that may be measured. */
    void run() {
        Map<Outcome, Integer> counts = new EnumMap<>(Outcome.class);
        int failed = 0;
        try {
            for (Long id : service.candidateIds()) {
                try {
                    Outcome outcome = visit(id);
                    counts.merge(outcome, 1, Integer::sum);
                    if (outcome == Outcome.BUSY) {
                        LOG.info("Drift check stops: the library is busy");
                        break;
                    }
                } catch (RuntimeException e) {
                    failed++;
                    LOG.warn("Could not check download {} for drift: {}", id, e.getClass().getSimpleName());
                }
            }
        } catch (RuntimeException e) {
            LOG.error("Drift check failed", e);
            failed++;
        }
        LOG.info("Drift check ({}) finished: {} measured, {} reused, {} flagged, {} cleared, {} skipped, "
                + "{} left for the next run (library busy), {} failed", mode, count(counts, Outcome.MEASURED),
            count(counts, Outcome.REUSED), count(counts, Outcome.FLAGGED), count(counts, Outcome.CLEARED),
            count(counts, Outcome.SKIPPED), count(counts, Outcome.BUSY), failed);
        if (mode == DriftMode.AUTO && count(counts, Outcome.FLAGGED) > 0) {
            // The flag is applied by the retime: ask for it now rather than at the next night's run.
            retimeJob.start();
        }
    }

    private Outcome visit(Long id) {
        Outcome[] outcome = new Outcome[1];
        retry.until("Drift check of download " + id, () -> {
            outcome[0] = service.check(id);
            return outcome[0] != Outcome.BUSY;
        });
        return outcome[0];
    }

    private static int count(Map<Outcome, Integer> counts, Outcome outcome) {
        return counts.getOrDefault(outcome, 0);
    }
}
