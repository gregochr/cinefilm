package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import gregochr.cinefilm.credits.DenseFrame;
import gregochr.cinefilm.credits.GreyFrame;
import gregochr.cinefilm.credits.SyntheticFrames;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** Banks of a ten minute synthetic film: a plain picture, then (when it has credits) something else from 450 s. */
final class ReplayFixtures {

    static final long FILM = 600_000;
    static final long CREDITS_AT = 450_000;
    /** The coarse window of the film starts here. */
    static final long WINDOW = 360_000;

    /** What the film shows from {@link #CREDITS_AT}. */
    enum Ending {
        /** Nothing: the picture goes on. */
        NONE,
        /** Text on a dark screen that moves up steadily. */
        CRAWL,
        /** Text on a dark screen that never moves. */
        STILL,
        /** Cards of text on a dark screen that change. */
        CARDS
    }

    private ReplayFixtures() {
    }

    private static GreyFrame at(long ms, Ending ending, long creditsAt) {
        if (ms < creditsAt || ending == Ending.NONE) {
            return SyntheticFrames.picture();
        }
        int n = (int) ((ms - creditsAt) / 500);
        return switch (ending) {
            case CRAWL -> SyntheticFrames.crawl(n, 3);
            case STILL -> SyntheticFrames.crawl(0, 3);
            default -> SyntheticFrames.card(n < 16 ? 0 : Math.min(4, 1 + (n - 16) / 12));
        };
    }

    /**
     * Writes a bank of the film with dense frames from {@code denseFromMs} to its end.
     *
     * @param file the file to make
     * @param ending what the film shows from {@link #CREDITS_AT}
     * @param denseFromMs where the dense run starts
     */
    static void write(Path file, Ending ending, long denseFromMs) throws IOException {
        write(file, ending, denseFromMs, CREDITS_AT);
    }

    /** As {@link #write(Path, Ending, long)} with the ending starting at {@code creditsAt}. */
    static void write(Path file, Ending ending, long denseFromMs, long creditsAt) throws IOException {
        write(file, ending, denseFromMs, creditsAt, WINDOW);
    }

    /** As above with the coarse window starting at {@code windowMs}. */
    static void write(Path file, Ending ending, long denseFromMs, long creditsAt, long windowMs)
        throws IOException {
        List<GreyFrame> active = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            active.add(SyntheticFrames.picture());
        }
        List<TimedFrame> coarse = new ArrayList<>();
        for (long ms = windowMs; ms < FILM - 1_000; ms += 5_000) {
            coarse.add(new TimedFrame(ms, at(ms, ending, creditsAt)));
        }
        try (CreditsBankWriter writer = CreditsBankWriter.create(file, FILM, denseFromMs, active, coarse)) {
            for (long ms = denseFromMs; ms < FILM; ms += 500) {
                writer.addDense(new DenseFrame(ms, at(ms, ending, creditsAt)));
            }
        }
    }

    /** As {@link #write(Path, Ending, long)} with the bank tool's default: dense from 10 s before the window. */
    static void write(Path file, Ending ending) throws IOException {
        write(file, ending, WINDOW - 10_000);
    }

    /** A film with a crawl, or with nothing, from {@link #CREDITS_AT}. */
    static void write(Path file, boolean credits) throws IOException {
        write(file, credits ? Ending.CRAWL : Ending.NONE);
    }
}
