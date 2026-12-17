package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import gregochr.cinefilm.credits.DenseFrame;
import gregochr.cinefilm.credits.GreyFrame;
import gregochr.cinefilm.credits.SyntheticFrames;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** Banks of a ten minute synthetic film: a plain picture, then (when it has credits) a crawl from 450 s. */
final class ReplayFixtures {

    static final long FILM = 600_000;
    static final long CREDITS_AT = 450_000;
    /** The coarse window of the film starts here. */
    static final long WINDOW = 360_000;

    private ReplayFixtures() {
    }

    private static GreyFrame at(long ms, boolean credits) {
        return credits && ms >= CREDITS_AT ? SyntheticFrames.crawl((int) ((ms - CREDITS_AT) / 500), 3)
            : SyntheticFrames.picture();
    }

    /**
     * Writes a bank of the film with dense frames from {@code denseFromMs} to its end.
     *
     * @param file the file to make
     * @param credits whether the film has credits from {@link #CREDITS_AT}
     * @param denseFromMs where the dense run starts
     */
    static void write(Path file, boolean credits, long denseFromMs) throws IOException {
        List<GreyFrame> active = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            active.add(SyntheticFrames.picture());
        }
        List<TimedFrame> coarse = new ArrayList<>();
        for (long ms = WINDOW; ms < FILM - 1_000; ms += 5_000) {
            coarse.add(new TimedFrame(ms, at(ms, credits)));
        }
        try (CreditsBankWriter writer = CreditsBankWriter.create(file, FILM, denseFromMs, active, coarse)) {
            for (long ms = denseFromMs; ms < FILM; ms += 500) {
                writer.addDense(new DenseFrame(ms, at(ms, credits)));
            }
        }
    }

    /** As {@link #write(Path, boolean, long)} with the bank tool's default: dense from 10 s before the window. */
    static void write(Path file, boolean credits) throws IOException {
        write(file, credits, WINDOW - 10_000);
    }
}
