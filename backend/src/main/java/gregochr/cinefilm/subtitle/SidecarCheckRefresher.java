package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.library.ScanFinished;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesApi;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesBudget;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesChargedException;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReference;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReferenceRepository;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesResult;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesSearchFinished;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesUnavailableException;
import gregochr.cinefilm.subtitle.ReferenceWalk.Attempt;
import gregochr.cinefilm.subtitle.SubtitleComparison.Result;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

/**
 * Checks the forced subtitle each edition serves against OpenSubtitles' files for the film
 * ({@link SubtitleComparison}), in the background and one run at a time: after the OpenSubtitles search ends, after a
 * scan, at start-up and daily. It is off while downloads are off (no username and password).
 *
 * <p>For each due edition ({@link SidecarCheckService#due}) it walks the film's candidate files, the best fit for the
 * edition's cut first ({@link ReferenceWalk}): each is reused when already downloaded, or downloaded within the daily
 * budget and stored at once (a download is never repeated, and one that cannot be read is stored as unusable and never
 * fetched again). It stops at the first file that agrees, or moves to the next when a file was full subtitles or looks
 * like another cut, comparing with at most three files per edition and IMDb id, ever. The best result found is saved
 * only while the edition still serves the version that was compared. A spent budget or an OpenSubtitles limit ends the
 * run until the budget comes back; an outage ends it with nothing stored (never a verdict); a failure on one edition
 * is counted and the run goes on. A request that arrives while a run is going makes it go round once more. Nothing
 * here throws to its caller.
 *
 * <p>The same run first measures the <em>full</em> downloads ({@link FullFitProbe}, phase 5d-1): one log line per
 * download with its fit against a second OpenSubtitles full file, both ways. It runs before the checks, so the few
 * full downloads waiting for their one measurement are not starved by the forced checks' backlog. It stores nothing
 * and acts on nothing, and its fetches go through the same {@link ReferenceFetcher} lock and the comparison ceiling.
 * It stays bounded: at most one fetch per download per process (a charged transient failure is retried), and stored
 * references are reused at no cost. A download that was added starts the run through
 * {@link SubtitleDownloadsFinished}.
 */
@Service
public class SidecarCheckRefresher {

    private static final Logger LOG = LoggerFactory.getLogger(SidecarCheckRefresher.class);

    /** A reset time further ahead than this is not believed (the reply is untrusted). */
    static final Duration MAX_BLOCK = ReferenceFetcher.MAX_BLOCK;
    /** Why an edition is not checked when OpenSubtitles only has subtitles split over several files. */
    static final String MULTI_PART = "Only multi-part subtitles on OpenSubtitles";
    /** The largest reference kept, in characters of normalised SRT. */
    static final int MAX_REFERENCE_CHARS = ReferenceFetcher.MAX_REFERENCE_CHARS;

    private final OpenSubtitlesApi api;
    private final OpenSubtitlesBudget budget;
    private final ReferenceFetcher fetcher;
    private final SidecarCheckService service;
    private final FullFitProbe probe;
    private final TimingReferenceFetch timingReference;
    private final Clock clock;
    private final Executor executor;
    private final DailyDownloadLimit limits;
    private final FilmRates filmRates;
    /** The ceiling for comparisons, set at the start of each run from the day's limit; one run at a time. */
    private volatile int checkLimit;
    private final ApplicationEventPublisher events;
    private final AtomicBoolean running = new AtomicBoolean();
    private final AtomicBoolean pending = new AtomicBoolean();
    private volatile Instant lastFinishedAt;

    /** Retimes a reference as it is stored while the retime setting is on; required. */
    @Autowired
    void retimeOnArrival(RetimeOnArrival arrival) {
        fetcher.onArrival(arrival::referenceArrived);
    }

    /** Creates the service; the executor is {@code sidecarCheckExecutor}. */
    @Autowired
    public SidecarCheckRefresher(OpenSubtitlesApi api, OpenSubtitlesBudget budget,
                                 OpenSubtitlesReferenceRepository references, SidecarCheckService service,
                                 FullFitService fullFit, TimingReferenceService timingReferences, Clock clock,
                                 @Qualifier("sidecarCheckExecutor") Executor executor,
                                 DailyDownloadLimit limits,
                                 ApplicationEventPublisher events, FilmRates filmRates) {
        this(api, budget, new ReferenceFetcher(api, budget, references, clock, limits), service, fullFit,
            timingReferences, clock, executor, limits, events, filmRates);
    }

