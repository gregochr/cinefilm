package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsFrameReader;
import gregochr.cinefilm.library.ProcessCommandRunner;
import java.io.IOException;
import java.io.PrintStream;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.ZoneOffset;
import java.util.function.Function;
import java.util.function.IntConsumer;
import tools.jackson.core.JacksonException;

/**
 * Entry point of the explain tool, run on the server as a throwaway container from the released image with
 * {@code -Dloader.main=gregochr.cinefilm.credits.learn.CreditsExplainMain} through {@code PropertiesLauncher}
 * ({@code docs/engineering/operations.md}, "Credits explain tool"). It is a plain class, not a Spring bean, and
 * nothing in the server calls it. It reads the export file and the media files and writes only {@code --out}.
 *
 * <p>Exit codes: 0 when it ran (a file it could not read is written as an error and counted, not fatal), 1 on a bad
 * flag, an unreadable export, an id the export lacks, or a run directory that already exists.
 */
public final class CreditsExplainMain {

    private static final Path TMP = Path.of(System.getProperty("java.io.tmpdir"));

    private CreditsExplainMain() {
    }

    /**
     * Runs the tool and exits non-zero, with a one-line message, when it could not run.
     *
     * @param args {@code --export --only --out [--media]}
     */
    public static void main(String[] args) {
        exitOnFailure(runInWorkDir(args, System.out, System.err, TMP, CreditsExplainMain::jobFor), System::exit);
    }

    /** The job that reads frames with the system's ffmpeg, keeping its files in the work directory. */
    static CreditsExplainJob jobFor(Path work) {
        return new CreditsExplainJob(Clock.system(ZoneOffset.UTC),
            new CreditsFrameReader(new ProcessCommandRunner(), "ffmpeg", 0, work.toString()));
    }

    /**
     * Runs the tool with a private work directory for the frame reader (owner only on POSIX), deleted at the end.
     *
     * @param args the command line
     * @param out where the progress lines go
     * @param err where the one-line failure message goes
     * @param parent where the work directory is made
     * @param jobFor makes the job, given the work directory
     * @return as {@link #run}, or 1 when the work directory cannot be made
     */
    static int runInWorkDir(String[] args, PrintStream out, PrintStream err, Path parent,
                            Function<Path, CreditsExplainJob> jobFor) {
        Path work;
        try {
            work = Files.createTempDirectory(parent, "cinefilm-explain");
        } catch (IOException e) {
            err.println("explain: " + e.getClass().getSimpleName() + ": could not make a work directory");
            return 1;
        }
        try {
            return run(args, out, err, jobFor.apply(work));
        } finally {
            CreditsAutoCheckMain.deleteTree(work);
        }
    }

    /** Calls {@code exit} with the code unless it is 0. */
    static void exitOnFailure(int code, IntConsumer exit) {
        if (code != 0) {
            exit.accept(code);
        }
    }

    /**
     * Runs the tool.
     *
     * @param args the command line
     * @param out where the progress lines go
     * @param err where the one-line failure message and the usage go
     * @param job the job to run
     * @return 0 when it ran, 1 on a bad flag, an unreadable export or a refused run directory
     */
    static int run(String[] args, PrintStream out, PrintStream err, CreditsExplainJob job) {
        try {
            job.run(CreditsExplainOptions.parse(args), out);
            return 0;
        } catch (IllegalArgumentException | IOException | UncheckedIOException | JacksonException e) {
            err.println("explain: " + e.getClass().getSimpleName() + ": "
                + String.valueOf(e.getMessage()).replaceAll("\\s+", " "));
            err.println(CreditsExplainOptions.USAGE);
            return 1;
        }
    }
}
