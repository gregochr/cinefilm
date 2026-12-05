package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.opensubtitles.OpenSubtitlesReference;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesResult;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesRanking;
import gregochr.cinefilm.opensubtitles.OpenSubtitlesReferenceRepository.ReferenceFacts;
import gregochr.cinefilm.subtitle.ForcedSized.Facts;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.ToIntFunction;
import java.util.stream.Collectors;

/**
 * The rules of phase 3c-1 (forced-timing-reference-plan.md): which editions get a full English reference to measure
 * their forced files against, which OpenSubtitles files may be that reference, and when a stored one is usable. The
 * numbers are starting values; the measurements' log lines are what revisits them. Pure.
 */
final class TimingReferenceRule {

    /** A forced file with fewer cues than this is {@code TOO_FEW} to fit anyway. */
    static final int MIN_FORCED_CUES = TimingFit.MIN_CUES;
    /** A reference needs this many lines (and a forced file with this many or more is full subtitles). */
    static final int FULL_LINES = SubtitleComparison.FULL_LINES;
    /** A reference's last cue must end before the runtime plus this. */
    static final long END_SLACK_MS = 60_000;
    /** With credits detected, a reference's last cue must end after the credits start minus this. */
    static final long CREDITS_SLACK_MS = 10 * 60_000L;
    /** A reference matching fewer than this percentage of a forced file's lines is passed over (decision 38). */
    static final int MIN_SHARE_PERCENT = 30;
    /** A reference whose best fit is further out than this either way is another cut and is passed over. */
    static final long MAX_OFFSET_MS = 30_000;
    /** Reference files kept per film and IMDb id for the timing check. */
    static final int MAX_REFERENCES = 3;
    /** Reference files fetched in one check run. */
    static final int MAX_FETCHES_PER_RUN = 2;
    /** Reference files fetched in one UTC day, so 2d keeps most of the comparison share. */
    static final int MAX_FETCHES_PER_DAY = 2;
    /** The frame rate of the library's films, and how far from it a stated rate may be (in thousandths). */
    static final double TARGET_FPS = 23.976;
    static final int FPS_TOLERANCE_MILLI = 10;

    private TimingReferenceRule() {
    }

    /**
     * One forced file of an edition, as the timing check covers it.
     *
     * @param lines its cue count
     * @param verified true when the owner verified it
     * @param wholeEdition true when it is timed for the whole edition
     */
    record FileFacts(int lines, boolean verified, boolean wholeEdition) {
    }

    /**
     * Whether an edition's forced files get a timing reference. All must hold: it has covered files, one of them has
     * at least {@value #MIN_FORCED_CUES} cues and is forced-sized ({@link ForcedSized}: fewer than {@value #FULL_LINES}
     * cues, or more when the film's facts say so), none is owner-verified, the
     * edition does not play its embedded forced track, the runtime is known, and it is a single part or every file is
     * timed for the whole edition. (The caller has already required the embedded read to be {@code NO_REFERENCE} for
     * every part.)
     *
     * @param files the edition's forced files the timing check covers
     * @param playsEmbedded true when the edition plays its embedded forced track
     * @param runtimeMs the edition's runtime, 0 when a part's length is unknown
     * @param partCount how many original parts the edition has
     * @param facts the film's facts: a long file that is forced-sized for the film counts as a forced file
     * @return true when the edition qualifies
     */
    static boolean qualifies(List<FileFacts> files, boolean playsEmbedded, long runtimeMs, int partCount,
                             Facts facts) {
        return !files.isEmpty()
            && files.stream().anyMatch(f -> f.lines() >= MIN_FORCED_CUES
                && ForcedSized.isForcedSized(f.lines(), facts))
            && files.stream().noneMatch(FileFacts::verified)
            && !playsEmbedded
            && runtimeMs > 0
            && (partCount == 1 || files.stream().allMatch(FileFacts::wholeEdition));
    }

    /**
     * Whether a reference fits a forced file well enough to stop looking: at least 30% of the file's lines matched
     * (integer arithmetic, {@code matched * 100 >= served * 30}) and the best offset is 30 s or less either way. A
     * file with too few lines to fit never matches.
     *
     * @param fit the file's fit against the reference
     * @return true when the walk may stop at this reference
     */
    static boolean matches(TimingFit.Result fit) {
        return fit.servedCount() >= TimingFit.MIN_CUES && fit.verdict() != TimingFit.Verdict.TOO_FEW
            && fit.matchedCount() * 100 >= fit.servedCount() * MIN_SHARE_PERCENT
            && Math.abs(fit.fittedOffsetMs()) <= MAX_OFFSET_MS;
    }

    /**
     * The film's full English candidates a reference may come from, in the order to try them for an edition: single
     * files of a plausible frame rate, best for the edition's cut first, a hearing-impaired file strictly last (a
     * stable sort after {@link OpenSubtitlesRanking#rankForFull}, so that ranking is unchanged for its other callers).
     *
     * @param osFullCandidatesJson the film's stored full candidates
     * @param editionName the edition's name (its cut tags order the candidates)
     * @return the candidates in order
     */
    static List<OpenSubtitlesResult> candidates(String osFullCandidatesJson, String editionName) {
        return OpenSubtitlesRanking.rankForFull(OpenSubtitlesResult.listFromJson(osFullCandidatesJson).stream()
            .filter(c -> c.isSingleFile() && plausibleFps(c)).toList(), editionName)
            .stream().sorted(Comparator.comparing(OpenSubtitlesResult::hearingImpaired)).toList();
    }

