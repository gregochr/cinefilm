package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.opensubtitles.OpenSubtitlesReference;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesResult;
import gregochr.cinefilm.subtitle.ForcedChoice.FileSide;
import gregochr.cinefilm.subtitle.ForcedSized.Facts;
import gregochr.cinefilm.subtitle.SidecarTrust.Trust;
import gregochr.cinefilm.subtitle.SubtitleComparison.Result;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * What to download for an edition, and from which OpenSubtitles file. Pure: facts in, decisions out.
 *
 * <p>An edition is due for a download when the film's need is shown and one of these holds:
 * <ul>
 *   <li>{@link Kind#MISSING}: nothing plays from the owner's files, a download or the embedded track, and nothing is
 *       waiting to be proven (no download that has not failed);</li>
 *   <li>{@link Kind#REPLACEMENT}: the owner's file failed every check and nothing has replaced it yet (no download
 *       that has not failed, no embedded track).</li>
 * </ul>
 * A third kind, {@link Kind#FULL}, is due for a film that needs <em>full</em> English subtitles ({@code FullNeed}) and
 * has full candidates from OpenSubtitles, when the edition has no owner's full file, no full download and room under
 * the cap; it does not look at the forced subtitles at all, and forced and full downloads never count against each
 * other's cap.
 * Two files in conflict are the owner's to sort out: nothing is downloaded for that edition. At most
 * {@value #MAX_DOWNLOADS} files are ever made into downloads (or promoted) per edition and IMDb id, counting the ones
 * the owner removed.
 */
public final class DownloadPlan {

    private static final Logger LOG = LoggerFactory.getLogger(DownloadPlan.class);

    /** The most OpenSubtitles files ever made into downloads for an edition and IMDb id, removed ones included. */
    public static final int MAX_DOWNLOADS = 3;

    private DownloadPlan() {
    }

    /** Why an edition is due. */
    public enum Kind {
        /** The film needs full English subtitles and the edition has none: the top priority (it cannot be watched). */
        FULL,
        /** No subtitle plays at all: the highest priority for the day's budget. */
        MISSING,
        /** The owner's file failed every check: a lower priority than a missing one. */
        REPLACEMENT
    }

    /**
     * Whether an edition is due, and why.
     *
     * @param needed true when the film's need for forced subtitles is shown
     * @param fileConflict true when two of the owner's files compete for the same place
     * @param file the owner's file(s) that would play, or null when there is none
     * @param hasLiveDownload true when the edition has a download that has not failed
     * @param embedded true when the edition has an embedded forced text track
     * @return the kind, or empty when nothing is due
     */
    static Optional<Kind> kind(boolean needed, boolean fileConflict, FileSide file, boolean hasLiveDownload,
                               boolean embedded) {
        if (!needed || fileConflict || hasLiveDownload || embedded) {
            return Optional.empty();
        }
        if (file == null) {
            return Optional.of(Kind.MISSING);
        }
        return file.assessment().trust() == Trust.FAILED ? Optional.of(Kind.REPLACEMENT) : Optional.empty();
    }

    /**
     * Whether an edition is due a full subtitle: the owner has no full file for it (present, with lines), it has no
     * full download (a removed one is blocked, not counted here), and the film's need is shown (the caller checked).
     *
     * @param ownerFullFile true when a present owner's full file with lines is attached to the edition
     * @param hasFullDownload true when the edition already has a full download
     * @return true when a full download is due
     */
    static boolean fullDue(boolean ownerFullFile, boolean hasFullDownload) {
        return !ownerFullFile && !hasFullDownload;
    }

    /**
     * Whether a reference is good enough to become a download of a kind, with nothing known of the film: it has
     * lines, and for forced fewer than {@value SubtitleComparison#FULL_LINES} (more is full subtitles), for full at
     * least that many (fewer is not full subtitles). {@code FullFitProbe} calls it for full: a full file always needs
     * that many lines, whatever the film.
     */
    static boolean promotable(OpenSubtitlesReference reference, SubtitleKind kind) {
        return promotable(reference, kind, Facts.NONE);
    }

    /**
     * Whether a reference is good enough to become a download of a kind. For forced it is usable and forced-sized
     * ({@link ForcedSized#isForcedSized}: under {@value SubtitleComparison#FULL_LINES} lines, or longer when the film's
     * facts say its foreign scenes are long). For full it is usable with at least that many lines; the film's facts
     * play no part.
     */
    static boolean promotable(OpenSubtitlesReference reference, SubtitleKind kind, Facts facts) {
        return sized(reference, kind, facts) && (kind == SubtitleKind.FULL || !isLyrics(reference));
    }

    /**
     * As {@link #promotable(OpenSubtitlesReference, SubtitleKind, Facts)}, for a file the owner picked by hand: the
     * owner's own choice wins, so a lyrics file is allowed (and then plays, as every pick does).
     */
    static boolean promotableWhenChosen(OpenSubtitlesReference reference, SubtitleKind kind, Facts facts) {
        return sized(reference, kind, facts);
    }

    /** Whether a stored reference is song lyrics, not forced subtitles ({@link LyricsFile}). */
    static boolean isLyrics(OpenSubtitlesReference reference) {
        return LyricsFile.isLyrics(reference.getCuesText());
    }

    private static boolean sized(OpenSubtitlesReference reference, SubtitleKind kind, Facts facts) {
        if (!reference.isUsable()) {
            return false;
        }
        if (kind == SubtitleKind.FULL) {
            return reference.getCueCount() >= SubtitleComparison.FULL_LINES;
        }
        return ForcedSized.isForcedSized(reference.getCueCount(), facts);
    }

    /**
     * The stored reference to promote for a replacement (it costs no download): among the references this edition has
     * already been compared with (its ledger), single-file candidates that are promotable, not blocked and not already
     * downloads, whose cut fits the owner's file: the comparison with it does not look like another cut
     * ({@link ReferenceWalk#looksLikeOtherCut}, the walk's own test). The reference the walk kept for the owner's file
     * comes first, then the film's candidates in the order for this edition's cut.
     *
     * @param ranked the film's single-file candidates in the order for this edition's cut
     * @param keptFileId the file id of the reference the walk kept for the owner's file, or null
     * @param stored the film's stored references by file id (for this IMDb id)
     * @param ledger the file ids this edition has been compared with
     * @param skipped the file ids that are blocked or already downloads for this edition
     * @param fileCues the owner's file's cues on the edition's timeline
     * @param filmFps the film's rate, asked for only when a reference is retimed ({@link RateComparison}); may be null
     * @param facts the film's facts for the forced-sized test
     * @return the reference to promote, or empty
     */
    static Optional<OpenSubtitlesReference> promotion(List<OpenSubtitlesResult> ranked, Long keptFileId,
                                                       Map<Long, OpenSubtitlesReference> stored, Set<Long> ledger,
                                                       Set<Long> skipped, List<SubtitleCue> fileCues,
                                                       Supplier<Double> filmFps, Facts facts) {
        List<Long> order = new ArrayList<>();
        if (keptFileId != null) {
            order.add(keptFileId);
        }
        ranked.forEach(c -> {
            if (!order.contains(c.fileId())) {
                order.add(c.fileId());
            }
        });
        Set<Long> single = new HashSet<>();
        ranked.forEach(c -> single.add(c.fileId()));
        for (Long fileId : order) {
            OpenSubtitlesReference reference = stored.get(fileId);
            if (reference == null || !single.contains(fileId) || !ledger.contains(fileId) || skipped.contains(fileId)
                || !promotable(reference, SubtitleKind.FORCED, facts)) {
                continue;
            }
            RateComparison.Side fileSide = RateComparison.Side.file();
            RateComparison.Side referenceSide = RateComparison.Side.of(reference);
            RateComparison.Judged<Result> judged = RateComparison.judge(fileSide, referenceSide, filmFps, fileCues,
                RateComparison.originalOf(fileSide), SrtParser.cues(reference.getCuesText()),
                RateComparison.originalOf(referenceSide), (a, b) -> SubtitleComparison.compare(a, b, facts),
                ReferenceWalk.FAILS, ReferenceWalk.AGREES);
            if (!judged.hasVerdict()) {
                LOG.info("Reference {} (file {}) is not promoted: no verdict, {}", reference.getId(), fileId,
                    judged.reason());
                continue;
            }
            if (!ReferenceWalk.looksLikeOtherCut(judged.result(), facts)) {
                return Optional.of(reference);
            }
        }
        return Optional.empty();
    }

    /**
     * The files to try downloading, in order: the film's candidates for this edition's cut, leaving out those that are
     * blocked or already downloads, that this edition has already been compared with (they were judged: full, another
     * cut, or promotable above), and those already stored and not usable as a download of the kind (unreadable, or for
     * forced not forced-sized, or for full with fewer than {@value SubtitleComparison#FULL_LINES} lines).
     *
     * @param ranked the film's single-file candidates in the order for this edition's cut
     * @param skipped the file ids that are blocked or already downloads for this edition
     * @param ledger the file ids this edition has been compared with
     * @param stored the film's stored references by file id (for this IMDb id)
     * @param kind forced or full
     * @param facts the film's facts for the forced-sized test (not used for full)
     * @return the candidates to fetch, best first
     */
    static List<OpenSubtitlesResult> toFetch(List<OpenSubtitlesResult> ranked, Set<Long> skipped, Set<Long> ledger,
                                             Map<Long, OpenSubtitlesReference> stored, SubtitleKind kind,
                                             Facts facts) {
        List<OpenSubtitlesResult> out = new ArrayList<>();
        for (OpenSubtitlesResult candidate : ranked) {
            OpenSubtitlesReference reference = stored.get(candidate.fileId());
            boolean spent = reference != null && reference.isFinal() && !promotable(reference, kind, facts);
            if (!skipped.contains(candidate.fileId()) && !ledger.contains(candidate.fileId()) && !spent) {
                out.add(candidate);
            }
        }
        return out;
    }

    /** How many more fetches an edition may make, given the downloads and blocked files it already has. */
    static int remaining(Collection<?> existingDownloadsAndBlocks) {
        return Math.max(0, MAX_DOWNLOADS - existingDownloadsAndBlocks.size());
    }
}
