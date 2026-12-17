package gregochr.cinefilm.credits;

import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import java.util.List;

/**
 * Where the analysis gets its pictures: the three reads {@link CreditsAnalysis#run} makes. The server's source is
 * {@link CreditsFrameReader.Job} (ffmpeg on the film file); the tuning tools read the same pictures from a bank
 * that was decoded once ({@code CreditsBank}).
 */
public interface CreditsFrames {

    /** The five frames the active area is measured on. */
    List<GreyFrame> activeAreaFrames();

    /** One frame every {@link CreditsTuning#SAMPLE_MS} across the window, each with its offset. */
    List<TimedFrame> coarseFrames();

    /**
     * Two frames a second for 5 minutes from 10 seconds before the candidate, clamped to the file. A frame's offset
     * is the start of the range plus its index times 500 ms.
     *
     * @param candidateMs the offset of the candidate the finder found
     * @return the frames, in order
     */
    List<DenseFrame> denseFrames(long candidateMs);
}