    /**
     * The edition's references in order, whatever a stored one is (facts or a full row): first the stored ones among
     * the candidates, in candidate order; then every other stored reference that is a full file ({@link #isFull}),
     * by OpenSubtitles file id. The others are full files the film once had downloaded for another purpose (the forced
     * comparison); their frame rate is unknown, and that is accepted. Whether each is {@link #usable} is the caller's
     * to say. The caller passes only the references stored for the film's current IMDb id.
     *
     * @param candidates the edition's candidates in order (empty when the film has no current full search)
     * @param stored the film's stored references for its current IMDb id by OpenSubtitles file id
     * @param cueCount a stored reference's cue count
     * @param facts the film's facts: a stored file that is forced-sized for the film is not a full file
     * @param <T> the kind of stored reference
     * @return the references in order
     */
    static <T> List<T> references(List<OpenSubtitlesResult> candidates, Map<Long, T> stored,
                                  ToIntFunction<T> cueCount, Facts facts) {
        Set<Long> candidateIds = candidates.stream().map(OpenSubtitlesResult::fileId)
            .collect(Collectors.toCollection(LinkedHashSet::new));
        List<T> ordered = new ArrayList<>();
        candidateIds.stream().map(stored::get).filter(Objects::nonNull).forEach(ordered::add);
        stored.entrySet().stream().filter(e -> !candidateIds.contains(e.getKey())
                && isFull(cueCount.applyAsInt(e.getValue()), facts))
            .sorted(Map.Entry.comparingByKey()).forEach(e -> ordered.add(e.getValue()));
        return ordered;
    }

    /**
     * The usable stored references of an edition ({@link #references}, then {@link #usable}), in that order. A
     * reference that does not know where its last cue ends (stored before that was kept) is not usable here: this is
     * for the playback path, which never parses cue text.
     *
     * @param candidates the edition's candidates in order
     * @param stored the film's stored references' facts for its current IMDb id by OpenSubtitles file id
     * @param runtimeMs the edition's runtime
     * @param creditsStartMs where credits detection put the credits start, or null
     * @param facts the film's facts for the forced-sized test
     * @return the usable references' facts
     */
    static List<ReferenceFacts> usableReferences(List<OpenSubtitlesResult> candidates,
                                                 Map<Long, ReferenceFacts> stored, long runtimeMs,
                                                 Long creditsStartMs, Facts facts) {
        return references(candidates, stored, ReferenceFacts::cueCount, facts).stream()
            .filter(r -> r.lastCueEndMs() != null
                && usable(r.cueCount(), r.lastCueEndMs(), runtimeMs, creditsStartMs, facts)).toList();
    }

    /** True when the file's stated frame rate is unknown or about 23.976 (the library's rate). */
    static boolean plausibleFps(OpenSubtitlesResult candidate) {
        return candidate.fps() == null
            || Math.round(Math.abs(candidate.fps() - TARGET_FPS) * 1000) <= FPS_TOLERANCE_MILLI;
    }

    /**
     * Whether a stored file counts as full subtitles for a film: 300 lines or more, and not forced-sized for it
     * ({@link ForcedSized}; with {@link Facts#NONE}, exactly 300 lines or more).
     *
     * @param lines the file's cue count
     * @param facts the film's facts
     * @return true when the file is a full file
     */
    static boolean isFull(int lines, Facts facts) {
        return !ForcedSized.isForcedSized(lines, facts);
    }

    /**
     * Whether a stored reference can stand for the film: full subtitles (see {@link #isFull}), a last cue ending
     * before the runtime plus
     * 60 s, and, when credits detection found the credits, a last cue ending after the credits start less 10 minutes
     * (so it is neither a short cut nor another film's longer file).
     *
     * @param cueCount the reference's cue count
     * @param lastCueEndMs where its last cue ends
     * @param runtimeMs the edition's runtime
     * @param creditsStartMs where credits detection put the credits start on the edition's timeline, or null
     * @param facts the film's facts for the forced-sized test
     * @return true when usable
     */
    static boolean usable(int cueCount, long lastCueEndMs, long runtimeMs, Long creditsStartMs, Facts facts) {
        return isFull(cueCount, facts) && lastCueEndMs < runtimeMs + END_SLACK_MS
            && (creditsStartMs == null || lastCueEndMs > creditsStartMs - CREDITS_SLACK_MS);
    }

    /** {@link #usable(int, long, long, Long, Facts)} for a stored reference (last cue end from text if not kept). */
    static boolean usable(OpenSubtitlesReference reference, long runtimeMs, Long creditsStartMs, Facts facts) {
        return usable(reference.getCueCount(), lastCueEnd(reference), runtimeMs, creditsStartMs, facts);
    }

    /** Where a reference's last cue ends: the figure kept when it was fetched, else worked out from its text. */
    static long lastCueEnd(OpenSubtitlesReference reference) {
        if (reference.getLastCueEndMs() != null) {
            return reference.getLastCueEndMs();
        }
        return SrtParser.cues(reference.getCuesText()).stream().mapToLong(SubtitleCue::endMs).max().orElse(0);
    }
}
