package gregochr.cinefilm.credits;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Decides whether a stretch of dense frames (two a second) looks like credits moving. Still text that never moves or
 * changes (an epilogue card, a starfield, candles) is neither kind.
 */
public final class CreditsMotion {

    /** The kind of movement seen. */
    public enum Kind {
        /** Rows of text shifting up by a steady number of pixels per frame. */
        CRAWL,
        /** Static text that changes abruptly at least twice. */
        CARDS,
        /** Neither. */
        NONE
    }

    /**
     * What was seen and where it begins.
     *
     * @param kind the kind of movement
     * @param startIndex the index in the analysed frames where the movement begins: the first frame of the first
     *     pair that moves at the crawl's steady shift, or the frame where the first card change lands; -1 for none
     */
    public record Motion(Kind kind, int startIndex) {
    }

    /**
     * One pair of consecutive frames the crawl test looked at (a pair with no bright pixel in either is skipped).
     *
     * @param index the first frame of the pair
     * @param bothText whether both frames were text on dark
     * @param shift the upward shift in pixels found, or 0 when none matched
     * @param bestShift the shift with the smallest relative error, matched or not
     * @param bestError that smallest relative error
     * @param stillError the relative error with no shift
     */
    public record CrawlPair(int index, boolean bothText, int shift, int bestShift, double bestError,
                            double stillError) {
    }

    /**
     * What the crawl test saw.
     *
     * @param informativePairs the pairs with a bright pixel in either frame
     * @param pairs those pairs
     * @param movingTextPairs the text pairs with a shift found
     * @param medianShift the median of their shifts (0 when none)
     * @param steadyPairs how many of them are within one pixel of the median (0 when the test stopped early)
     * @param startIndex the crawl's start, or -1
     */
    public record Crawl(int informativePairs, List<CrawlPair> pairs, int movingTextPairs, int medianShift,
                        long steadyPairs, int startIndex) {
    }

    /**
     * One pair of text frames the cards test compared (consecutive text frames, black cuts between them ignored).
     *
     * @param from the earlier frame
     * @param to the later frame
     * @param changedPixels the pixels that changed more than the change limit
     * @param brightMax the larger of the two frames' bright pixel counts
     * @param changed whether enough of the picture changed
     * @param counted whether this pair started a card change event
     */
    public record CardPair(int from, int to, long changedPixels, long brightMax, boolean changed, boolean counted) {
    }

    /**
     * What the cards test saw.
     *
     * @param stillPairs the consecutive pairs that hardly changed
     * @param changes the card change events counted
     * @param firstChangeIndex the frame of the first event, or -1
     * @param textPairs the text pairs compared
     * @param startIndex the cards' start, or -1 when it is not cards
     */
    public record Cards(int stillPairs, int changes, int firstChangeIndex, List<CardPair> textPairs,
                        int startIndex) {
    }

    /**
     * Everything {@link #analyse} computed. The crawl is null when the test never ran (too few frames, or not mostly
     * text); the cards are null when the crawl was found or the test never ran.
     *
     * @param frameCount the frames given
     * @param classes each frame's class (empty when there were too few frames)
     * @param textFrames the frames that are text on dark
     * @param nonPictureFrames the frames that are not picture
     * @param mostlyText whether enough of them were
     * @param crawl the crawl test, or null
     * @param cards the cards test, or null
     * @param motion the result
     */
    public record Explained(int frameCount, List<FrameClass> classes, long textFrames, long nonPictureFrames,
                            boolean mostlyText, Crawl crawl, Cards cards, Motion motion) {
    }

    private static final Motion NO_MOTION = new Motion(Kind.NONE, -1);

    private CreditsMotion() {
    }

    /**
     * Looks for a crawl or for cards.
     *
     * @param frames consecutive frames, oldest first, all the same size
     * @param area the picture rectangle to measure in
     * @param peak the window's peak luma
     * @param rules the thresholds
     * @return the kind of movement, or {@link Kind#NONE}
     */
    public static Kind detect(List<GreyFrame> frames, ActiveArea area, int peak, CreditsRules rules) {
        return analyse(frames, area, peak, rules).kind();
    }

