package gregochr.cinefilm.subtitle.drift;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileAttribute;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import org.springframework.stereotype.Component;

/**
 * {@link SpeechMapLauncher} over {@link ProcessBuilder}. Standard output and standard error go to temporary files, so
 * the child can never block on a full pipe however much it writes.
 */
@Component
public class ProcessSpeechMapLauncher implements SpeechMapLauncher {

    /** The output files are readable and writable by their owner only. */
    static final Set<PosixFilePermission> OWNER_ONLY = PosixFilePermissions.fromString("rw-------");
    private static final FileAttribute<Set<PosixFilePermission>> OWNER_ONLY_ATTRIBUTE =
        PosixFilePermissions.asFileAttribute(OWNER_ONLY);

    /** How much of the end of standard error is kept for the log. */
    static final int STDERR_TAIL_BYTES = 2000;

    @Override
    public Running start(List<String> command) throws IOException {
        Path out = Files.createTempFile("cinefilm-speechmap", ".out", OWNER_ONLY_ATTRIBUTE);
        Path err = Files.createTempFile("cinefilm-speechmap", ".err", OWNER_ONLY_ATTRIBUTE);
        try {
            ProcessBuilder builder = new ProcessBuilder(List.copyOf(command));
            builder.redirectInput(new File("/dev/null"));
            builder.redirectOutput(out.toFile());
            builder.redirectError(err.toFile());
            return new Child(builder.start(), out, err);
        } catch (IOException e) {
            Files.deleteIfExists(out);
            Files.deleteIfExists(err);
            throw e;
        }
    }

    record Child(Process process, Path out, Path err) implements Running {

        @Override
        public boolean waitFor(Duration limit) throws InterruptedException {
            return process.waitFor(limit.toMillis(), TimeUnit.MILLISECONDS);
        }

        @Override
        public int exitValue() {
            return process.exitValue();
        }

        @Override
        public String stdout() throws IOException {
            return Files.readString(out, StandardCharsets.UTF_8);
        }

        @Override
        public String stderrTail() throws IOException {
            try (RandomAccessFile file = new RandomAccessFile(err.toFile(), "r")) {
                long start = Math.max(0, file.length() - STDERR_TAIL_BYTES);
                byte[] bytes = new byte[(int) (file.length() - start)];
                file.seek(start);
                file.readFully(bytes);
                return new String(bytes, StandardCharsets.UTF_8).strip();
            }
        }

        @Override
        public boolean isAlive() {
            return process.isAlive();
        }

        @Override
        public void destroy() {
            process.destroy();
        }

        @Override
        public void destroyForcibly() {
            process.destroyForcibly();
        }

        @Override
        public void close() {
            out.toFile().delete();
            err.toFile().delete();
        }
    }
}
