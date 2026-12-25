package gregochr.cinefilm.people;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doAnswer;

import gregochr.cinefilm.TestIngress;
import gregochr.cinefilm.TrustedIngress;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.auth.SignInRegistry;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The owner ending a viewer's access while a sign-in of theirs is between checking the password and making the
 * session, on a real server with real threads. The sign-in is held there until the change has been answered.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@TrustedIngress
class PeopleInFlightTest {

    @LocalServerPort
    private int port;

    @Autowired
    private AppUserRepository users;

    @Autowired
    private PeopleService people;

    @Autowired
    private JsonMapper json;

    @MockitoSpyBean
    private PasswordEncoder encoder;

    @MockitoSpyBean
    private SignInRegistry registry;

    @Autowired
    private PlatformTransactionManager transactions;

    private final HttpClient client = HttpClient.newHttpClient();

    @AfterEach
    void removeViewers() {
        users.findByRoleOrderByNameKey(Role.VIEWER).forEach(users::delete);
    }

    private HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .timeout(Duration.ofSeconds(30))
            .header("X-CineFilm", "1");
    }

    private HttpRequest signIn(String password, String from) {
        return request("/api/session")
            .header("Content-Type", "application/json")
            .header("X-Forwarded-For", from)
            .POST(HttpRequest.BodyPublishers.ofString(
                "{\"name\":\"In flight\",\"password\":\"" + password + "\"}"))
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

    private int status(String cookie) throws Exception {
        return send(request("/api/session").header("Cookie", cookie).build()).statusCode();
    }

    private String ownersCookie() throws Exception {
        return cookieOf(send(request("/api/session").header("Content-Type", "application/json")
            .header(TestIngress.HEADER, TestIngress.SECRET)
            .POST(HttpRequest.BodyPublishers.ofString("{\"password\":\"sesame\"}")).build()));
    }

    private HttpResponse<String> asOwner(String cookie, String method, String path) throws Exception {
        return send(request(path).header("Cookie", cookie).header(TestIngress.HEADER, TestIngress.SECRET)
            .method(method, HttpRequest.BodyPublishers.noBody()).build());
    }

    @ParameterizedTest
    @ValueSource(strings = {"POST /password", "POST /disable"})
    void aSignInOvertakenByTheChangeLeavesNoWorkingSession(String change) throws Exception {
        PeopleDtos.NewPassword made = people.create("In flight", null);
        String owner = ownersCookie();
        CountDownLatch verified = new CountDownLatch(1);
        CountDownLatch changed = new CountDownLatch(1);
        doAnswer(call -> {
            boolean matches = (boolean) call.callRealMethod();
            verified.countDown();
            assertThat(changed.await(20, TimeUnit.SECONDS)).isTrue();
            return matches;
        }).when(encoder).matches(made.password().replace("-", ""), users.findById(made.person().id())
            .orElseThrow().getPasswordHash());

        CompletableFuture<HttpResponse<String>> signingIn = client.sendAsync(
            signIn(made.password(), "203.0.113.60"), HttpResponse.BodyHandlers.ofString());
        String[] parts = change.split(" ", -1);
        try {
            assertThat(verified.await(20, TimeUnit.SECONDS)).isTrue();
            assertThat(asOwner(owner, parts[0], "/api/admin/people/" + made.person().id() + parts[1]).statusCode())
                .isEqualTo(200);
        } finally {
            changed.countDown();
        }
        String cookie = cookieOf(signingIn.get(30, TimeUnit.SECONDS));

        assertThat(status(cookie)).isEqualTo(401);
    }

    @Test
    void aDisablingThatEndsSessionsLateLeavesTheSignInMadeSinceTheViewerWasEnabled() throws Exception {
        PeopleDtos.NewPassword made = people.create("In flight", null);
        long viewer = made.person().id();
        String before = cookieOf(send(signIn(made.password(), "203.0.113.62")));
        CountDownLatch committed = new CountDownLatch(1);
        CountDownLatch goOn = new CountDownLatch(1);
        doAnswer(call -> {
            committed.countDown();
            await(goOn);
            return call.callRealMethod();
        }).when(registry).endOlder(viewer, 1);
        String after;
        try (ExecutorService threads = Executors.newSingleThreadExecutor()) {
            Future<?> disabling = threads.submit(() -> people.disable(viewer));
            try {
                await(committed);
                people.enable(viewer);
                after = cookieOf(send(signIn(made.password(), "203.0.113.63")));
            } finally {
                goOn.countDown();
            }
            disabling.get(10, TimeUnit.SECONDS);
        }

        assertThat(status(after)).isEqualTo(200);
        assertThat(status(before)).isEqualTo(401);
    }

    @Test
    void disablingEndsALiveSignInAndTheListSaysSo() throws Exception {
        PeopleDtos.NewPassword made = people.create("In flight", null);
        String cookie = cookieOf(send(signIn(made.password(), "203.0.113.61")));
        assertThat(status(cookie)).isEqualTo(200);
        assertThat(people.list().people()).extracting(PeopleDtos.Person::signedIn).containsExactly(true);

        HttpResponse<String> disabled = asOwner(ownersCookie(), "POST",
            "/api/admin/people/" + made.person().id() + "/disable");

        JsonNode person = json.readTree(disabled.body());
        assertThat(person.get("signedIn").asBoolean()).isFalse();
        assertThat(status(cookie)).isEqualTo(401);
    }

    @Test
    void twoChangesOfOneAccountTakeTurnsSoThatNeitherIsLost() throws Exception {
        long viewer = people.create("Changed twice", null).person().id();
        CountDownLatch disabled = new CountDownLatch(1);
        CountDownLatch goOn = new CountDownLatch(1);
        try (ExecutorService threads = Executors.newFixedThreadPool(2)) {
            Future<?> disabling = threads.submit(() -> new TransactionTemplate(transactions)
                .executeWithoutResult(status -> {
                    people.disable(viewer);
                    disabled.countDown();
                    await(goOn);
                }));
            try {
                await(disabled);
                Future<?> resetting = threads.submit(() -> people.resetPassword(viewer));
                assertThatThrownBy(() -> resetting.get(500, TimeUnit.MILLISECONDS))
                    .isInstanceOf(TimeoutException.class);
                goOn.countDown();
                disabling.get(10, TimeUnit.SECONDS);
                resetting.get(10, TimeUnit.SECONDS);
            } finally {
                goOn.countDown();
            }
        }
        AppUser after = users.findById(viewer).orElseThrow();
        assertThat(after.isDisabled()).isTrue();
        assertThat(after.getSignInVersion()).isEqualTo(2);
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(10, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
    }
}