    private SidecarCheckRefresher(OpenSubtitlesApi api, OpenSubtitlesBudget budget, ReferenceFetcher fetcher,
                                  SidecarCheckService service, FullFitService fullFit,
                                  TimingReferenceService timingReferences, Clock clock, Executor executor,
                                  DailyDownloadLimit limits, ApplicationEventPublisher events,
                                  FilmRates filmRates) {
        this(api, budget, fetcher, service, new FullFitProbe(fetcher, fullFit),
            new TimingReferenceFetch(fetcher, timingReferences, clock, filmRates), clock, executor, limits, events,
            filmRates);
    }

    /** For tests: the probe and the timing reference are given, so what is forgotten can be seen. */
    SidecarCheckRefresher(OpenSubtitlesApi api, OpenSubtitlesBudget budget, ReferenceFetcher fetcher,
                          SidecarCheckService service, FullFitProbe probe, TimingReferenceFetch timingReference,
                          Clock clock, Executor executor, DailyDownloadLimit limits, ApplicationEventPublisher events,
                          FilmRates filmRates) {
        this.api = api;
        this.budget = budget;
        this.fetcher = fetcher;
        this.service = service;
        this.probe = probe;
        this.timingReference = timingReference;
        this.clock = clock;
        this.executor = executor;
        // The comparisons may bring the day's total only to their share, so downloads of missing and replacement
        // subtitles are never starved (DownloadShares).
        this.limits = limits;
        this.events = events;
        this.filmRates = filmRates;
    }

    /** Checks at start-up, and says so when the check is off. */
    @EventListener(ApplicationReadyEvent.class)
    public void onStartup() {
        if (!startDue() && !api.downloadsEnabled()) {
            LOG.info("Subtitle file checks are off: OpenSubtitles downloads need OPENSUBTITLES_API_KEY, "
                + "OPENSUBTITLES_USERNAME and OPENSUBTITLES_PASSWORD");
        }
    }

    /** Checks after a library scan (a file may have been added, moved or changed). */
    @EventListener
    public void onScanFinished(ScanFinished event) {
        startDue();
    }

    /** Checks after a search run ends (films may have new candidates). */
    @EventListener
    public void onSearchFinished(OpenSubtitlesSearchFinished event) {
        startDue();
    }

    /**
     * Checks after a download was added: with the timing check off nothing else would ask for its second opinion (with
     * it on, the download waits for its fit and the timing pass's own event asks).
     */
    @EventListener
    public void onDownloadsFinished(SubtitleDownloadsFinished event) {
        startDue();
    }

    /** Checks after a timing pass fitted something (a download its timing could not prove is compared instead). */
    @EventListener
    public void onTimingFinished(SidecarTimingFinished event) {
        startDue();
    }

    /**
     * The retime job rewrote or restored some downloads' cues: the full-file probe and the timing references forget
     * that they measured these sidecars, so the next pass measures them again. With the timing check off nothing
     * else follows a rewrite, so a check pass is asked for; with it on, the timing pass the event books starts it.
     */
    @EventListener
    public void onCuesRewritten(SubtitleCuesRewritten event) {
        probe.forget(event.sidecarIds());
        timingReference.forget(event.sidecarIds());
        if (!service.isTimingCheckEnabled()) {
            startDue();
        }
    }

    /**
     * Asks for a check run in the background, unless downloads are off. When one is already running the request is not
     * lost: the running one goes round again before it finishes.
     *
     * @return true when this call started a run; false when downloads are off or a run was already going
     */
    public boolean startDue() {
        if (!api.downloadsEnabled()) {
            return false;
        }
        // Set before trying to take the run: a run that is just finishing re-checks it after giving the run up.
        pending.set(true);
        return launch();
    }

    private boolean launch() {
        if (!running.compareAndSet(false, true)) {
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
            while (pending.getAndSet(false)) {
                try {
                    run();
                } finally {
                    // Stamped when a pass ends, however it ends: Admin reads the files again when this changes.
                    lastFinishedAt = clock.instant();
                }
            }
        } finally {
            running.set(false);
        }
        // A request that arrived after the last check but before the run was given up would otherwise be lost.
        if (pending.get()) {
            launch();
        }
    }

    /** True while a check run is going (Admin polls for it). */
    public boolean isRunning() {
        return running.get();
    }

    /** When the last pass over the due editions ended, success or not; null until one has since start-up. */
    public Instant lastFinishedAt() {
        return lastFinishedAt;
    }

    /** What one pass counted. */
    private static final class Tally {
        private int saved;
        private int dropped;
        private int unusable;
        private int unknownRate;
        private int rateConflict;
        private int multiPart;
        private int failed;
        private boolean stopped;
    }

