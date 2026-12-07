package gregochr.cinefilm.subtitle.drift;

import java.util.List;

/**
 * The frozen drift measure ({@code subtitle-drift-check-plan.md}, "The measure"), ported exactly from the kit's
 * {@code drift.py} and the parts of {@code soundfit.py} it uses. For k in {1, 23.976/25, 25/23.976} a cue at t goes
 * to k*t + c; f(k) is the share of the cues' time over speech labelled foreign, at the offset within c +- 2 s (100 ms
 * steps) where foreign minus English speech under the cues is highest. The file is flagged when f(k-hat) >= 0.20 and
 * f(k-hat) - f(1) >= 0.12. Everything is on a 10 ms bin timeline; Python's {@code round} is half-to-even, so
 * {@link Math#rint} is used wherever the kit rounds. Nothing here is tuned: a change is a new instrument.
 */
public final class DriftMeasure {

    /** f(k-hat) must reach this. */
    public static final double F_MIN = 0.20;
    /** f(k-hat) must exceed f(1) by this. */
    public static final double GAIN_MIN = 0.12;
    /** A file with fewer cues is not measured. */
    public static final int MIN_CUES = 8;

    private static final int BIN_MS = 10;
    private static final int LOCAL_BINS = 200;
    private static final int STEP_BINS = 10;
    // LABEL_DEFAULTS of the kit's soundfit.py
    private static final double EN_HI = 0.7;
    private static final double EN_LO = 0.15;
    private static final long MIN_LEN_MS = 1000;
    private static final double MIN_VAD = 0.5;
    private static final double MAX_NO_SPEECH = 0.6;

    private DriftMeasure() {
    }

    /**
     * Measures one file.
     *
     * @param cues the cues as the server plays them
     * @param offsetMs the offset c the file plays with, in ms
     * @param stretches the film's speech map
     * @return the result; {@link DriftResult#NOT_MEASURED} when there are fewer than {@link #MIN_CUES} cues
     */
    public static DriftResult measure(List<CueSpan> cues, long offsetMs, List<SpeechStretch> stretches) {
        if (cues.size() < MIN_CUES) {
            return DriftResult.NOT_MEASURED;
        }
        Timeline timeline = new Timeline(stretches);
        double shareOne = shareAt(cues, timeline, offsetMs, 1.0);
        double shareSlow = shareAt(cues, timeline, offsetMs, DriftDirection.SLOW_TO_FAST.k());
        double shareFast = shareAt(cues, timeline, offsetMs, DriftDirection.FAST_TO_SLOW.k());
        DriftDirection khat = shareFast > shareSlow ? DriftDirection.FAST_TO_SLOW : DriftDirection.SLOW_TO_FAST;
        double shareKhat = khat == DriftDirection.SLOW_TO_FAST ? shareSlow : shareFast;
        boolean flagged = shareKhat >= F_MIN && shareKhat - shareOne >= GAIN_MIN;
        return new DriftResult(true, shareOne, shareSlow, shareFast, khat, flagged);
    }

    private static double shareAt(List<CueSpan> cues, Timeline tl, long offsetMs, double k) {
        int count = cues.size();
        long[] starts = new long[count];
        long[] ends = new long[count];
        long total = 0;
        for (int i = 0; i < count; i++) {
            CueSpan cue = cues.get(i);
            long start = bin(Math.rint(cue.startMs() * k));
            starts[i] = start;
            ends[i] = Math.max(bin(Math.rint(cue.endMs() * k)), start + 1);
            total += ends[i] - start;
        }
        long centre = (long) Math.rint((double) offsetMs / BIN_MS);
        int steps = 2 * LOCAL_BINS / STEP_BINS + 1;
        long[] shifts = new long[steps];
        long[] scores = new long[steps];
        for (int i = 0; i < steps; i++) {
            shifts[i] = centre - LOCAL_BINS + (long) i * STEP_BINS;
            scores[i] = tl.numerator(tl.pb, starts, ends, shifts[i]);
        }
        int best = best(shifts, scores);
        return (double) tl.numerator(tl.pf, starts, ends, shifts[best]) / total;
    }

    /** The kit's {@code _cue_bins} rounding: floor(ms / 10 + 0.5). */
    private static long bin(double ms) {
        return (long) Math.floor(ms / BIN_MS + 0.5);
    }

    /** The index of the best score; on a plateau of equal scores, the middle of the run (ties: smaller shift). */
    private static int best(long[] shifts, long[] scores) {
        int best = 0;
        for (int i = 1; i < shifts.length; i++) {
            boolean higher = scores[i] > scores[best];
            boolean tiedNearer = scores[i] == scores[best] && Math.abs(shifts[i]) < Math.abs(shifts[best]);
            if (higher || tiedNearer) {
                best = i;
            }
        }
        int lo = best;
        int hi = best;
        while (lo > 0 && scores[lo - 1] == scores[best]) {
            lo--;
        }
        while (hi < shifts.length - 1 && scores[hi + 1] == scores[best]) {
            hi++;
        }
        return (lo + hi) / 2;
    }

    private static boolean isSpeech(SpeechStretch s) {
        if (s.pEn() == null || s.endMs() - s.startMs() < MIN_LEN_MS) {
            return false;
        }
        if (s.vadP() != null && s.vadP() < MIN_VAD) {
            return false;
        }
        return s.noSpeechP() == null || s.noSpeechP() <= MAX_NO_SPEECH;
    }

    private static int binCeil(long ms) {
        return (int) Math.floorDiv(ms + BIN_MS - 1, BIN_MS);
    }

    /** Prefix sums over 10 ms bins: pb (foreign minus English), pf (foreign only). Later stretches overwrite. */
    private static final class Timeline {

        private final int n;
        private final int[] pb;
        private final int[] pf;

        Timeline(List<SpeechStretch> stretches) {
            int max = 0;
            for (SpeechStretch s : stretches) {
                max = Math.max(max, binCeil(s.endMs()));
            }
            n = max + 2;
            int[] b = new int[n];
            int[] f = new int[n];
            for (SpeechStretch s : stretches) {
                int lo = (int) Math.floorDiv(s.startMs(), BIN_MS);
                int hi = binCeil(s.endMs());
                boolean speech = isSpeech(s);
                int english = speech && s.pEn() >= EN_HI ? 1 : 0;
                int foreign = speech && s.pEn() <= EN_LO ? 1 : 0;
                for (int i = lo; i < hi; i++) {
                    b[i] = foreign - english;
                    f[i] = foreign;
                }
            }
            pb = prefix(b);
            pf = prefix(f);
        }

        private static int[] prefix(int[] values) {
            int[] out = new int[values.length + 1];
            for (int i = 0; i < values.length; i++) {
                out[i + 1] = out[i] + values[i];
            }
            return out;
        }

        /** Sum over cues of prefix[e+shift] - prefix[s+shift], each index clamped to the timeline. */
        long numerator(int[] prefix, long[] starts, long[] ends, long shift) {
            long total = 0;
            for (int i = 0; i < starts.length; i++) {
                total += prefix[clamp(ends[i] + shift)] - prefix[clamp(starts[i] + shift)];
            }
            return total;
        }

        private int clamp(long index) {
            return (int) Math.min(Math.max(index, 0), n);
        }
    }
}
