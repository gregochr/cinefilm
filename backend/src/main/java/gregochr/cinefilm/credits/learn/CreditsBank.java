package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsFrameReader;
import gregochr.cinefilm.credits.CreditsFrameReader.DenseRange;
import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import gregochr.cinefilm.credits.CreditsFrames;
import gregochr.cinefilm.credits.DenseFrame;
import gregochr.cinefilm.credits.GreyFrame;
import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.zip.GZIPInputStream;

/**
 * One film's frames, decoded once on the server and read back on the Mac: the three reads of {@link CreditsFrames}
 * without ffmpeg or the film. The file is gzip of this, all numbers big-endian:
 *
 * <pre>
 * 4 bytes   magic "CFBK"
 * int       version (1)
 * long      duration_ms         the production duration the frames were taken against
 * int       width, int height   every frame is width x height
 * long      dense_from_ms       the offset of the first dense frame
 * int       n, then n x width*height bytes                  the active-area frames (8-bit luma, row by row)
 * int       m, then m x (long offset_ms, width*height bytes)  the coarse frames
 * then, until the end of the stream, dense frames: long offset_ms, width*height bytes
 * </pre>
 *
 * <p>The dense frames are two a second from {@code dense_from_ms} to the end of the file, from consecutive decodes of
 * 5 minutes, so each is at {@code dense_from_ms} plus a multiple of 500 ms. {@link #denseFrames} answers a candidate
 * from them with the offsets production gives it ({@link CreditsFrameReader#denseRange}), or says
 * {@link NotBanked}. The dense frames are not held in memory: each call reads the file through to the range it needs.
 *
 * <p>The frames are the ones ffmpeg wrote for the bank's own decode starts, so they equal production's when a
 * candidate's range starts where a bank decode did; otherwise they are the same offsets, taken from the same stream,
 * to within one source frame.
 */
final class CreditsBank implements CreditsFrames {

    /** The first four bytes of the (uncompressed) file. */
    static final byte[] MAGIC = {'C', 'F', 'B', 'K'};
    /** The format version. */
    static final int VERSION = 1;
    /** How far the bank's last dense frame may fall short of the end of a range that ends at the end of the file. */
    static final long TAIL_TOLERANCE_MS = 30_000;

    /** A candidate's dense range is not fully inside the bank's dense run. */
    static final class NotBanked extends RuntimeException {
        private static final long serialVersionUID = 1L;

        NotBanked(String message) {
            super(message);
        }
    }

    private static final int BUFFER = 1 << 16;
    /** Magic, version, duration, width, height, dense start, then the two frame counts. */
    private static final int HEADER_BYTES = 4 + 4 + 8 + 4 + 4 + 8 + 4 + 4;
    private static final int MAX_FRAMES = 100_000;

    private final Path file;
    private final long durationMs;
    private final int width;
    private final int height;
    private final long denseFromMs;
    private final List<GreyFrame> active;
    private final List<TimedFrame> coarse;
    private final long denseStart;

    private CreditsBank(Path file, long durationMs, int width, int height, long denseFromMs, List<GreyFrame> active,
                        List<TimedFrame> coarse, long denseStart) {
        this.file = file;
        this.durationMs = durationMs;
        this.width = width;
        this.height = height;
        this.denseFromMs = denseFromMs;
        this.active = active;
        this.coarse = coarse;
        this.denseStart = denseStart;
    }

    /**
     * Opens a bank file, reading its header, active-area frames and coarse frames.
     *
     * @param file the {@code .bank.gz} file
     * @return the bank
     * @throws IOException when the file cannot be read, is not a bank or is a version this code does not know
     */
    static CreditsBank open(Path file) throws IOException {
        try (DataInputStream in = stream(file)) {
            byte[] magic = new byte[MAGIC.length];
            in.readFully(magic);
            if (!Arrays.equals(magic, MAGIC)) {
                throw new IOException("not a frame bank");
            }
            int version = in.readInt();
            if (version != VERSION) {
                throw new IOException("frame bank version " + version + " is not " + VERSION);
            }
            long durationMs = in.readLong();
            int width = in.readInt();
            int height = in.readInt();
            long denseFromMs = in.readLong();
            int activeCount = count(in.readInt());
            List<GreyFrame> active = new ArrayList<>(activeCount);
            for (int i = 0; i < activeCount; i++) {
                active.add(grey(in, width, height));
            }
            int coarseCount = count(in.readInt());
            List<TimedFrame> coarse = new ArrayList<>(coarseCount);
            for (int i = 0; i < coarseCount; i++) {
                long offsetMs = in.readLong();
                coarse.add(new TimedFrame(offsetMs, grey(in, width, height)));
            }
            long size = (long) width * height;
            long denseStart = HEADER_BYTES + activeCount * size + coarseCount * (8 + size);
            return new CreditsBank(file, durationMs, width, height, denseFromMs, active, coarse, denseStart);
        } catch (EOFException e) {
            throw new IOException("frame bank is cut short", e);
        }
    }