    /** One pass over the due editions. */
    void run() {
        Tally tally = new Tally();
        try {
            Instant blockedUntil = budget.blockedUntil(clock.instant());
            if (blockedUntil != null) {
                // The limit stops fetching, not measuring: stored references cost nothing to read.
                measureTimingReferences(false);
                LOG.info("Subtitle file checks wait: OpenSubtitles' download limit is reached until {}", blockedUntil);
                return;
            }
            // The comparisons may bring the day's total only to their share; the limit follows the account.
            checkLimit = DownloadShares.forChecks(limits.today());
            measureFullDownloads();
            checkDue(service.due(), false, tally);
            measureTimingReferences(!tally.stopped);
            LOG.info("Subtitle file checks finished: {} saved, {} changed meanwhile, {} unusable references, "
                + "{}{} failed", tally.saved, tally.dropped, tally.unusable,
                noVerdict(tally.unknownRate, tally.rateConflict), tally.failed);
            if (tally.saved > 0) {
                announce();
            }
        } catch (RuntimeException e) {
            LOG.error("Subtitle file checks failed", e);
        }
    }

    /**
     * The re-check after the retime job rewrote or restored cues (docs/engineering/subtitle-frame-rate-plan.md, "The
     * re-check runs at once"): checks the due files of these editions only, in the order given, stored references
     * first. It takes the run itself: when a pass is going, that pass is asked to go round once more and this returns
     * at once. The probes' measurements are left to the normal pass.
     *
     * @param editionIds the editions to check, in order
     * @return true when the checks were made or are left to the pass that is going; false when downloads are off
     */
    public boolean checkEditions(List<Long> editionIds) {
        if (!api.downloadsEnabled()) {
            return false;
        }
        if (!running.compareAndSet(false, true)) {
            pending.set(true);
            return true;
        }
        try {
            checkOwnEditions(editionIds);
        } finally {
            // Stamped as worker() does, however the checks end: Admin reads the files again when this changes.
            lastFinishedAt = clock.instant();
            running.set(false);
        }
        // A request that arrived while this ran would otherwise wait for the next one.
        if (pending.get()) {
            launch();
        }
        return true;
    }

    private void checkOwnEditions(List<Long> editionIds) {
        Tally tally = new Tally();
        try {
            Instant blockedUntil = budget.blockedUntil(clock.instant());
            if (blockedUntil != null) {
                LOG.info("Subtitle file checks of the retimed files wait: OpenSubtitles' download limit is "
                    + "reached until {}", blockedUntil);
                return;
            }
            checkLimit = DownloadShares.forChecks(limits.today());
            List<DueCheck> due = service.due(editionIds).stream()
                .sorted(Comparator.comparingInt(d -> editionIds.indexOf(d.editionId()))).toList();
            checkDue(due, true, tally);
            LOG.info("Subtitle file checks of the retimed files finished: {} saved, {} changed meanwhile, {} "
                + "unusable references, {}{} failed", tally.saved, tally.dropped, tally.unusable,
                noVerdict(tally.unknownRate, tally.rateConflict), tally.failed);
            if (tally.saved > 0) {
                announce();
            }
        } catch (RuntimeException e) {
            LOG.error("Subtitle file checks of the retimed files failed", e);
        }
    }

    /** Checks each due edition in turn. A stop (budget, limit, outage) ends the pass, a failure only that edition. */
    private void checkDue(List<DueCheck> dues, boolean storedFirst, Tally tally) {
        for (DueCheck due : dues) {
            try {
                if (due.candidates().isEmpty()) {
                    // Never compare part of a film against the whole: no download, no verdict.
                    tally.multiPart++;
                    LOG.info("Edition {} not checked: {}", due.editionId(), MULTI_PART);
                    continue;
                }
                Walked walked = walk(due, storedFirst);
                Attempt kept = walked.kept();
                if (kept == null) {
                    // No attempt: counted by why. Skipped for an unknown rate, else for a conflict, else unusable.
                    if (walked.unknownRate() > 0) {
                        tally.unknownRate++;
                    } else if (walked.rateConflict() > 0) {
                        tally.rateConflict++;
                    } else {
                        tally.unusable++;
                    }
                } else if (service.save(due, kept.reference(), kept.result(), clock.instant())) {
                    tally.saved++;
                } else {
                    tally.dropped++;
                }
            } catch (ReferenceFetcher.Stop e) {
                LOG.info("Subtitle file checks stopped: {}", e.getMessage());
                tally.stopped = true;
                return;
            } catch (OpenSubtitlesUnavailableException e) {
                LOG.warn("Subtitle file checks stopped: {}", e.getMessage());
                tally.stopped = true;
                return;
            } catch (RuntimeException e) {
                tally.failed++;
                LOG.warn("Could not check the subtitle of edition {}: {}", due.editionId(),
                    e.getClass().getSimpleName());
            }
        }
    }

