package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.TestIngress;
import gregochr.cinefilm.TrustedIngress;
import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletRequest;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.util.ReflectionTestUtils;

/**
 * A viewer's sessions on a real server, where the container tells the listeners what MockMvc never does. The viewer
 * row is committed (the server reads it on its own threads), so it is removed after each test.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@TrustedIngress
@Import(LiveSessionTest.IdChanger.class)
class LiveSessionTest {

    private static final String PASSWORD = "amber reel quiet harbour lantern";

    /** Changes the session's id when a request asks, as nothing in the application does yet. */
    @TestConfiguration(proxyBeanMethods = false)
    static class IdChanger {
        @Bean
        FilterRegistrationBean<Filter> changeSessionId() {
            return new FilterRegistrationBean<>((request, response, chain) -> {
                HttpServletRequest http = (HttpServletRequest) request;
                if (http.getHeader("X-Change-Id") != null) {
                    http.changeSessionId();
                }
                chain.doFilter(request, response);
            });
        }
    }

    @LocalServerPort
    private int port;

    @Autowired
    private AppUserRepository users;

    @Autowired
    private PasswordEncoder encoder;

    @Autowired
    private SignInRegistry registry;

    @Autowired
    private SignInEventRepository events;

    @Autowired
    private SignInLog signInLog;

    private final HttpClient client = HttpClient.newHttpClient();
    private AppUser viewer;

    @BeforeEach
    void createViewer() {
        viewer = users.save(new AppUser("Live Viewer", Role.VIEWER, encoder.encode(PASSWORD), null, false,
            TestData.NOW));
    }

    @AfterEach
    void removeViewer() throws Exception {
        registry.endOlder(viewer.getId(), Long.MAX_VALUE);
        users.delete(viewer);
        // Committed by the server's own threads: the tries that are no viewer's would be counted by later tests.
        signInLog.awaitWrites();
        events.deleteAll();
    }

    private HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .timeout(Duration.ofSeconds(30))
            .header("X-CineFilm", "1");
    }

    private HttpRequest signInRequest(String name, String password, String from) {
        return request("/api/session")
            .header("Content-Type", "application/json")
            .header("X-Forwarded-For", from)
            .POST(HttpRequest.BodyPublishers.ofString(
                "{\"name\":\"" + name + "\",\"password\":\"" + password + "\"}"))
            .build();
    }

    private HttpResponse<String> send(HttpRequest request) throws Exception {
        return client.send(request, HttpResponse.BodyHandlers.ofString());
    }

    private static String cookieOf(HttpResponse<String> response) {
        assertThat(response.statusCode()).isEqualTo(200);
        String set = response.headers().allValues("Set-Cookie").get(0);
        return set.substring(0, set.indexOf(';'));
    }

    private String signIn() throws Exception {
        return cookieOf(send(signInRequest("Live Viewer", PASSWORD, "203.0.113.50")));
    }

    private int status(String cookie) throws Exception {
        return send(request("/api/session").header("Cookie", cookie).build()).statusCode();
    }

    @Test
    void aSecondSignInEndsTheFirstWhoseNextRequestIs401() throws Exception {
        String first = signIn();
        assertThat(status(first)).isEqualTo(200);

        String second = signIn();

        assertThat(status(first)).isEqualTo(401);
        assertThat(status(second)).isEqualTo(200);
        assertThat(registry.liveSessions(viewer.getId())).isEqualTo(1);
    }

    @Test
    void twoSignInsAtTheSameInstantLeaveExactlyOneAlive() throws Exception {
        // From two addresses: one public address has only one password check running at a time.
        CompletableFuture<HttpResponse<String>> one = client.sendAsync(
            signInRequest("Live Viewer", PASSWORD, "203.0.113.50"), HttpResponse.BodyHandlers.ofString());
        CompletableFuture<HttpResponse<String>> two = client.sendAsync(
            signInRequest("Live Viewer", PASSWORD, "203.0.113.51"), HttpResponse.BodyHandlers.ofString());
        String first = cookieOf(one.get(30, TimeUnit.SECONDS));
        String second = cookieOf(two.get(30, TimeUnit.SECONDS));

        assertThat(new int[] {status(first), status(second)}).containsExactlyInAnyOrder(200, 401);
        assertThat(registry.liveSessions(viewer.getId())).isEqualTo(1);
    }

    @Test
    void theContainerTellsTheRegistryOfAChangedIdAndOfTheEnd() throws Exception {
        String first = signIn();
        HttpResponse<String> changed = send(request("/api/session").header("Cookie", first)
            .header("X-Change-Id", "yes").build());
        String renamed = cookieOf(changed);
        assertThat(renamed).isNotEqualTo(first);

        assertThat(send(request("/api/session").header("Cookie", renamed).DELETE().build()).statusCode())
            .isEqualTo(200);

        assertThat(registry.liveSessions(viewer.getId())).isZero();
    }

    @Test
    void aDisabledViewersNextRequestIs401AndTheirSessionIsGone() throws Exception {
        String cookie = signIn();
        // The same row, so it is the flag that refuses them and not a missing user.
        ReflectionTestUtils.setField(viewer, "disabled", true);
        viewer = users.save(viewer);

        HttpResponse<String> response = send(request("/api/home").header("Cookie", cookie).build());

        assertThat(response.statusCode()).isEqualTo(401);
        assertThat(response.body()).isEqualTo("{\"error\":\"Authentication required\"}");
        assertThat(registry.liveSessions(viewer.getId())).isZero();
    }

    @Test
    void wrongPasswordsAreCountedByTheAddressTheProxyPassesOn() throws Exception {
        String sixth = "192.0.2.10";
        for (int i = 0; i < 5; i++) {
            assertThat(send(signInRequest("guessed", "wrong", sixth)).statusCode()).isEqualTo(401);
        }

        HttpResponse<String> waits = send(signInRequest("guessed", "wrong", sixth));
        assertThat(waits.statusCode()).isEqualTo(429);
        assertThat(waits.headers().firstValue("Retry-After")).contains("1");
        assertThat(waits.body()).isEqualTo("{\"authenticated\":false}");
        assertThat(send(signInRequest("guessed", "wrong", "192.0.2.11")).statusCode()).isEqualTo(401);
        // The owner's own way in is untouched.
        assertThat(send(request("/api/session").header("Content-Type", "application/json")
            .header(TestIngress.HEADER, TestIngress.SECRET)
            .POST(HttpRequest.BodyPublishers.ofString("{\"password\":\"sesame\"}")).build()).statusCode())
            .isEqualTo(200);
    }
}
