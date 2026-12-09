package gregochr.cinefilm.subtitle.drift;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.nio.file.Files;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The real launcher on short-lived children: output and error are captured however large; a child can be killed. */
class ProcessSpeechMapLauncherTest {

    private final ProcessSpeechMapLauncher launcher = new ProcessSpeechMapLauncher();

    @Test
    void outputAndTheEndOfErrorAreCapturedAndTheExitValueRead() throws Exception {
        SpeechMapLauncher.Running child = launcher.start(List.of("sh", "-c",
            "printf out; head -c 100000 /dev/zero | tr '\\0' x >&2; printf ' the-end' >&2; exit 3"));
        try {
            assertThat(child.waitFor(Duration.ofSeconds(30))).isTrue();

            assertThat(child.exitValue()).isEqualTo(3);
            assertThat(child.stdout()).isEqualTo("out");
            assertThat(child.stderrTail()).hasSize(ProcessSpeechMapLauncher.STDERR_TAIL_BYTES).endsWith("x the-end");
        } finally {
            child.close();
        }
    }

    @Test
    void aShortErrorIsReturnedWhole() throws Exception {
        SpeechMapLauncher.Running child = launcher.start(List.of("sh", "-c", "printf ' oops ' >&2"));
        try {
            assertThat(child.waitFor(Duration.ofSeconds(30))).isTrue();

            assertThat(child.stderrTail()).isEqualTo("oops");
        } finally {
            child.close();
        }
    }

    @Test
    void aChildThatDoesNotEndIsReportedAsRunningAndCanBeStopped() throws Exception {
        SpeechMapLauncher.Running child = launcher.start(List.of("sleep", "60"));
        try {
            assertThat(child.waitFor(Duration.ofMillis(20))).isFalse();

            child.destroy();

            assertThat(child.waitFor(Duration.ofSeconds(30))).isTrue();
        } finally {
            child.close();
        }
    }

    @Test
    void aChildThatIgnoresTermIsKilled() throws Exception {
        SpeechMapLauncher.Running child = launcher.start(List.of("sh", "-c", "trap '' TERM; while true; do :; done"));
        try {
            assertThat(child.waitFor(Duration.ofMillis(200))).isFalse();
            child.destroy();
            assertThat(child.waitFor(Duration.ofMillis(200))).isFalse();

            child.destroyForcibly();

            assertThat(child.waitFor(Duration.ofSeconds(30))).isTrue();
        } finally {
            child.close();
        }
    }

    @Test
    void theFilesTheChildWritesToAreOwnerOnlyAndGoWhenItIsClosed() throws Exception {
        ProcessSpeechMapLauncher.Child child = (ProcessSpeechMapLauncher.Child) launcher.start(List.of("true"));
        try {
            assertThat(Files.getPosixFilePermissions(child.out())).isEqualTo(ProcessSpeechMapLauncher.OWNER_ONLY);
            assertThat(Files.getPosixFilePermissions(child.err())).isEqualTo(ProcessSpeechMapLauncher.OWNER_ONLY);
        } finally {
            child.close();
        }
        assertThat(child.out()).doesNotExist();
        assertThat(child.err()).doesNotExist();
    }

    @Test
    void aProgramThatDoesNotExistFailsToStart() {
        assertThatThrownBy(() -> launcher.start(List.of("/no/such/program"))).isInstanceOf(IOException.class);
    }
}
