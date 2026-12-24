package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import gregochr.cinefilm.credits.DenseFrame;
import gregochr.cinefilm.credits.GreyFrame;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** Tiny frame banks for the tests: 4x3 frames whose pixels say where they were taken. */
final class BankFixtures {

    static final int WIDTH = 4;
    static final int HEIGHT = 3;

    private BankFixtures() {
    }

    /** A frame whose twelve pixels are a function of the seed, so two seeds never give the same frame. */
    static GreyFrame frame(long seed) {
        byte[] pixels = new byte[WIDTH * HEIGHT];
        for (int i = 0; i < pixels.length; i++) {
            pixels[i] = (byte) (seed * 31 + i * 7);
        }
        return new GreyFrame(WIDTH, HEIGHT, pixels);
    }

    static List<GreyFrame> active() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            frames.add(frame(-1 - i));
        }
        return frames;
    }

    /** One coarse frame every 5 seconds from {@code fromMs} up to but not including {@code toMs}. */
    static List<TimedFrame> coarse(long fromMs, long toMs) {
        List<TimedFrame> frames = new ArrayList<>();
        for (long at = fromMs; at < toMs; at += 5_000) {
            frames.add(new TimedFrame(at, frame(at)));
        }
        return frames;
    }

    /** Dense frames every 500 ms from {@code fromMs} up to but not including {@code toMs}. */
    static List<DenseFrame> dense(long fromMs, long toMs) {
        List<DenseFrame> frames = new ArrayList<>();
        for (long at = fromMs; at < toMs; at += 500) {
            frames.add(new DenseFrame(at, frame(at)));
        }
        return frames;
    }

    /**
     * Writes a bank of a film {@code durationMs} long, with the coarse window's frames and dense frames from
     * {@code denseFromMs} up to but not including {@code denseToMs}.
     */
    static Path write(Path file, long durationMs, long denseFromMs, long denseToMs) throws IOException {
        long windowStart = durationMs - Math.min(35 * 60_000L, durationMs * 40 / 100);
        try (CreditsBankWriter writer = CreditsBankWriter.create(file, durationMs, denseFromMs, active(),
            coarse(windowStart, durationMs))) {
            for (DenseFrame frame : dense(denseFromMs, denseToMs)) {
                writer.addDense(frame);
            }
        }
        return file;
    }
}