    /**
     * Looks for a crawl or for cards and says where the movement begins, so a still card held before it is never
     * counted.
     *
     * @param frames consecutive frames, oldest first, all the same size
     * @param area the picture rectangle to measure in
     * @param peak the window's peak luma
     * @param rules the thresholds
     * @return the kind of movement and the index where it begins
     */
    public static Motion analyse(List<GreyFrame> frames, ActiveArea area, int peak, CreditsRules rules) {
        return explain(frames, area, peak, rules).motion();
    }

    /**
     * {@link #analyse} with every measure it made. {@code analyse} is this, less the measures: one code path.
     *
     * @param frames consecutive frames, oldest first, all the same size
     * @param area the picture rectangle to measure in
     * @param peak the window's peak luma
     * @param rules the thresholds
     * @return the measures and the motion
     */
    public static Explained explain(List<GreyFrame> frames, ActiveArea area, int peak, CreditsRules rules) {
        if (frames.size() < rules.motionMinFrames()) {
            return new Explained(frames.size(), List.of(), 0, 0, false, null, null, NO_MOTION);
        }
        List<FrameClass> classes = new ArrayList<>(frames.size());
        int[] textLimits = new int[frames.size()];
        for (int i = 0; i < frames.size(); i++) {
            FrameFeatures.Explained measured = FrameFeatures.explain(frames.get(i), area, peak, rules);
            classes.add(measured.frameClass(rules));
            textLimits[i] = measured.textLimit();
        }
        long text = classes.stream().filter(c -> c == FrameClass.TEXT_ON_DARK).count();
        long nonPicture = classes.stream().filter(c -> c != FrameClass.PICTURE).count();
        boolean mostlyText = nonPicture >= classes.size() * rules.motionMinNonPictureShare()
            && text >= classes.size() * rules.motionMinTextShare();
        if (!mostlyText) {
            return new Explained(frames.size(), classes, text, nonPicture, false, null, null, NO_MOTION);
        }
        List<int[]> profiles = new ArrayList<>(frames.size());
        for (int i = 0; i < frames.size(); i++) {
            profiles.add(rowProfile(frames.get(i), area, rules.motionFrameTextLimit() == 1 ? textLimits[i] : peak,
                rules));
        }
        Crawl crawl = crawl(profiles, classes, area.height(), rules);
        if (crawl.startIndex() >= 0) {
            return new Explained(frames.size(), classes, text, nonPicture, true, crawl, null,
                new Motion(Kind.CRAWL, crawl.startIndex()));
        }
        Cards cards = cards(frames, classes, area, peak, rules);
        Motion motion = cards.startIndex() >= 0 ? new Motion(Kind.CARDS, cards.startIndex()) : NO_MOTION;
        return new Explained(frames.size(), classes, text, nonPicture, true, crawl, cards, motion);
    }

    /** Bright pixels per row inside the area (against the given limit), smoothed over three rows. */
    private static int[] rowProfile(GreyFrame frame, ActiveArea area, int limit, CreditsRules rules) {
        double brightLimit = rules.brightFraction() * limit;
        int[] profile = new int[area.height()];
        for (int row = 0; row < area.height(); row++) {
            int count = 0;
            for (int x = area.left(); x < area.left() + area.width(); x++) {
                if (frame.luma(x, area.top() + row) > brightLimit) {
                    count++;
                }
            }
            profile[row] = count;
        }
        return smooth(profile);
    }

    /** Each count plus its neighbours above and below, so text moving by a fraction of a pixel still matches. */
    private static int[] smooth(int[] profile) {
        int[] smoothed = new int[profile.length];
        for (int row = 0; row < profile.length; row++) {
            smoothed[row] = profile[row] + (row > 0 ? profile[row - 1] : 0)
                + (row + 1 < profile.length ? profile[row + 1] : 0);
        }
        return smoothed;
    }

