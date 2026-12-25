package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;

import jakarta.servlet.MultipartConfigElement;
import java.io.ByteArrayInputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.ApplicationContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.web.multipart.MultipartResolver;

/**
 * A real server, asked as the public proxy site asks it: no trusted header, and {@code X-Forwarded-For} holding the
 * client's address with the proxy's own after it. Full-context tests run on a stopped clock, so a wait never runs out
 * mid-test. Every test has its own addresses, as the counts are by address.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class SignInRequestLimitsTest {

    private static final String WRONG = "{\"name\":\"nobody\",\"password\":\"wrong\"}";

    @LocalServerPort
    private int port;

    @Autowired
    private ApplicationContext context;

    private final HttpClient client = HttpClient.newHttpClient();

    private int signIn(String forwardedFor, HttpRequest.BodyPublisher body) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/session"))
            .header("Content-Type", "application/json")
            .header("X-CineFilm", "1")
            .header("X-Forwarded-For", forwardedFor)
            .POST(body).build();
        return client.send(request, HttpResponse.BodyHandlers.ofString()).statusCode();
    }

    private int wrongPassword(String forwardedFor) throws Exception {
        return signIn(forwardedFor, HttpRequest.BodyPublishers.ofString(WRONG));
    }

    private List<Integer> wrongPasswords(String forwardedFor, int times) throws Exception {
        List<Integer> answers = new ArrayList<>();
        for (int i = 0; i < times; i++) {
            answers.add(wrongPassword(forwardedFor));
        }
        return answers;
    }

    private static String oversized() {
        return "{\"name\":\"nobody\",\"password\":\"wrong\",\"pad\":\"" + "a".repeat(20_000) + "\"}";
    }

    @Test
    void theClientIsTheAddressTheProxyPassedOnNotTheProxysOwn() throws Exception {
        assertThat(wrongPasswords("203.0.113.7, 127.0.0.1", 6)).containsExactly(401, 401, 401, 401, 401, 429);

        assertThat(wrongPassword("203.0.113.8, 127.0.0.1")).isEqualTo(401);
        // Anything further left is the client's own say-so and counts for nothing.
        assertThat(wrongPassword("198.51.100.1, 203.0.113.7, 127.0.0.1")).isEqualTo(429);
    }

    @Test
    void anIpv6ClientIsCountedByItsNetwork() throws Exception {
        assertThat(wrongPasswords("2001:db8:1:1::7, 127.0.0.1", 6)).containsExactly(401, 401, 401, 401, 401, 429);

        assertThat(wrongPassword("2001:db8:1:1::8, 127.0.0.1")).isEqualTo(429);
        assertThat(wrongPassword("2001:db8:1:2::7, 127.0.0.1")).isEqualTo(401);
    }

    @Test
    void anOversizedBodyOfDeclaredLengthIsRefusedAndNotCounted() throws Exception {
        String from = "203.0.113.20, 127.0.0.1";
        for (int i = 0; i < 6; i++) {
            assertThat(signIn(from, HttpRequest.BodyPublishers.ofString(oversized()))).isEqualTo(400);
        }

        assertThat(wrongPasswords(from, 5)).containsOnly(401);
    }

    @Test
    void anOversizedChunkedBodyIsRefusedAndNotCounted() throws Exception {
        String from = "203.0.113.21, 127.0.0.1";
        byte[] body = oversized().getBytes(StandardCharsets.UTF_8);
        for (int i = 0; i < 6; i++) {
            // A publisher that cannot say its length: sent chunked, with no Content-Length.
            assertThat(signIn(from, HttpRequest.BodyPublishers.ofInputStream(() -> new ByteArrayInputStream(body))))
                .isEqualTo(400);
        }

        assertThat(wrongPasswords(from, 5)).containsOnly(401);
    }

    @Test
    void anOrdinaryChunkedBodyIsStillRead() throws Exception {
        byte[] body = WRONG.getBytes(StandardCharsets.UTF_8);

        assertThat(signIn("203.0.113.22, 127.0.0.1",
            HttpRequest.BodyPublishers.ofInputStream(() -> new ByteArrayInputStream(body)))).isEqualTo(401);
    }

    @Test
    void noFilterReadsAFormBodyIntoMemoryAheadOfTheSignInCheck() {
        assertThat(context.containsBean("formContentFilter")).isFalse();
    }

    @Test
    void nothingParsesAMultipartBody() {
        assertThat(context.getBeanNamesForType(MultipartResolver.class)).isEmpty();
        assertThat(context.getBeanNamesForType(MultipartConfigElement.class)).isEmpty();
    }
}
