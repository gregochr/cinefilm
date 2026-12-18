package gregochr.cinefilm.credits;

import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import java.util.ArrayList;
import java.util.List;

/**
 * The analysis of one file, step by step, keeping what each step saw: the active area and peak, the coarse samples,
 * the finder's candidate and, when there is one, its refinement. {@link CreditsDetectionService#detect} runs this and
 * keeps only the result; the diagnostic tool ({@code CreditsExplainMain}) keeps all of it. There is one code path.
 */
public final class CreditsAnalysis {

    /**
     * What the analysis saw.
     *
     * @param area the picture rectangle
     * @param peak the window's peak luma
     * @param samples the coarse samples
     * @param sampleFeatures each coarse sample's measures, in the same order
     * @param candidate what step 1 saw
     * @param refine what step 2 saw, or null when step 1 found no candidate
     * @param result the verdict
     */
    public record Seen(ActiveArea area, int peak, List<CoarseSample> samples,
                       List<FrameFeatures.Explained> sampleFeatures, CreditsFinder.CandidateSeen candidate,
                       CreditsFinder.RefineSeen refine, CreditsResult result) {
    }

    private CreditsAnalysis() {
    }

    /**
     * Analyses one file through an open reader job: the active area from five frames, the coarse samples, the
     * candidate and, when there is one, the dense decode that places the start. The caller closes the job.
     *
     * @param job the frame source (an open reader job, or a bank)
     * @param durationMs the file's length on its timeline
     * @param cueStartsMs the cue starts of the English track, or null when unknown
     * @param rules the thresholds
     * @return everything the steps saw
     * @throws CreditsFrameReader.ReadException when a frame cannot be read
     */
    public static Seen run(CreditsFrames job, long durationMs, List<Long> cueStartsMs, CreditsRules rules) {
        ActiveArea area = ActiveArea.of(job.activeAreaFrames());
        List<TimedFrame> coarse = job.coarseFrames();
        int peak = PeakLuma.of(coarse.stream().map(TimedFrame::frame).toList(), area, rules);
        List<FrameFeatures.Explained> features = coarse.stream()
            .map(c -> FrameFeatures.explain(c.frame(), area, peak, rules)).toList();
        List<CoarseSample> samples = new ArrayList<>(coarse.size());
        for (int i = 0; i < coarse.size(); i++) {
            samples.add(new CoarseSample(coarse.get(i).offsetMs(), features.get(i).frameClass(rules)));
        }
        CreditsFinder.CandidateSeen candidate = CreditsFinder.explainCandidate(samples, durationMs, rules);
        if (candidate.outcome() instanceof CoarseOutcome.Rejected rejected) {
            return new Seen(area, peak, samples, features, candidate, null, rejected.result());
        }
        CoarseOutcome.Candidate found = (CoarseOutcome.Candidate) candidate.outcome();
        CreditsFinder.RefineSeen refine = CreditsFinder.explainRefine(found, job.denseFrames(found.startMs()), area,
            peak, cueStartsMs, rules);
        return new Seen(area, peak, samples, features, candidate, refine, refine.result());
    }
}