    /** The two no-verdict counts for the finish line; empty while there are none, so the line is as it was. */
    private static String noVerdict(int unknownRate, int rateConflict) {
        if (unknownRate == 0 && rateConflict == 0) {
            return "";
        }
        return unknownRate + " no verdict (unknown rate), " + rateConflict + " no verdict (rate conflict), ";
    }

    /**
     * What a walk found.
     *
     * @param kept the attempt to save, or null when no candidate could be compared
     * @param unknownRate how many candidates were passed over because a rate was not known
     * @param rateConflict how many candidates were passed over as a rate conflict
     */
    private record Walked(Attempt kept, int unknownRate, int rateConflict) {
    }

    /**
     * The measurement of the full downloads (phase 5d-1): one log line each, nothing stored. It runs first, before the
     * checks, so the few downloads waiting for their one measurement are not starved by the forced checks' backlog.
     * It uses the same fetcher and the same ceiling as the checks, so it cannot take the budget from downloads, and a
     * share it finds spent does not stop the checks.
     */
    private void measureFullDownloads() {
        try {
            probe.measure(checkLimit);
        } catch (RuntimeException e) {
            LOG.warn("Full subtitle measurement failed: {}", e.getClass().getSimpleName());
        }
    }

    /**
     * The timing reference of phase 3c-1: a full English file fetched for the editions whose forced files have no
     * English track in the film, and one log line per forced file measured against it. It runs after the checks of the
     * owner's files, so those are compared first, with the same fetcher and ceiling (at most two fetches a run). It
     * stores no fit and acts on nothing; a failure of it never harms the run.
     *
     * @param mayFetch false when the checks above met a spent budget, a limit or an outage
     */
    private void measureTimingReferences(boolean mayFetch) {
        try {
            timingReference.run(checkLimit, mayFetch);
        } catch (RuntimeException e) {
            LOG.warn("Timing reference measurement failed: {}", e.getClass().getSimpleName());
        }
    }

    /** Says a check was saved, so a file that failed can be replaced; a listener's failure does not touch the run. */
    private void announce() {
        try {
            events.publishEvent(new SidecarChecksFinished());
        } catch (RuntimeException e) {
            LOG.warn("A listener of the subtitle file checks failed: {}", e.getClass().getSimpleName());
        }
    }

    /**
     * Compares the edition's served cues with its OpenSubtitles candidates, the best fit first, and says which result
     * to keep ({@link ReferenceWalk}). A candidate whose reference is stored is compared locally, with no download; a
     * new one is downloaded within the budget. At most {@value ReferenceWalk#MAX_CANDIDATES} files are ever compared
     * per edition and IMDb id (the ledger is persisted). An outage, a spent budget or a charged transient failure on
     * the way ends the walk with nothing saved; the references already stored are used again by the next walk.
     *
     * @return the reference and result to save (null when no candidate had a usable reference), and how many
     *     candidates were passed over for want of a verdict
     */
    private Walked walk(DueCheck due, boolean storedFirst) {
        return walkCandidates(due, ordered(due, storedFirst));
    }

    /**
     * The candidates in the order to try them: as ranked, or, for the re-check after a retime, the stored references
     * first (the ranking kept within each group), so a file already stored is compared before any is downloaded.
     */
    private List<OpenSubtitlesResult> ordered(DueCheck due, boolean storedFirst) {
        if (!storedFirst) {
            return due.candidates();
        }
        List<OpenSubtitlesResult> stored = new ArrayList<>();
        List<OpenSubtitlesResult> others = new ArrayList<>();
        for (OpenSubtitlesResult candidate : due.candidates()) {
            (fetcher.isStored(due.filmId(), due.imdbId(), candidate.fileId()) ? stored : others).add(candidate);
        }
        stored.addAll(others);
        return stored;
    }

