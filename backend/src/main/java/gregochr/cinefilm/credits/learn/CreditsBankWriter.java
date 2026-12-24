package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import gregochr.cinefilm.credits.DenseFrame;
import gregochr.cinefilm.credits.GreyFrame;
import java.io.BufferedOutputStream;
import java.io.Closeable;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.List;
import java.util.zip.GZIPOutputStream;

/**
 * Writes one film's frame bank ({@link CreditsBank} describes the format). The header, active-area frames and coarse
 * frames are written at once; the dense frames are added one at a time, so a whole tail never has to be held in memory.
 * The file is made with {@code CREATE_NEW}: a bank is never overwritten.
 */
final class CreditsBankWriter implements Closeable {

    private static final int BUFFER = 1 << 16;

    private final DataOutputStream out;
    private final int width;
    private final int height;
    private int frames;
    private long lastDenseMs = Long.MIN_VALUE;

    private CreditsBankWriter(DataOutputStream out, int width, int height) {
        this.out = out;
        this.width = width;
        this.height = height;
    }

    /**
     * Starts a bank file and writes everything but the dense frames.
     *
     * @param file the file to make (it must not exist)
     * @param durationMs the film's production duration
     * @param denseFromMs the offset of the first dense frame
     * @param active the active-area frames
     * @param coarse the coarse frames with their offsets
     * @return the open writer
     * @throws IOException when the file cannot be made or written
     * @throws IllegalArgumentException when there are no active frames or the frames differ in size
     */
    static CreditsBankWriter create(Path file, long durationMs, long denseFromMs, List<GreyFrame> active,
                                    List<TimedFrame> coarse) throws IOException {
        if (active.isEmpty()) {
            throw new IllegalArgumentException("a bank needs at least one active-area frame");
        }
        GreyFrame first = active.get(0);
        DataOutputStream out = new DataOutputStream(new BufferedOutputStream(new GZIPOutputStream(
            Files.newOutputStream(file, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE), BUFFER), BUFFER));
        CreditsBankWriter writer = new CreditsBankWriter(out, first.width(), first.height());
        try {
            out.write(CreditsBank.MAGIC);
            out.writeInt(CreditsBank.VERSION);
            out.writeLong(durationMs);
            out.writeInt(writer.width);
            out.writeInt(writer.height);
            out.writeLong(denseFromMs);
            out.writeInt(active.size());
            for (GreyFrame frame : active) {
                writer.pixels(frame);
            }
            out.writeInt(coarse.size());
            for (TimedFrame timed : coarse) {
                out.writeLong(timed.offsetMs());
                writer.pixels(timed.frame());
            }
            return writer;
        } catch (IOException | RuntimeException e) {
            writer.close();
            throw e;
        }
    }

    /**
     * Adds the next dense frame.
     *
     * @param frame the frame, with an offset after the previous one's
     * @throws IOException when the file cannot be written
     * @throws IllegalArgumentException when the frame is the wrong size or not after the previous one
     */
    void addDense(DenseFrame frame) throws IOException {
        if (frame.offsetMs() <= lastDenseMs) {
            throw new IllegalArgumentException("dense frames must come in order");
        }
        out.writeLong(frame.offsetMs());
        pixels(frame.frame());
        lastDenseMs = frame.offsetMs();
    }

    /** The frames written so far: active, coarse and dense. */
    int frames() {
        return frames;
    }

    private void pixels(GreyFrame frame) throws IOException {
        if (frame.width() != width || frame.height() != height) {
            throw new IllegalArgumentException("every frame of a bank must be " + width + "x" + height + ", got "
                + frame.width() + "x" + frame.height());
        }
        out.write(frame.toBytes());
        frames++;
    }

    @Override
    public void close() throws IOException {
        out.close();
    }
}
