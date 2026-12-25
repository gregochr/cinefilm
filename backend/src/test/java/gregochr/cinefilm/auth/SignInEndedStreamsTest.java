package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.TestIngress;
import gregochr.cinefilm.TrustedIngress;
import gregochr.cinefilm.transcode.CutList;
import gregochr.cinefilm.transcode.EncoderMode;
import gregochr.cinefilm.transcode.EncoderProcess;
import gregochr.cinefilm.transcode.FloorEncoder;
import gregochr.cinefilm.transcode.Ladder;
import gregochr.cinefilm.transcode.Rung;
import gregochr.cinefilm.transcode.SessionManager;
import gregochr.cinefilm.transcode.SessionSpec;
import gregochr.cinefilm.transcode.Transcoder;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.util.ReflectionTestUtils;

/**
 * A viewer's streams end with their sign-in, on the real wiring: the filter, the controller and the registry announce
 * it and the real session manager (its encoder replaced) acts on it. The owner's streams stay.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@TrustedIngress
class SignInEndedStreamsTest {

    private static final String PASSWORD = "amber reel quiet harbour lantern";
    private static final CutList CUTS = CutList.fromKeyframes(
        IntStream.range(0, 100).mapToObj(i -> i * 4000L).toList(), 400_000);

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

    @Autowired
    private SessionManager sessions;

    @MockitoBean
    private Transcoder transcoder;

    @TempDir
    Path library;

    private final HttpClient client = HttpClient.newHttpClient();
    private final List<String> made = new ArrayList<>();
    private AppUser viewer;
    private AppUser another;

    @BeforeEach
    void createViewer() throws IOException {
        viewer = users.save(new AppUser("Stream Viewer", Role.VIEWER, encoder.encode(PASSWORD), null, false,
            TestData.NOW));
        another = users.save(new AppUser("Other Stream Viewer", Role.VIEWER, encoder.encode(PASSWORD), null, false,
            TestData.NOW));
        when(transcoder.mode()).thenReturn(EncoderMode.SOFTWARE);
        when(transcoder.floorEncoder()).thenReturn(FloorEncoder.VAAPI);
        when(transcoder.start(any(), any())).thenReturn(mock(EncoderProcess.class));
    }

    @AfterEach
    void removeViewer() throws Exception {
        made.forEach(sessions::end);
        registry.endOlder(viewer.getId(), Long.MAX_VALUE);
        users.delete(viewer);
        registry.endOlder(another.getId(), Long.MAX_VALUE);
        users.delete(another);
        signInLog.awaitWrites();
        events.deleteAll();
    }

    private String stream(long userId, long editionId) throws IOException {
        return stream(userId, editionId, 0);
    }

    private String stream(long userId, long editionId, long version) throws IOException {
        Path source = Files.writeString(library.resolve("film-" + editionId + ".m4v"), "0123456789");
        List<Rung> rungs = Ladder.rungs(1080, 24_000_000, true, EncoderMode.VAAPI).subList(0, 2);
        String id = sessions.create(new SessionSpec(editionId, "Heat",
            List.of(new SessionSpec.PartSource(source, 1, 25.0)), CUTS, 1920, 1080, rungs, rungs.get(0), null, 0,
            true, null, userId, version)).id();
        made.add(id);
        return id;
    }

    private HttpRequest.Builder request() {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/session"))
            .timeout(Duration.ofSeconds(30))
            .header("X-CineFilm", "1");
    }

    private HttpResponse<String> send(HttpRequest request) throws Exception {
        return client.send(request, HttpResponse.BodyHandlers.ofString());
    }

    private String signIn() throws Exception {
        return signIn("Stream Viewer", null);
    }

    /** Signs in by name, in a browser that already holds {@code over}, if not null. */
    private String signIn(String name, String over) throws Exception {
        HttpRequest.Builder builder = request();
        if (over != null) {
            builder.header("Cookie", over);
        }
        HttpResponse<String> response = send(builder.header("Content-Type", "application/json")
            .header("X-Forwarded-For", "203.0.113.60")
            .header(TestIngress.HEADER, TestIngress.SECRET)
            .POST(HttpRequest.BodyPublishers.ofString(
                "{\"name\":\"" + name + "\",\"password\":\"" + PASSWORD + "\"}")).build());
        assertThat(response.statusCode()).isEqualTo(200);
        String set = response.headers().allValues("Set-Cookie").get(0);
        return set.substring(0, set.indexOf(';'));
    }

    private boolean alive(String id) {
        return sessions.userOf(id).isPresent();
    }

    @Test
    void aNewSignInEndsTheViewersStreamAndLeavesTheOwners() throws Exception {
        signIn();
        String theirs = stream(viewer.getId(), 1);
        String owners = stream(AppUser.OWNER_ID, 2);

        signIn();

        assertThat(alive(theirs)).isFalse();
        assertThat(alive(owners)).isTrue();
    }

    @Test
    void aSignOutEndsTheViewersStreamAndLeavesTheOwners() throws Exception {
        String cookie = signIn();
        String theirs = stream(viewer.getId(), 1);
        String owners = stream(AppUser.OWNER_ID, 2);

        assertThat(send(request().header("Cookie", cookie).DELETE().build()).statusCode()).isEqualTo(200);

        assertThat(alive(theirs)).isFalse();
        assertThat(alive(owners)).isTrue();
    }

    @Test
    void aRequestAfterAccessHasRunOutEndsTheViewersStreamAndLeavesTheOwners() throws Exception {
        String cookie = signIn();
        String theirs = stream(viewer.getId(), 1);
        String owners = stream(AppUser.OWNER_ID, 2);
        ReflectionTestUtils.setField(viewer, "accessUntil", Instant.EPOCH);
        viewer = users.save(viewer);
        assertThat(alive(theirs)).isTrue();

        assertThat(send(request().header("Cookie", cookie).build()).statusCode()).isEqualTo(401);

        assertThat(alive(theirs)).isFalse();
        assertThat(alive(owners)).isTrue();
    }

    @Test
    void anotherViewerSigningInOverTheSessionEndsTheFirstViewersStream() throws Exception {
        String cookie = signIn();
        String theirs = stream(viewer.getId(), 1);
        String owners = stream(AppUser.OWNER_ID, 2);

        signIn("Other Stream Viewer", cookie);

        assertThat(alive(theirs)).isFalse();
        assertThat(alive(owners)).isTrue();
    }

    @Test
    void aLateRefusalOfAnOlderSignInLeavesAStreamOfANewerVersion() throws Exception {
        String old = signIn();
        viewer.replacePassword(encoder.encode(PASSWORD));
        viewer = users.save(viewer);
        String newer = stream(viewer.getId(), 1, viewer.getSignInVersion());
        assertThat(viewer.getSignInVersion()).isEqualTo(1);

        assertThat(send(request().header("Cookie", old).build()).statusCode()).isEqualTo(401);

        assertThat(alive(newer)).isTrue();
    }
}