    private Walked walkCandidates(DueCheck due, List<OpenSubtitlesResult> candidates) {
        Set<Long> tried = new HashSet<>(due.triedFileIds());
        List<Attempt> attempts = new ArrayList<>();
        int position = 0;
        int unknownRate = 0;
        int rateConflict = 0;
        for (OpenSubtitlesResult candidate : candidates) {
            position++;
            boolean known = tried.contains(candidate.fileId());
            if (!known && tried.size() >= ReferenceWalk.MAX_CANDIDATES) {
                LOG.info("Edition {}: candidate {} (file {}) skipped, {} OpenSubtitles files were already tried",
                    due.editionId(), position, candidate.fileId(), tried.size());
                // Files already tried further down are still reused: that costs no download and keeps the cap.
                continue;
            }
            if (!known && statesNoRateForRetimed(due, candidate)) {
                // The file would arrive with no rate, and a retimed download cannot be judged against it: no download
                // and no ledger slot, or three such files would use up the edition's three comparisons.
                unknownRate++;
                LOG.info("Edition {}: candidate {} (file {}) skipped without a download, no verdict: UNKNOWN_RATE "
                    + "(sidecar {})", due.editionId(), position, candidate.fileId(), due.downloadSidecarId());
                continue;
            }
            OpenSubtitlesReference reference = tried(due, candidate, known);
            tried.add(candidate.fileId());
            if (!reference.isUsable()) {
                LOG.info("Edition {}: candidate {} (file {}) skipped, it could not be read", due.editionId(),
                    position, candidate.fileId());
                continue;
            }
            RateComparison.Side served = due.rateSide();
            RateComparison.Side referenceSide = RateComparison.Side.of(reference);
            RateComparison.Judged<Result> judged = RateComparison.judge(served, referenceSide,
                () -> filmRates.forEdition(due.editionId()), due.cues(), () -> due.originalCues(),
                SrtParser.cues(reference.getCuesText()), RateComparison.originalOf(referenceSide),
                (a, b) -> SubtitleComparison.compare(a, b, due.facts()), ReferenceWalk.FAILS, ReferenceWalk.AGREES);
            if (!judged.hasVerdict()) {
                LOG.info("Edition {}: candidate {} (file {}) skipped, no verdict: {} (sidecar {}, reference {})",
                    due.editionId(), position, candidate.fileId(), judged.reason(), due.downloadSidecarId(),
                    reference.getId());
                if (judged.reason() == RateComparison.Reason.UNKNOWN_RATE) {
                    unknownRate++;
                } else {
                    rateConflict++;
                }
                continue;
            }
            Result result = judged.result();
            attempts.add(new Attempt(reference, result));
            if (!ReferenceWalk.moveOn(result, due.facts())) {
                break;
            }
            LOG.info("Edition {}: candidate {} (file {}) was {}, trying the next", due.editionId(), position,
                candidate.fileId(), result.fullReference() ? "full subtitles" : "probably another cut");
        }
        if (attempts.isEmpty()) {
            return new Walked(null, unknownRate, rateConflict);
        }
        Attempt kept = ReferenceWalk.choose(attempts);
        LOG.info("Edition {}: used OpenSubtitles file {} (compared {}), {}", due.editionId(),
            kept.reference().getOsFileId(), attempts.size(), kept.result().verdict());
        return new Walked(new Attempt(kept.reference(),
            kept.result().withReasons(ReferenceWalk.reasons(attempts, kept, due.facts()))), unknownRate, rateConflict);
    }

    /**
     * True when the download being checked is retimed (and not by a drift fix, which is compared as served, whatever
     * the rates) and OpenSubtitles states no rate for a candidate that is not
     * stored yet: its reference would arrive with no rate, and rule 2 of the rate rule gives no verdict for the pair.
     */
    private boolean statesNoRateForRetimed(DueCheck due, OpenSubtitlesResult candidate) {
        return due.rateSide().retimed() && !due.rateSide().driftFixed() && candidate.fps() == null
            && !fetcher.isStored(due.filmId(), due.imdbId(), candidate.fileId());
    }

    /** The candidate's reference, put on the ledger of the edition's candidates (a charged failure counts too). */
    private OpenSubtitlesReference tried(DueCheck due, OpenSubtitlesResult candidate, boolean known) {
        OpenSubtitlesReference reference;
        try {
            reference = reference(due, candidate);
        } catch (OpenSubtitlesChargedException e) {
            if (!known) {
                service.markTried(due.editionId(), due.imdbId(), candidate.fileId(), clock.instant());
            }
            throw e;
        }
        if (!known) {
            service.markTried(due.editionId(), due.imdbId(), candidate.fileId(), clock.instant());
        }
        return reference;
    }

    /** The reference for one candidate, within the share of the budget the checks may use. */
    private OpenSubtitlesReference reference(DueCheck due, OpenSubtitlesResult candidate) {
        return fetcher.fetch(due.filmId(), due.imdbId(), candidate, checkLimit);
    }
}