    private static int count(int count) throws IOException {
        if (count < 0 || count > MAX_FRAMES) {
            throw new IOException("frame bank has a bad frame count " + count);
        }
        return count;
    }

    private static DataInputStream stream(Path file) throws IOException {
        return new DataInputStream(new BufferedInputStream(new GZIPInputStream(Files.newInputStream(file), BUFFER),
            BUFFER));
    }

    private static GreyFrame grey(DataInputStream in, int width, int height) throws IOException {
        byte[] pixels = new byte[width * height];
        in.readFully(pixels);
        return new GreyFrame(width, height, pixels);
    }

    /** The duration the bank was taken against: pass it to the analysis. */
    long durationMs() {
        return durationMs;
    }

    /** The offset of the bank's first dense frame. */
    long denseFromMs() {
        return denseFromMs;
    }

    @Override
    public List<GreyFrame> activeAreaFrames() {
        return active;
    }

    @Override
    public List<TimedFrame> coarseFrames() {
        return coarse;
    }

    /**
     * The frames production would decode for the candidate: its range ({@link CreditsFrameReader#denseRange}), two
     * a second, each at the range's start plus its index times 500 ms. A range that ends at the end of the file
     * takes the frames the bank has, as long as they reach to within {@value #TAIL_TOLERANCE_MS} ms of the range's
     * end; any other range needs every frame.
     *
     * @param candidateMs the candidate's offset
     * @return the frames
     * @throws NotBanked when the range starts before the bank's dense run or between two of its frames, is empty,
     *     or is not all there
     * @throws UncheckedIOException when the file cannot be read
     */
    @Override
    public List<DenseFrame> denseFrames(long candidateMs) {
        DenseRange range = CreditsFrameReader.denseRange(candidateMs, durationMs);
        long step = CreditsFrameReader.DENSE_FRAME_MS;
        long start = range.startMs();
        if (range.lengthMs() <= 0) {
            throw new NotBanked("the range for " + candidateMs + " ms is empty");
        }
        if (start < denseFromMs || (start - denseFromMs) % step != 0) {
            throw new NotBanked("the range from " + start + " ms is not on the bank's dense run, which starts at "
                + denseFromMs + " ms");
        }
        long expected = (range.lengthMs() + step - 1) / step;
        long end = start + expected * step;
        boolean tail = start + range.lengthMs() >= durationMs;
        List<DenseFrame> frames = scan(start, end, step);
        long reaches = frames.isEmpty() ? start : frames.get(frames.size() - 1).offsetMs() + step;
        boolean whole = frames.size() == expected || tail && !frames.isEmpty() && end - reaches <= TAIL_TOLERANCE_MS;
        if (!whole) {
            throw new NotBanked("the bank has " + frames.size() + " of the " + expected + " frames from " + start
                + " ms");
        }
        return frames;
    }

    /** The dense frames with offsets in {@code [start, end)}, reading the file through to them. */
    private List<DenseFrame> scan(long start, long end, long step) {
        try (DataInputStream in = stream(file)) {
            in.skipNBytes(denseStart);
            return denseFrom(in, start, end, step);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private List<DenseFrame> denseFrom(DataInputStream in, long start, long end, long step) throws IOException {
        List<DenseFrame> frames = new ArrayList<>();
        long size = (long) width * height;
        while (true) {
            long offsetMs;
            try {
                offsetMs = in.readLong();
            } catch (EOFException e) {
                return frames;
            }
            if (offsetMs >= end) {
                return frames;
            }
            if (offsetMs < start) {
                in.skipNBytes(size);
                continue;
            }
            if (offsetMs != start + frames.size() * step) {
                throw new NotBanked("the bank has a gap before " + offsetMs + " ms");
            }
            frames.add(new DenseFrame(offsetMs, grey(in, width, height)));
        }
    }
}
