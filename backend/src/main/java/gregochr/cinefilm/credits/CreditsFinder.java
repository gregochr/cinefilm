package gregochr.cinefilm.credits;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Finds where the end credits start, in two pure steps that phase 1b feeds with real frames:
 *
 * <ol>
 *   <li>{@link #findCandidate} walks back from the end of the window over coarse classified samples (one every
 *       5 seconds) and finds the run of black and text on a dark screen that could be the credits.</li>
 *   <li>{@link #refine} looks at dense frames (two a second) from just before that candidate, confirms the text moves,
 *       places the start to the half second and checks it against the dialogue when the cue times are known.</li>
 * </ol>
 *
 * Every rule is biased to "late or nothing".
 */
public final class CreditsFinder {

    /** How the reason of a found crawl begins; the time follows. {@link CreditsApply} reads it back. */
    public static final String CRAWL_OPENING = "Text on a dark screen moves up steadily from ";
    /** How the reason of a found run of cards begins; the time follows. {@link CreditsApply} reads it back. */
    public static final String CARD_OPENING = "Cards of text on a dark screen change from ";

    private CreditsFinder() {
    }

    /**
     * Step 1: the candidate start of the credits run. Walking back from the end, picture gaps of up to 120 seconds
     * are allowed (mid- and post-credits scenes); the run must last at least 60 seconds with at least 30 seconds of
     * text on dark. A single leading card followed by picture ("Ten years later") is not part of the run.
     *
     * @param samples the coarse samples, one every 5 seconds
     * @param windowEndMs the end of the window (normally the end of the file)
     * @param rules the thresholds
     * @return the candidate, or the {@code NOT_FOUND} result saying why not
     */
    public static CoarseOutcome findCandidate(List<CoarseSample> samples, long windowEndMs,
                                              CreditsRules rules) {
        return explainCandidate(samples, windowEndMs, rules).outcome();
    }

    /**
     * What step 1 saw. Indexes are into the samples sorted by offset, -1 where the step stopped before it got there.
     *
     * @param sampleCount the samples given
     * @param lastCreditsLike the last sample that is black or text on dark
     * @param runFirst the first sample of the run walking back from it, before leading cards are dropped
     * @param first the first sample of the run after a leading card followed by picture is dropped
     * @param spanMs the run's length
     * @param textMs the text on dark in the run
     * @param outcome what step 1 concluded
     */
    public record CandidateSeen(int sampleCount, int lastCreditsLike, int runFirst, int first, long spanMs,
                                long textMs, CoarseOutcome outcome) {
    }

    /**
     * Step 1 with what it saw. {@link #findCandidate} is this, less what it saw: one code path.
     *
     * @param samples the coarse samples, one every 5 seconds
     * @param windowEndMs the end of the window (normally the end of the file)
     * @param rules the thresholds
     * @return what the step saw and concluded
     */
    public static CandidateSeen explainCandidate(List<CoarseSample> samples, long windowEndMs,
                                                CreditsRules rules) {
        List<CoarseSample> sorted = samples.stream().sorted(Comparator.comparingLong(CoarseSample::offsetMs)).toList();
        int count = sorted.size();
        int last = -1;
        for (int i = sorted.size() - 1; i >= 0 && last < 0; i--) {
            if (isCreditsLike(sorted.get(i))) {
                last = i;
            }
        }
        if (last < 0) {
            return new CandidateSeen(count, -1, -1, -1, 0, 0,
                rejected("The ending has no black screen and no text on a dark screen"));
        }
        long trailingPicture = windowEndMs - (sorted.get(last).offsetMs() + CreditsTuning.SAMPLE_MS);
        if (trailingPicture > rules.maxPictureGapMs()) {
            return new CandidateSeen(count, last, -1, -1, 0, 0,
                rejected("The last " + duration(trailingPicture) + " of the film is picture, not credits"));
        }
        int first = last;
        for (int i = last - 1; i >= 0; i--) {
            if (!isCreditsLike(sorted.get(i))) {
                continue;
            }
            long gap = sorted.get(first).offsetMs() - (sorted.get(i).offsetMs() + CreditsTuning.SAMPLE_MS);
            if (gap > rules.maxPictureGapMs()) {
                break;
            }
            first = i;
        }
        int runFirst = first;
        first = skipLeadingCards(sorted, first, last);

        long spanMs = sorted.get(last).offsetMs() + CreditsTuning.SAMPLE_MS - sorted.get(first).offsetMs();
        if (spanMs < rules.minRunMs()) {
            return new CandidateSeen(count, last, runFirst, first, spanMs, 0,
                rejected("Black or text on a dark screen lasts only " + duration(spanMs)
                    + ", and credits last at least a minute"));
        }
        long textMs = 0;
        for (int i = first; i <= last; i++) {
            if (sorted.get(i).frameClass() == FrameClass.TEXT_ON_DARK) {
                textMs += CreditsTuning.SAMPLE_MS;
            }
        }
        if (textMs < rules.minTextMs()) {
            return new CandidateSeen(count, last, runFirst, first, spanMs, textMs,
                rejected("The ending is mostly black, with only " + duration(textMs)
                    + " of text on a dark screen"));
        }
        return new CandidateSeen(count, last, runFirst, first, spanMs, textMs,
            new CoarseOutcome.Candidate(sorted.get(first).offsetMs()));
    }

    /**
     * Step 2: confirms the candidate and places the start. A crawl or cards must begin within the dense frames
     * (30 second windows tried every 5 seconds from the first text on dark); the start is where that movement begins,
     * never an earlier still card. At most 10 seconds of black right before it count as the start (the fade). Then,
     * when the film's English cue starts are known, dialogue continuing more than 30 seconds past the start (cues
     * after a 120 second silence ignored) makes the result unsure.
     *
     * @param candidate the coarse step's candidate
     * @param dense frames at two a second from 10 seconds before the candidate, oldest first
     * @param area the picture rectangle
     * @param peak the window's peak luma
     * @param cueStartsMs the cue start offsets (ms in the file) of the English subtitle track, or null when unknown
     * @param rules the thresholds
     * @return the verdict with its offset (to the half second) and reasons
     */
    public static CreditsResult refine(CoarseOutcome.Candidate candidate, List<DenseFrame> dense, ActiveArea area,
                                       int peak, List<Long> cueStartsMs, CreditsRules rules) {
        return explainRefine(candidate, dense, area, peak, cueStartsMs, rules).result();
    }

    /**
     * One window the motion test tried.
     *
     * @param startIndex the dense frame the window starts at
     * @param startMs that frame's offset
     * @param frameCount the frames in the window
     * @param explained what the motion test saw
     */
    public record MotionWindow(int startIndex, long startMs, int frameCount, CreditsMotion.Explained explained) {
    }

    /**
     * What step 2 saw. Indexes are into the dense frames sorted by offset, -1 where the step stopped before it got
     * there.
     *
     * @param offsetsMs the offsets of the dense frames, sorted
     * @param features each dense frame's measures
     * @param from the first non-picture frame from 5 seconds before the candidate
     * @param textAt the first text on dark frame from there
     * @param windows the motion windows tried, in order; the last one found the motion when {@code motionAt} is set
     * @param motionAt the dense frame where the motion begins
     * @param blackAt the first frame of the black run right before the motion (the leading black step)
     * @param startMs the start placed, or -1 when the step stopped before placing one
     * @param lastDialogueMs the last cue of the conversation running on from the start, or -1 when not looked at
     * @param result the verdict
     */
    public record RefineSeen(List<Long> offsetsMs, List<FrameFeatures.Explained> features, int from, int textAt,
                             List<MotionWindow> windows, int motionAt, int blackAt, long startMs, long lastDialogueMs,
                             CreditsResult result) {
    }

    /**
     * Step 2 with what it saw. {@link #refine} is this, less what it saw: one code path.
     *
     * @param candidate the coarse step's candidate
     * @param dense frames at two a second from 10 seconds before the candidate
     * @param area the picture rectangle
     * @param peak the window's peak luma
     * @param cueStartsMs the cue start offsets of the English subtitle track, or null when unknown
     * @param rules the thresholds
     * @return what the step saw and concluded
     */
    public static RefineSeen explainRefine(CoarseOutcome.Candidate candidate, List<DenseFrame> dense,
                                           ActiveArea area, int peak, List<Long> cueStartsMs,
                                           CreditsRules rules) {
        List<DenseFrame> frames = dense.stream().sorted(Comparator.comparingLong(DenseFrame::offsetMs)).toList();
        List<Long> offsets = frames.stream().map(DenseFrame::offsetMs).toList();
        List<FrameFeatures.Explained> features = new ArrayList<>(frames.size());
        List<FrameClass> classes = new ArrayList<>(frames.size());
        for (DenseFrame frame : frames) {
            FrameFeatures.Explained explained = FrameFeatures.explain(frame.frame(), area, peak, rules);
            features.add(explained);
            classes.add(explained.frameClass(rules));
        }
        int from = firstIndex(frames, classes, candidate.startMs() - CreditsTuning.SAMPLE_MS);
        int textAt = -1;
        for (int i = Math.max(from, 0); from >= 0 && i < frames.size() && textAt < 0; i++) {
            if (classes.get(i) == FrameClass.TEXT_ON_DARK) {
                textAt = i;
            }
        }
        if (textAt < 0) {
            return new RefineSeen(offsets, features, from, -1, List.of(), -1, -1, -1, -1,
                CreditsResult.unsure(candidate.startMs(),
                    "Looking closely at the start of the credits found no text on a dark screen"));
        }
        List<MotionWindow> windows = new ArrayList<>();
        CreditsMotion.Motion motion = null;
        int motionAt = -1;
        for (int windowStart = textAt; windowStart < frames.size() && motion == null;
             windowStart += CreditsTuning.MOTION_WINDOW_STEP_FRAMES) {
            long windowMs = frames.get(windowStart).offsetMs();
            List<GreyFrame> window = new ArrayList<>();
            for (int i = windowStart; i < frames.size()
                && frames.get(i).offsetMs() < windowMs + CreditsTuning.MOTION_WINDOW_MS; i++) {
                window.add(frames.get(i).frame());
            }
            CreditsMotion.Explained explained = CreditsMotion.explain(window, area, peak, rules);
            windows.add(new MotionWindow(windowStart, windowMs, window.size(), explained));
            CreditsMotion.Motion seen = explained.motion();
            if (seen.kind() != CreditsMotion.Kind.NONE) {
                motion = seen;
                motionAt = windowStart + seen.startIndex();
            }
        }
        if (motion == null) {
            return new RefineSeen(offsets, features, from, textAt, windows, -1, -1, -1, -1,
                CreditsResult.unsure(candidate.startMs(), "Text on a dark screen, but it never moves"));
        }

        long motionMs = frames.get(motionAt).offsetMs();
        int black = motionAt;
        while (black - 1 >= from && classes.get(black - 1) == FrameClass.BLACK) {
            black--;
        }
        long startMs = motionMs - frames.get(black).offsetMs() <= CreditsTuning.MAX_LEADING_BLACK_MS
            ? frames.get(black).offsetMs() : motionMs;

        long lastDialogue = lastDialogueMs(startMs, cueStartsMs);
        if (lastDialogue - startMs > CreditsTuning.MAX_DIALOGUE_AFTER_START_MS) {
            return new RefineSeen(offsets, features, from, textAt, windows, motionAt, black, startMs, lastDialogue,
                CreditsResult.unsure(startMs, "Someone is still talking " + duration(lastDialogue - startMs)
                    + " after the credits seem to start"));
        }
        String what = motion.kind() == CreditsMotion.Kind.CRAWL
            ? CRAWL_OPENING + clock(startMs)
            : CARD_OPENING + clock(startMs);
        return new RefineSeen(offsets, features, from, textAt, windows, motionAt, black, startMs, lastDialogue,
            CreditsResult.found(startMs, what));
    }

    private static boolean isCreditsLike(CoarseSample sample) {
        return sample.frameClass() != FrameClass.PICTURE;
    }

    /** Drops a single black or text sample followed by picture from the front of the run. */
    private static int skipLeadingCards(List<CoarseSample> samples, int first, int last) {
        int start = first;
        while (start < last && !isCreditsLike(samples.get(start + 1))) {
            int next = start + 1;
            while (!isCreditsLike(samples.get(next))) {
                next++;
            }
            start = next;
        }
        return start;
    }

    /** The first non-picture dense frame at or after the offset, or -1. */
    private static int firstIndex(List<DenseFrame> frames, List<FrameClass> classes, long fromMs) {
        for (int i = 0; i < frames.size(); i++) {
            if (frames.get(i).offsetMs() >= fromMs && classes.get(i) != FrameClass.PICTURE) {
                return i;
            }
        }
        return -1;
    }

    /** The last cue that still belongs to the conversation running on from the start, or the start itself. */
    private static long lastDialogueMs(long startMs, List<Long> cueStartsMs) {
        if (cueStartsMs == null) {
            return startMs;
        }
        long last = startMs;
        for (long cue : cueStartsMs.stream().sorted().toList()) {
            if (cue < startMs) {
                continue;
            }
            if (cue - last > CreditsTuning.DIALOGUE_GAP_MS) {
                break;
            }
            last = cue;
        }
        return last;
    }

    private static CoarseOutcome rejected(String reason) {
        return new CoarseOutcome.Rejected(CreditsResult.notFound(reason));
    }

    /** Whole seconds under two minutes, otherwise rounded minutes. */
    private static String duration(long ms) {
        long seconds = ms / 1000;
        return seconds < 120 ? seconds + " s" : Math.round(seconds / 60.0) + " min";
    }

    private static String clock(long ms) {
        long totalSeconds = ms / 1000;
        return String.format("%d:%02d:%02d", totalSeconds / 3600, totalSeconds / 60 % 60, totalSeconds % 60);
    }
}