    /** The crawl test: the steady shift of the text pairs, and the first frame of the first pair that moves. */
    private static Crawl crawl(List<int[]> profiles, List<FrameClass> classes, int height,
                              CreditsRules rules) {
        int maxShift = Math.max(1, (int) (height * rules.crawlMaxShiftShare()));
        List<CrawlPair> pairs = new ArrayList<>();
        List<Integer> shifts = new ArrayList<>();
        List<Integer> pairStarts = new ArrayList<>();
        for (int i = 1; i < profiles.size(); i++) {
            int[] before = profiles.get(i - 1);
            int[] after = profiles.get(i);
            if (sum(before) + sum(after) == 0) {
                continue;
            }
            CrawlPair pair = matchingShift(i - 1, before, after, maxShift, rules,
                classes.get(i - 1) == FrameClass.TEXT_ON_DARK && classes.get(i) == FrameClass.TEXT_ON_DARK);
            pairs.add(pair);
            if (pair.shift() > 0 && pair.bothText()) {
                shifts.add(pair.shift());
                pairStarts.add(i - 1);
            }
        }
        int informative = pairs.size();
        if (shifts.isEmpty() || shifts.size() < informative * rules.crawlMinMovingShare()) {
            return new Crawl(informative, pairs, shifts.size(), 0, 0, -1);
        }
        List<Integer> sorted = new ArrayList<>(shifts);
        Collections.sort(sorted);
        int median = sorted.get(sorted.size() / 2);
        int tolerance = rules.crawlSteadyTolerancePx();
        long steady = shifts.stream().filter(s -> Math.abs(s - median) <= tolerance).count();
        if (steady < shifts.size() * rules.crawlSteadyShare()) {
            return new Crawl(informative, pairs, shifts.size(), median, steady, -1);
        }
        int first = 0;
        while (Math.abs(shifts.get(first) - median) > tolerance) {
            first++;
        }
        return new Crawl(informative, pairs, shifts.size(), median, steady, pairStarts.get(first));
    }

    /** The upward shift in pixels that turns {@code before} into {@code after} (0 when none does), and the errors. */
    private static CrawlPair matchingShift(int index, int[] before, int[] after, int maxShift,
                                           CreditsRules rules, boolean bothText) {
        double still = relativeError(before, after, 0);
        double[] errors = new double[maxShift + 1];
        int best = 0;
        double bestError = Double.MAX_VALUE;
        for (int shift = 1; shift <= maxShift; shift++) {
            errors[shift] = relativeError(before, after, shift);
            if (errors[shift] < bestError) {
                bestError = errors[shift];
                best = shift;
            }
        }
        if (rules.crawlAliasGuard() > 0) {
            double allowed = bestError * (1 + rules.crawlAliasGuard());
            for (int shift = 1; shift < best; shift++) {
                if (errors[shift] <= allowed) {
                    best = shift;
                    bestError = errors[shift];
                    break;
                }
            }
        }
        boolean matches = bestError <= rules.crawlMatchMaxError()
            && bestError < rules.crawlBetterThanStill() * still;
        return new CrawlPair(index, bothText, matches ? best : 0, best, bestError, still);
    }

    /** How badly {@code after[y]} differs from {@code before[y + shift]}, from 0 (identical) to 1. */
    private static double relativeError(int[] before, int[] after, int shift) {
        long difference = 0;
        long total = 0;
        for (int y = 0; y + shift < before.length; y++) {
            difference += Math.abs(after[y] - before[y + shift]);
            total += after[y] + before[y + shift];
        }
        return total == 0 ? 1.0 : (double) difference / total;
    }

