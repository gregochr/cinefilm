package gregochr.cinefilm.subtitle.drift;

import java.io.IOException;
import java.time.Duration;
import java.util.List;

/** Starts the map maker's child process; a seam so tests can use a fake one. */
public interface SpeechMapLauncher {

    /** A started child process. */
    interface Running {

        /**
         * Waits for the child to end.
         *
         * @param limit the longest wait
         * @return true when the child has ended
         * @throws InterruptedException when the thread is interrupted
         */
        boolean waitFor(Duration limit) throws InterruptedException;

        /** The exit value of an ended child. */
        int exitValue();

        /** Everything the child wrote to standard output (read once it has ended). */
        String stdout() throws IOException;

        /** The last part of what the child wrote to standard error. */
        String stderrTail() throws IOException;

        /** True while the child has not ended. */
        boolean isAlive();

        /** Asks the child to stop. */
        void destroy();

        /** Kills the child. */
        void destroyForcibly();

        /** Deletes what the child's output was captured in. */
        void close();
    }

    /**
     * Starts a child: an argument list (never a shell), no standard input.
     *
     * @param command the program and its arguments
     * @return the running child
     * @throws IOException when it cannot be started
     */
    Running start(List<String> command) throws IOException;
}
