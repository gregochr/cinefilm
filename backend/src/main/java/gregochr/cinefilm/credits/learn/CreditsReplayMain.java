package gregochr.cinefilm.credits.learn;

import java.io.IOException;
import java.io.PrintStream;
import java.io.UncheckedIOException;
import java.time.Clock;
import java.time.ZoneOffset;
import tools.jackson.core.JacksonException;

/**
 * Entry point of the replay tool, run on the Mac from the built jar with
 * {@code -Dloader.main=gregochr.cinefilm.credits.learn.CreditsReplayMain} through {@code PropertiesLauncher}
 * ({@code docs/engineering/operations.md}, "Credits replay"). It is a plain class, not a Spring bean. It reads the
 * bank directory and the truth file and writes only {@code --out}: no Docker, no database, no network.
 *
 * <p>Exit codes: 0 when it ran (a film that could not be replayed is an outcome in the CSV, not a failure), 1 on a bad
 * flag, an unreadable bank directory or truth file, a malformed truth file, a chosen id without a truth row or a bank,
 * or a run directory that already exists.
 */
public final class CreditsReplayMain {

    private CreditsReplayMain() {
    }

    /**
     * Runs the tool and exits non-zero, with a one-line message, when it could not run.
     *
     * @param args {@code --bank --truth --out [--only] [--explain]}
     */
    public static void main(String[] args) {
        CreditsExplainMain.exitOnFailure(run(args, System.out, System.err,
            new CreditsReplayJob(Clock.system(ZoneOffset.UTC))), System::exit);
    }

    /**
     * Runs the tool.
     *
     * @param args the command line
     * @param out where the progress lines and the summary go
     * @param err where the one-line failure message and the usage go
     * @param job the job to run
     * @return 0 when it ran, 1 when it could not
     */
    static int run(String[] args, PrintStream out, PrintStream err, CreditsReplayJob job) {
        try {
            job.run(CreditsReplayOptions.parse(args), out);
            return 0;
        } catch (IllegalArgumentException | IOException | UncheckedIOException | JacksonException e) {
            err.println("replay: " + e.getClass().getSimpleName() + ": "
                + String.valueOf(e.getMessage()).replaceAll("\\s+", " "));
            err.println(CreditsReplayOptions.USAGE);
            return 1;
        }
    }
}