    /**
     * The cards test: the frame where the first card change lands (the start, when it is cards). A change counts only
     * between two text frames, with at most black cuts between them: going into or out of picture never does. Changes
     * on consecutive frames are one event (a fade or a crawl), not several cards. A pair changes when at least
     * {@code CARD_CHANGE_MIN_SHARE} of the picture changed; the run of consecutive changed pairs counts as a card
     * change only when one of its pairs changed more than half of the larger frame's bright pixels (above the same
     * limit): a window switching or a figure stepping changes a fraction of the text.
     */
    private static Cards cards(List<GreyFrame> frames, List<FrameClass> classes, ActiveArea area, int peak,
                               CreditsRules rules) {
        double limit = rules.cardChangeDiffFraction() * peak;
        double pixels = (double) area.width() * area.height();
        int still = 0;
        for (int i = 1; i < frames.size(); i++) {
            if (changedPixels(frames.get(i - 1), frames.get(i), area, limit) / pixels
                <= rules.cardStillMaxShare()) {
                still++;
            }
        }
        List<CardPair> pairs = new ArrayList<>();
        long[] bright = new long[frames.size()];
        Arrays.fill(bright, -1);
        int changes = 0;
        int firstChange = -1;
        List<Integer> recentText = new ArrayList<>();
        boolean lastChanged = false;
        boolean runCounted = false;
        for (int i = 0; i < frames.size(); i++) {
            FrameClass frameClass = classes.get(i);
            if (frameClass == FrameClass.PICTURE) {
                recentText.clear();
                lastChanged = false;
                runCounted = false;
            } else if (frameClass == FrameClass.TEXT_ON_DARK) {
                if (recentText.size() >= rules.cardFadePairs()) {
                    int previousText = recentText.get(recentText.size() - rules.cardFadePairs());
                    long changedCount = changedPixels(frames.get(previousText), frames.get(i), area, limit);
                    boolean changed = changedCount / pixels >= rules.cardChangeMinShare();
                    long brightMax = Math.max(brightOf(bright, frames, previousText, area, limit),
                        brightOf(bright, frames, i, area, limit));
                    boolean counted = false;
                    if (changed) {
                        if (!lastChanged) {
                            runCounted = false;
                        }
                        // A run of consecutive changes is one event, however small some of its pairs are; it counts
                        // as a card change when any pair in it replaces more than half of the text.
                        if (!runCounted && changedCount > rules.cardChangeTextShare() * brightMax) {
                            changes++;
                            runCounted = true;
                            counted = true;
                            if (firstChange < 0) {
                                firstChange = i;
                            }
                        }
                    } else {
                        runCounted = false;
                    }
                    pairs.add(new CardPair(previousText, i, changedCount, brightMax, changed, counted));
                    lastChanged = changed;
                }
                recentText.add(i);
            }
        }
        boolean cards = changes >= rules.cardMinChanges()
            && still >= (frames.size() - 1) * rules.cardMinStillShare();
        return new Cards(still, changes, firstChange, pairs, cards ? firstChange : -1);
    }

    /** The frame's bright pixel count, scanned the first time it is asked for and kept in the cache. */
    private static long brightOf(long[] cache, List<GreyFrame> frames, int index, ActiveArea area, double limit) {
        if (cache[index] < 0) {
            cache[index] = brightPixels(frames.get(index), area, limit);
        }
        return cache[index];
    }

    /** Pixels above the limit: the text a card change has to replace. */
    private static long brightPixels(GreyFrame frame, ActiveArea area, double limit) {
        long count = 0;
        for (int y = area.top(); y < area.top() + area.height(); y++) {
            for (int x = area.left(); x < area.left() + area.width(); x++) {
                if (frame.luma(x, y) > limit) {
                    count++;
                }
            }
        }
        return count;
    }

    private static long changedPixels(GreyFrame a, GreyFrame b, ActiveArea area, double limit) {
        long count = 0;
        for (int y = area.top(); y < area.top() + area.height(); y++) {
            for (int x = area.left(); x < area.left() + area.width(); x++) {
                if (Math.abs(a.luma(x, y) - b.luma(x, y)) > limit) {
                    count++;
                }
            }
        }
        return count;
    }

    private static long sum(int[] values) {
        long total = 0;
        for (int value : values) {
            total += value;
        }
        return total;
    }
}
