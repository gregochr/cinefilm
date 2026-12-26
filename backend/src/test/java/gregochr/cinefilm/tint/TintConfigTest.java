package gregochr.cinefilm.tint;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

/** The tint's wiring. */
class TintConfigTest {

    @Test
    void theExecutorRunsWorkOnItsOwnDaemonThread() throws Exception {
        Executor executor = new TintConfig().tintExecutor();
        CompletableFuture<String> thread = new CompletableFuture<>();

        executor.execute(() -> thread.complete(
            Thread.currentThread().getName() + " " + Thread.currentThread().isDaemon()));

        assertThat(thread.get(10, TimeUnit.SECONDS)).isEqualTo("film-tint true");
        ((ExecutorService) executor).shutdown();
    }

    @Test
    void theClientAndTheDecoderAreBuilt() {
        TintConfig config = new TintConfig();

        assertThat(config.tmdbImageRestClient("http://localhost:9")).isNotNull();
        assertThat(config.tintImageDecoder()).isNotNull();
    }
}
