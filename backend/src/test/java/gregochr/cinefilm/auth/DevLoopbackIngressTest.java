package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;

/**
 * The dev profile's exception, on a real server (the real socket peer, and Tomcat's forwarded-header handling, which
 * MockMvc bypasses): a bare loopback request with no secret is trusted, but any forwarding header (what a proxy or a
 * Funnel adds, and what a client could add to claim a loopback address) makes it public. No secret is configured here.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@TestPropertySource(properties = "cinefilm.ingress.trust-loopback=true")
class DevLoopbackIngressTest {

    @LocalServerPort
    private int port;

    private int info(String header, String value) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/actuator/info"));
        if (header != null) {
            request.header(header, value);
        }
        return HttpClient.newHttpClient().send(request.build(), HttpResponse.BodyHandlers.ofString()).statusCode();
    }

    @Test
    void aBareLoopbackRequestIsTrustedWithNoSecret() throws Exception {
        assertThat(info(null, null)).isEqualTo(200);
    }

    @ParameterizedTest
    @CsvSource({
        "X-Forwarded-For, 8.8.8.8",
        "X-Forwarded-For, 127.0.0.1",
        "X-Forwarded-For, ::1",
        "X-Forwarded-Proto, https",
        "Forwarded, for=8.8.8.8",
        "Tailscale-Funnel-Request, ?1",
        "X-Real-IP, 8.8.8.8"})
    void aLoopbackPeerThatClaimsToBeForwardedIsPublic(String header, String value) throws Exception {
        assertThat(info(header, value)).isEqualTo(401);
    }

    @Test
    void aBareLoopbackRequestCanSignIn() throws Exception {
        HttpResponse<String> response = HttpClient.newHttpClient().send(HttpRequest.newBuilder(URI.create(
                "http://127.0.0.1:" + port + "/api/session"))
            .header("Content-Type", "application/json")
            .header("X-CineFilm", "1")
            .POST(HttpRequest.BodyPublishers.ofString("{\"password\":\"sesame\"}")).build(),
            HttpResponse.BodyHandlers.ofString());

        assertThat(response.statusCode()).isEqualTo(200);
    }
}
