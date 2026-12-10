package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.library.LibraryLock;
import java.time.Clock;
import java.time.Instant;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The database side of {@link SubtitleRetimeJob} (docs/engineering/subtitle-frame-rate-plan.md, "The job"): puts one
 * downloaded subtitle on the film's timeline, restores it, or decides whether it may be retimed at all. Every call
 * takes the library lock the Admin's edits take, reads the row again under it and checks {@code retime}, the offset
 * source and the verification again before it writes, so an owner's edit made at the same moment is never
 * overwritten; a busy lock leaves the row for the next run.
 *
 * <p>k is worked out again on each call from the original cues ({@link FrameRateRetime}, the film's rate from
 * {@link FilmRates}), so a stored original is never scaled twice. A rewrite or a restore also resets what was set on
 * the cues that are no longer there (an automatic or the owner's offset, the owner's verification), keeps a failing
 * check or fit of the file (re-keyed to the new cues and marked outdated, so it stays due) and takes a proving one
 * away (an {@code AGREES} check or an {@code ALIGNED} fit proves nothing about other cues, and must not come back if
 * the original is restored).
 *
 * <p>A download the drift check flagged ({@code drift_k}, docs/engineering/subtitle-drift-check-plan.md, "What a flag
 * does") is put at original x {@code drift_played_k} x {@code drift_k} instead, only while the switch
 * {@code cinefilm.subtitles.drift} is {@code auto}, the row still plays at the k it was measured at, the owner has not
 * undone the flag ({@code drift} OFF) and the owner's own timing is not on the row. That target is what
 * {@code retimed_by} is compared with and written to, so a second run finds it equal. With the switch not {@code auto},
 * or the flag no longer applying, the row goes back to its stated k as any other row does; a corrected row whose timing
 * the owner has since set is left as it is, unless the owner undid the flag, which puts it back at once.
 */
@Service
public class SubtitleRetimeService {

    private static final Logger LOG = LoggerFactory.getLogger(SubtitleRetimeService.class);

    /** What a call did. */
    public enum Outcome {
        /** The cues were rewritten, scaled by a new k. */
        REWRITTEN,
        /** The original cues were put back. */
        RESTORED,
        /** The owner's hand-set timing was found, so retime was set off for the file. */
        DECIDED_OFF,
        /** The original cues fit the film's own English track as they are, so retime was set to fit-as-is. */
        DECIDED_FITS,
        /** Nothing needed to change. */
        UNCHANGED,
        /** The library lock was taken by someone else; the row is left for the next run. */
        BUSY
    }

    private final SubtitleSidecarRepository sidecars;
    private final EditionRepository editions;
    private final FilmRates rates;
    private final ForcedDownloadCheckRepository downloadChecks;
    private final ForcedSubtitleAlignmentRepository alignments;
    private final SidecarTimingService timing;
    private final LibraryLock lock;
    private final Clock clock;
    private final TransactionTemplate tx;
    private final DriftMode drift;

    /** Creates the service with the drift fix not applied (the stated k only). */
    public SubtitleRetimeService(SubtitleSidecarRepository sidecars, EditionRepository editions, FilmRates rates,
                                 ForcedDownloadCheckRepository downloadChecks,
                                 ForcedSubtitleAlignmentRepository alignments, SidecarTimingService timing,
                                 LibraryLock lock, Clock clock, PlatformTransactionManager transactions) {
        this(sidecars, editions, rates, downloadChecks, alignments, timing, lock, clock, transactions, "off");
    }

    /** Creates the service; {@code cinefilm.subtitles.drift} says whether a drift flag is applied. */
    @Autowired
    public SubtitleRetimeService(SubtitleSidecarRepository sidecars, EditionRepository editions, FilmRates rates,
                                 ForcedDownloadCheckRepository downloadChecks,
                                 ForcedSubtitleAlignmentRepository alignments, SidecarTimingService timing,
                                 LibraryLock lock, Clock clock, PlatformTransactionManager transactions,
                                 @Value("${cinefilm.subtitles.drift:report}") String driftSetting) {
        this.sidecars = sidecars;
        this.editions = editions;
        this.rates = rates;
        this.downloadChecks = downloadChecks;
        this.alignments = alignments;
        this.timing = timing;
        this.lock = lock;
        this.clock = clock;
        this.tx = new TransactionTemplate(transactions);
        this.drift = DriftMode.parse(driftSetting);
    }

    /**
     * The ids of the downloads to visit: every download with a known stated rate, every one that is retimed and every
     * one with a drift flag.
     */
    public List<Long> candidateIds() {
        return sidecars.findRetimeCandidateIds();
    }

    /**
     * Visits one download.
     *
     * @param id the download's row id
     * @param mode {@link RetimeMode#ON} or {@link RetimeMode#RESTORE}; with {@link RetimeMode#OFF} nothing is read
     *     or written
     * @return what was done
     */
    public Outcome process(Long id, RetimeMode mode) {
        if (mode == RetimeMode.OFF) {
            return Outcome.UNCHANGED;
        }
        if (!lock.tryAcquire(LibraryLock.SUBTITLE)) {
            return Outcome.BUSY;
        }
        try {
            return tx.execute(status -> processLocked(id, mode));
        } finally {
            lock.release();
        }
    }

    /**
     * Applies the owner's per-file choice for a download, under the caller's library lock and transaction (the Admin's
     * retime route holds both). {@code retime} is set to {@code OFF} (a retimed file is restored at once) or to
     * {@code AUTO} (the file is retimed at once when k is not 1 and both rates are known), whatever the global
     * {@code cinefilm.subtitles.retime} setting says: it is the owner's own choice. The row is the caller's managed
     * entity, so its change is written with the caller's transaction, before the lock is given back and the job reads
     * it again.
     *
     * @param row the download, already read under the lock
     * @param on true to retime it, false to leave it as it was timed
     * @return what was done
     */
    public Outcome applyChoice(SubtitleSidecar row, boolean on) {
        if (row.getRetime() == RetimeChoice.OFF_FITS) {
            // The file already fits this copy as it is, so neither choice has anything to add, and nothing would set
            // OFF_FITS back once it was overwritten. (The Admin route refuses an "on" before it gets here.)
            return Outcome.UNCHANGED;
        }
        row.setRetime(on ? RetimeChoice.AUTO : RetimeChoice.OFF);
        return processLocked(row.getId(), RetimeMode.ON);
    }

    /**
     * Applies the owner's Undo of a drift flag, under the caller's library lock and transaction: {@code drift} is set
     * to {@link DriftChoice#OFF} and the row goes back to its stated k at once by the same rewrite or restore, whatever
     * the switch says. Doing it again changes nothing.
     *
     * @param row the download, already read under the lock
     * @param mode {@link RetimeMode#RESTORE} while the rollback is on (the original cues go back: a rewrite by the
     *     stated k would be undone by the next run), else {@link RetimeMode#ON}
     * @return what was done
     */
    public Outcome applyDriftUndo(SubtitleSidecar row, RetimeMode mode) {
        row.setDrift(DriftChoice.OFF);
        return processLocked(row.getId(), mode);
    }

    /** The setting {@code cinefilm.subtitles.drift}, for the Admin's line. */
    DriftMode driftMode() {
        return drift;
    }

    private Outcome processLocked(Long id, RetimeMode mode) {
        // Read again under the lock: what the candidate list said may be an edit ago.
        SubtitleSidecar row = sidecars.findById(id).orElse(null);
        if (row == null || !row.isDownload()) {
            return Outcome.UNCHANGED;
        }
        boolean retimed = row.getRetimedBy() != null;
        // Null only when an edit deleted the edition the download was made for.
        Edition edition = edition(row);
        if (mode == RetimeMode.RESTORE || row.getRetime() == RetimeChoice.OFF
            || row.getRetime() == RetimeChoice.OFF_FITS) {
            return retimed ? restore(row, edition) : Outcome.UNCHANGED;
        }
        if (edition == null) {
            return Outcome.UNCHANGED;
        }
        Double film = rates.forEdition(edition.getId());
        Double flagged = flaggedTarget(row, film);
        if ((film == null || row.getTimedFps() == null) && flagged == null
            && !(retimed && DriftRule.corrected(row))) {
            // A rate not known for now: a retimed row is left as it is. A drift-corrected one whose flag no longer
            // applies (the owner's Undo, the switch left auto) is not: it goes on to be put back, at k 1.
            return Outcome.UNCHANGED;
        }
        // 1 on an unknown rate: such a row is only here for its flag.
        double k = FrameRateRetime.factor(row.getTimedFps(), film);
        if (row.getRetime() == null) {
            if (k == 1.0 && flagged == null) {
                return Outcome.UNCHANGED;
            }
            if (timingSetByHand(row)) {
                row.setRetime(RetimeChoice.OFF);
                sidecars.save(row);
                return Outcome.DECIDED_OFF;
            }
            // A file whose original cues fit the film's own English track as they are is left alone (OFF_FITS); a
            // forced download waits until the timing check has settled it.
            OffFitsRule.Decision decision = decide(row, edition);
            if (decision == OffFitsRule.Decision.WAIT) {
                return Outcome.UNCHANGED;
            }
            if (decision == OffFitsRule.Decision.FITS_AS_IS) {
                row.setRetime(RetimeChoice.OFF_FITS);
                if (retimed) {
                    return restore(row, edition);
                }
                sidecars.save(row);
                return Outcome.DECIDED_FITS;
            }
            row.setRetime(RetimeChoice.AUTO);
        }
        if (timingSetByHand(row)) {
            // The owner's timing wins: a flag is neither applied nor taken away, since the rewrite would wipe it.
            // Only the owner's own undo of the flag (drift OFF) puts a corrected row back, and that wipes it too.
            flagged = null;
            if (DriftRule.corrected(row) && row.getDrift() != DriftChoice.OFF) {
                return Outcome.UNCHANGED;
            }
        }
        double target = flagged != null ? flagged : k;
        if (target == 1.0) {
            return retimed ? restore(row, edition) : Outcome.UNCHANGED;
        }
        if (retimed && Double.compare(row.getRetimedBy(), target) == 0) {
            return Outcome.UNCHANGED;
        }
        if (flagged != null) {
            LOG.info("Drift fix applied to download {}: its cues are scaled by {}", row.getId(), target);
        }
        return rewrite(row, edition, target, film);
    }

    /**
     * The k the drift flag asks for, or null when it does not apply now: the switch is not {@code auto}, the row has
     * no flag or the owner undid it, or the row no longer plays at the k the flag was measured at (a rate arrived, the
     * retime decided it another way). A row whose retime is not decided yet is held to the same test with the k it
     * would play at. The owner's own timing is dealt with by the caller.
     */
    private Double flaggedTarget(SubtitleSidecar row, Double film) {
        Double target = DriftRule.target(row);
        if (drift != DriftMode.AUTO || target == null || row.getDrift() == DriftChoice.OFF) {
            return null;
        }
        Double played = DriftRule.playedK(row, film);
        return played != null && Double.compare(played, row.getDriftPlayedK()) == 0 ? target : null;
    }

    /**
     * True when the owner set the row's timing by hand (an OWNER offset or a verification): the job then decides
     * {@code retime} off for it and never retimes it.
     *
     * @param row the download
     * @return whether its timing is the owner's
     */
    static boolean timingSetByHand(SubtitleSidecar row) {
        return row.getOffsetSource() == SubtitleSidecar.OffsetSource.OWNER || row.getOwnerVerifiedAt() != null;
    }

    private Outcome rewrite(SubtitleSidecar row, Edition edition, double k, Double film) {
        // The original is kept once: never scale a retimed file twice.
        String original = row.getOriginalCuesText() != null ? row.getOriginalCuesText() : row.getCuesText();
        row.setOriginalCuesText(original);
        row.setRetimedBy(k);
        row.setRetimedForFps(film);
        changed(row, edition, CueScaler.scale(original, k));
        return Outcome.REWRITTEN;
    }

    private Outcome restore(SubtitleSidecar row, Edition edition) {
        String original = row.getOriginalCuesText();
        row.setOriginalCuesText(null);
        row.setRetimedBy(null);
        row.setRetimedForFps(null);
        changed(row, edition, original);
        return Outcome.RESTORED;
    }

    /** The write that follows a rewrite or a restore, in the one transaction. */
    private void changed(SubtitleSidecar row, Edition edition, String cues) {
        Instant now = clock.instant();
        // What a check or fit of the cues as they were is keyed to: read before the write changes the cues and offset.
        String oldVersion = edition == null ? null : ServedSubtitles.version(edition, Downloads.pick(row));
        String oldIdentity = TimingKeys.identity(row);
        row.setCuesText(cues);
        row.setLastEndMs(SrtParser.cues(cues).stream().mapToLong(SubtitleCue::endMs).max().orElse(0));
        // The fit, the owner's nudge and the owner's check were all made on cues that are no longer there.
        row.setOffsetMs(0);
        row.setOffsetSource(null);
        row.clearVerification();
        row.setUpdatedAt(now);
        sidecars.save(row);
        carryChecks(row, edition, now, oldVersion, oldIdentity);
    }

    /**
     * A failing check or fit that was current for the cues as they were is kept for the new cues, marked outdated so it
     * is due again; one that was already not current (the owner nudged the offset, the parts changed) is left as it is,
     * so an old verdict never decides again. A proving one is removed (it would otherwise prove the old cues again if
     * they came back).
     */
    private void carryChecks(SubtitleSidecar row, Edition edition, Instant now, String oldVersion,
                             String oldIdentity) {
        String version = edition == null ? null : ServedSubtitles.version(edition, Downloads.pick(row));
        downloadChecks.findBySidecarId(row.getId()).ifPresent(check -> {
            if (version == null || SubtitleComparison.Verdict.AGREES.name().equals(check.getVerdict())) {
                downloadChecks.delete(check);
            } else if (check.getServedVersion().equals(oldVersion)) {
                check.setServedVersion(version);
                check.setStaleSince(now);
                downloadChecks.save(check);
            }
        });
        alignments.findBySidecarId(row.getId()).ifPresent(fit -> {
            if (fit.getVerdict() == TimingFit.Verdict.ALIGNED) {
                alignments.delete(fit);
            } else if (fit.getSidecarIdentity().equals(oldIdentity)) {
                fit.setSidecarIdentity(TimingKeys.identity(row));
                fit.setStaleSince(now);
                alignments.save(fit);
            }
        });
    }

    private Edition edition(SubtitleSidecar row) {
        return editions.findWithFilesByIdIn(Set.of(Downloads.madeForEditionId(row))).stream().findFirst()
            .orElse(null);
    }

    /**
     * The decision for a download that would be retimed, from what the timing check says about it
     * ({@link SidecarTimingService#offFitsState}): it waits while the check will fit the download and has not yet, on
     * the film file as it is now; where the check never will, the rates decide; once it has, the original cues are
     * fitted to the embedded starts the check read, by the check's own rule.
     */
    private OffFitsRule.Decision decide(SubtitleSidecar row, Edition edition) {
        OffFitsState state = timing.offFitsState(edition.getFilm().getId(), row.getId());
        String original = row.getOriginalCuesText() != null ? row.getOriginalCuesText() : row.getCuesText();
        List<Long> starts = SrtParser.cues(original).stream().map(SubtitleCue::startMs).toList();
        return OffFitsRule.decide(state, starts);
    }

    /** The editions and films the given downloads were made for, in id order of the downloads, each edition once. */
    public List<TouchedEdition> touchedEditions(Set<Long> sidecarIds) {
        return tx.execute(status -> {
            List<SubtitleSidecar> rows = sidecars.findAllById(sidecarIds).stream().filter(SubtitleSidecar::isDownload)
                .sorted(Comparator.comparing(SubtitleSidecar::getId)).toList();
            Map<Long, Edition> found = new HashMap<>();
            editions.findWithFilesByIdIn(rows.stream().map(Downloads::madeForEditionId).collect(Collectors.toSet()))
                .forEach(edition -> found.put(edition.getId(), edition));
            Map<Long, TouchedEdition> touched = new LinkedHashMap<>();
            for (SubtitleSidecar row : rows) {
                Edition edition = found.get(Downloads.madeForEditionId(row));
                if (edition != null) {
                    touched.putIfAbsent(edition.getId(),
                        new TouchedEdition(edition.getId(), edition.getFilm().getId()));
                }
            }
            return List.copyOf(touched.values());
        });
    }

    /**
     * An edition whose downloads were rewritten or restored.
     *
     * @param editionId the edition
     * @param filmId its film
     */
    public record TouchedEdition(Long editionId, Long filmId) {
    }
}
