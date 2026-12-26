package gregochr.cinefilm.tint;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeout;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

/** The image fetch against a stand-in server: what is asked for, and what each answer means. */
@Timeout(30)
class BackdropFetcherTest {

    private final List<String> requests = new ArrayList<>();
    private final CountDownLatch release = new CountDownLatch(1);
    private final ExecutorService threads = Executors.newCachedThreadPool();
    private HttpServer server;
    private int status = 200;
    private byte[] body = {1, 2, 3};
    private boolean neverEnds;
    private boolean silent;

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", this::answer);
        server.setExecutor(threads);
        server.start();
    }

    @AfterEach
    void stop() {
        release.countDown();
        server.stop(0);
        threads.shutdownNow();
    }

    private void answer(HttpExchange exchange) throws IOException {
        synchronized (requests) {
            requests.add(exchange.getRequestURI().toString() + " auth="
                + exchange.getRequestHeaders().getFirst("Authorization"));
        }
        if (silent) {
            await();
            return;
        }
        if (status == 302) {
            exchange.getResponseHeaders().add("Location", "/elsewhere.jpg");
        }
        exchange.sendResponseHeaders(status, neverEnds ? 0 : body.length);
        OutputStream out = exchange.getResponseBody();
        out.write(body);
        out.flush();
        if (neverEnds) {
            await();
        }
        exchange.close();
    }

    private void await() {
        try {
            release.await();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private BackdropFetcher fetcher(Duration readTimeout) {
        String base = "http://" + server.getAddress().getHostString() + ":" + server.getAddress().getPort();
        return new BackdropFetcher(TintConfig.client(base, Duration.ofSeconds(5), readTimeout));
    }

    private Optional<byte[]> fetch(String path) {
        return fetcher(Duration.ofSeconds(20)).fetch(path);
    }

    @Test
    void theSmallCopyIsAskedForWithNoToken() {
        assertThat(fetch("/aB3.jpg")).hasValueSatisfying(bytes -> assertThat(bytes).containsExactly(1, 2, 3));
        assertThat(requests).containsExactly("/t/p/w300/aB3.jpg auth=null");
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"/../x.jpg", "//host/x.jpg", "/x.jpg?a=1", "/x.gif", "x.jpg", "/a/x.jpg", "/x.jpg\n",
        "http://host/x.jpg", "/x_y.png"})
    void aPathThatIsNotOnePlainFileNameIsNeverRequested(String path) {
        assertThat(fetch(path)).isEmpty();
        assertThat(requests).isEmpty();
    }

    @Test
    void aPngPathIsRequested() {
        assertThat(fetch("/x.png")).isPresent();
    }

    @ParameterizedTest
    @ValueSource(ints = {404, 410})
    void aGoneImageHasNothingToFetchEver(int gone) {
        status = gone;

        assertThat(fetch("/x.jpg")).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(ints = {408, 429, 500, 503})
    void aBusyOrBrokenHostIsUnavailable(int code) {
        status = code;

        assertThatThrownBy(() -> fetch("/x.jpg")).isInstanceOf(BackdropUnavailableException.class)
            .hasMessage("The image host is not available");
    }

    @ParameterizedTest
    @ValueSource(ints = {302, 403})
    void anyOtherAnswerFailsThatFilmAndNoRedirectIsFollowed(int code) {
        status = code;

        assertThatThrownBy(() -> fetch("/x.jpg")).isExactlyInstanceOf(IllegalStateException.class);
        assertThat(requests).containsExactly("/t/p/w300/x.jpg auth=null");
    }

    @Test
    void aHostThatDoesNotAnswerInTimeIsUnavailable() {
        silent = true;

        assertThatThrownBy(() -> fetcher(Duration.ofMillis(200)).fetch("/x.jpg"))
            .isInstanceOf(BackdropUnavailableException.class);
    }

    @Test
    void theBodyOfAnAnswerThatIsNotAnImageIsNotReadToItsEnd() {
        status = 404;
        neverEnds = true;

        assertTimeout(Duration.ofSeconds(5), () -> assertThat(fetch("/x.jpg")).isEmpty());
    }

    @Test
    void anImageOfExactlyTwoMegabytesIsRead() {
        body = new byte[2 * 1024 * 1024];

        assertThat(fetch("/x.jpg")).hasValueSatisfying(bytes -> assertThat(bytes).hasSize(2_097_152));
    }

    @Test
    void readingStopsAsSoonAsTheCapIsPassed() {
        body = new byte[2 * 1024 * 1024 + 1];
        // The server holds the response open after these bytes: reading on would wait until the read timeout.
        neverEnds = true;

        assertThat(fetch("/x.jpg")).isEmpty();
    }
}
