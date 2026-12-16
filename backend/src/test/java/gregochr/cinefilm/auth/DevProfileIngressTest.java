package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;

/**
 * The dev profile's own two ingress lines ({@code server.address=127.0.0.1} and
 * {@code cinefilm.ingress.trust-loopback=true} in application-dev.properties), pinned by booting {@code dev} with
 * nothing else set: no secret and no trust property of the test's own. A bare loopback request gets past the ingress
 * check; one with a forwarding header does not.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles({"dev", "test"})
class DevProfileIngressTest {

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
    void aBareLoopbackRequestGetsPastTheIngressCheckUnderDev() throws Exception {
        assertThat(info(null, null)).isEqualTo(200);
    }

    @Test
    void aForwardedRequestStillDoesNotUnderDev() throws Exception {
        assertThat(info("X-Forwarded-For", "8.8.8.8")).isEqualTo(401);
    }
}
