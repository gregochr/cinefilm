package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.EditionRepository;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.Presence;
import gregochr.cinefilm.library.LibraryLock;
import gregochr.cinefilm.subtitle.drift.CueSpan;
import gregochr.cinefilm.subtitle.drift.DriftMeasure;
import gregochr.cinefilm.subtitle.drift.DriftResult;
import gregochr.cinefilm.subtitle.drift.SpeechMap;
import gregochr.cinefilm.subtitle.drift.SpeechMaps;
import gregochr.cinefilm.web.JsonEtag;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The database side of {@link DriftCheckJob} (docs/engineering/subtitle-drift-check-plan.md, "What it runs on"):
 * measures one forced download against the speech map of its film and keeps the result and the flag. Like the retime it
 * takes the library lock for the one row, reads it again under it and leaves a busy lock for the next run.
 *
 * <p>What is measured is the download's <em>original</em> cues times the k it plays at without any drift fix
 * ({@link DriftRule#playedK}), at the offset it plays with. It is measured only while it really plays at that k (so a
 * row that is already corrected, or waiting for the retime to catch up, is left as it is: its offset belongs to other
 * cues), on an edition with one original file (the measure was proved on whole-edition files of single-part editions;
 * a split edition is not measured) whose file has a current speech map. A result is kept per (cues hash of the
 * original, played k, offset, map id and size) and made again when any of them changes. The flag it sets
 * ({@code drift_k}, {@code drift_played_k}) is the measure's verdict, set or cleared with it; a download the owner
 * undid ({@link DriftChoice#OFF}) is never measured again. Only a download at its original speed (played k exactly 1)
 * is measured: on one the stated-rate retime scaled, the flag, its played k and the result are cleared
 * ({@code drift} is kept), and any other skip leaves the flag as it is.
 */
@Service
public class DriftCheckService {

    private static final Logger LOG = LoggerFactory.getLogger(DriftCheckService.class);

    /** What a call did. */
    public enum Outcome {
        /** Not measured: not a forced download, undone, no single mapped file, undecided or not yet at its played k. */
        SKIPPED,
        /** The stored result is current; the flag is as it was. */
        REUSED,
        /** A new result was stored; the flag is as it was. */
        MEASURED,
        /** The download is flagged now and was not (or by another k) before. */
        FLAGGED,
        /** The download is not flagged now and was before. */
        CLEARED,
        /** The library lock was taken by someone else; the row is left for the next run. */
        BUSY
    }

    private final SubtitleSidecarRepository sidecars;
    private final EditionRepository editions;
    private final FilmRates rates;
    private final SpeechMaps speechMaps;
    private final DriftCheckRepository results;
    private final LibraryLock lock;
    private final Clock clock;
    private final TransactionTemplate tx;

    /** Creates the service. */
    public DriftCheckService(SubtitleSidecarRepository sidecars, EditionRepository editions, FilmRates rates,
                             SpeechMaps speechMaps, DriftCheckRepository results, LibraryLock lock, Clock clock,
                             PlatformTransactionManager transactions) {
        this.sidecars = sidecars;
        this.editions = editions;
        this.rates = rates;
        this.speechMaps = speechMaps;
        this.results = results;
        this.lock = lock;
        this.clock = clock;
        this.tx = new TransactionTemplate(transactions);
    }

    /** The ids of the downloads to visit: every present forced download with enough cues. */
    public List<Long> candidateIds() {
        return sidecars.findDriftCandidateIds(DriftMeasure.MIN_CUES);
    }

    /**
     * Visits one download.
     *
     * @param id the download's row id
     * @return what was done
     */
    public Outcome check(Long id) {
        if (!lock.tryAcquire(LibraryLock.SUBTITLE)) {
            return Outcome.BUSY;
        }
        try {
            return tx.execute(status -> checkLocked(id));
        } finally {
            lock.release();
        }
    }

    private Outcome checkLocked(Long id) {
        SubtitleSidecar row = sidecars.findById(id).orElse(null);
        if (row == null || !row.isDownload() || row.getKind() != SubtitleKind.FORCED
            || row.getCueCount() < DriftMeasure.MIN_CUES) {
            return Outcome.SKIPPED;
        }
        // Null only when an edit deleted the edition the download was made for.
        Edition edition = editions.findWithFilesByIdIn(Set.of(Downloads.madeForEditionId(row))).stream().findFirst()
            .orElse(null);
        if (edition == null) {
            return Outcome.SKIPPED;
        }
        List<MediaFile> parts = edition.originalParts();
        if (parts.size() != 1 || parts.get(0).getPresence() != Presence.PRESENT) {
            return Outcome.SKIPPED;
        }
        Optional<SpeechMap> map = speechMaps.currentMap(parts.get(0).getId());
        if (map.isEmpty()) {
            return Outcome.SKIPPED;
        }
        Double played = DriftRule.playedK(row, rates.forEdition(edition.getId()));
        if (played == null) {
            return Outcome.SKIPPED;
        }
        if (played != 1.0) {
            return unflag(row);
        }
        if (row.getDrift() == DriftChoice.OFF || !DriftRule.playsAt(row, played)) {
            return Outcome.SKIPPED;
        }
        String original = row.getOriginalCuesText() != null ? row.getOriginalCuesText() : row.getCuesText();
        String hash = JsonEtag.etag(original.getBytes(StandardCharsets.UTF_8));
        DriftCheck result = results.findBySidecarId(row.getId()).orElseGet(DriftCheck::new);
        boolean reused = isCurrent(result, hash, played, row.getOffsetMs(), map.get());
        if (!reused) {
            DriftResult measured = DriftMeasure.measure(cues(original, played), row.getOffsetMs(),
                SpeechMaps.stretches(map.get()));
            if (!measured.measured()) {
                return Outcome.SKIPPED;
            }
            fill(result, row, hash, played, map.get(), measured);
            results.save(result);
        }
        return flag(row, result, reused);
    }

    /**
     * The row plays at a k other than 1 (the stated-rate retime scaled it): it is not measured, and a flag stored on it
     * no longer counts. Only the flag and the result go; {@code drift} (the owner's Undo) is kept.
     */
    private Outcome unflag(SubtitleSidecar row) {
        results.findBySidecarId(row.getId()).ifPresent(results::delete);
        if (row.getDriftK() == null) {
            return Outcome.SKIPPED;
        }
        row.setDriftK(null);
        row.setDriftPlayedK(null);
        sidecars.save(row);
        return Outcome.CLEARED;
    }

    private static boolean isCurrent(DriftCheck result, String hash, double played, int offsetMs, SpeechMap map) {
        return result.getId() != null && result.getCuesHash().equals(hash)
            && Double.compare(result.getPlayedK(), played) == 0 && result.getOffsetMs() == offsetMs
            && result.getSpeechMapId().equals(map.getId()) && result.getSpeechMapSize() == map.getSourceSize();
    }

    /** The cues as the server plays them: the original scaled by the played k, as the retime scales them. */
    private static List<CueSpan> cues(String original, double played) {
        return SrtParser.cues(CueScaler.scale(original, played)).stream()
            .map(cue -> new CueSpan(cue.startMs(), cue.endMs())).toList();
    }

    private void fill(DriftCheck result, SubtitleSidecar row, String hash, double played, SpeechMap map,
                      DriftResult measured) {
        result.setSidecarId(row.getId());
        result.setCuesHash(hash);
        result.setPlayedK(played);
        result.setOffsetMs(row.getOffsetMs());
        result.setSpeechMapId(map.getId());
        result.setSpeechMapSize(map.getSourceSize());
        result.setFOne(measured.fOne());
        result.setFKhat(measured.fKhat());
        result.setKhat(measured.khat());
        result.setFlagged(measured.flagged());
        result.setMeasuredAt(clock.instant());
    }

    /** Sets or clears the download's flag to the result's verdict. */
    private Outcome flag(SubtitleSidecar row, DriftCheck result, boolean reused) {
        Double driftK = result.isFlagged() ? result.getKhat().k() : null;
        Double playedAt = result.isFlagged() ? result.getPlayedK() : null;
        if (Objects.equals(row.getDriftK(), driftK) && Objects.equals(row.getDriftPlayedK(), playedAt)) {
            return reused ? Outcome.REUSED : Outcome.MEASURED;
        }
        row.setDriftK(driftK);
        row.setDriftPlayedK(playedAt);
        sidecars.save(row);
        if (driftK == null) {
            return Outcome.CLEARED;
        }
        LOG.info("Drift check: download {} fits the speech better with its cues scaled by {} (f(1) {}, f(k-hat) {})",
            row.getId(), driftK, result.getFOne(), result.getFKhat());
        return Outcome.FLAGGED;
    }
}
