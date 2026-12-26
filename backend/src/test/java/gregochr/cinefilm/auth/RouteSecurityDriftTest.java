package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.SignedIn;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.TestIngress;
import gregochr.cinefilm.TrustedIngress;
import gregochr.cinefilm.library.ScanService;
import gregochr.cinefilm.plex.PlexCreditsImportService;
import gregochr.cinefilm.plex.PlexImportService;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpMethod;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.servlet.mvc.method.RequestMappingInfo;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/**
 * Drift guard for AGENTS.md rule 5 and rule 6: discovers every {@code /api/**} route the application maps and fails
 * when one is reachable without signing in, so a new controller cannot ship unprotected by forgetting to add itself
 * to a hand-kept list. The only routes allowed to answer a signed-out caller are the session endpoints, and the only
 * ones a viewer may call are those on {@link #VIEWER_ROUTES}, this test's own copy of the allowlist.
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@TrustedIngress
class RouteSecurityDriftTest {

    /** The signed-in sweep calls POST /api/admin/scan: a real scan must not start from a security test. */
    @MockitoBean
    private ScanService scans;

    /** The signed-in sweep calls POST /api/admin/plex/import: a real import must not start from a security test. */
    @MockitoBean
    private PlexImportService plexImports;

    /** The signed-in sweep calls POST /api/admin/plex/credits/import: no real import from a security test. */
    @MockitoBean
    private PlexCreditsImportService plexCreditsImports;

    /** The sweeps sign in a viewer who has no row, so the per-request check is told that one sign-in stands. */
    @MockitoSpyBean
    private ViewerCheck viewers;

    @BeforeEach
    void theViewersSignInStands() {
        doReturn(true).when(viewers).stillStands(new SignedInUser(2, "viewer", Role.VIEWER, TestData.NOW));
    }

    /** Routes that may be called signed out: sign in, check status, sign out. */
    private static final Set<String> SESSION_ROUTES = Set.of(
        "GET /api/session", "POST /api/session", "DELETE /api/session");

    /**
     * What a viewer may call, written out here independently of {@code SecurityConfig}: a route added to or dropped
     * from the production list fails the sweep below until this one says the same.
     */
    private static final Set<String> VIEWER_ROUTES = Set.of(
        "GET /api/films", "GET /api/films/{id}", "GET /api/people/{id}", "GET /api/collections",
        "GET /api/collections/{id}", "GET /api/search-index", "GET /api/home", "GET /api/art/{name}",
        "GET /api/editions/{id}/still", "GET /api/editions/{id}/stream",
        "GET /api/editions/{id}/subtitles/{streamIndex}.vtt", "GET /api/editions/{id}/forced-subtitles.vtt",
        "GET /api/editions/{id}/full-subtitles.vtt", "GET /api/media-files/{id}/subtitles/{streamIndex}.vtt",
        "GET /api/sessions/{id}/master.m3u8", "GET /api/sessions/{id}/{rung}/index.m3u8",
        "GET /api/sessions/{id}/{rung}/{file}",
        "PUT /api/editions/{id}/progress", "PUT /api/editions/{id}/continue-watching",
        "PUT /api/editions/{id}/playback-state", "PUT /api/films/{id}/preferences",
        "PUT /api/playback-health/{playbackId}",
        "POST /api/editions/{id}/watched", "POST /api/editions/{id}/sessions", "DELETE /api/sessions/{id}");

    @Autowired
    private MockMvc mvc;

    @Autowired
    private List<RequestMappingHandlerMapping> mappings;

    /** Every mapped {@code /api/**} route as {@code "METHOD /pattern"}, sorted. */
    private Set<String> apiRoutes() {
        Set<String> routes = new TreeSet<>();
        List<RequestMappingInfo> infos = mappings.stream()
            .flatMap(mapping -> mapping.getHandlerMethods().keySet().stream())
            .toList();
        for (RequestMappingInfo info : infos) {
            Set<String> patterns = info.getPathPatternsCondition().getPatternValues();
            Set<RequestMethod> methods = info.getMethodsCondition().getMethods();
            for (String pattern : patterns) {
                if (!pattern.startsWith("/api/")) {
                    continue;
                }
                if (methods.isEmpty()) {
                    routes.add("GET " + pattern);
                }
                methods.forEach(method -> routes.add(method + " " + pattern));
            }
        }
        return routes;
    }

    private static MockHttpServletRequestBuilder request(String route) {
        String[] parts = route.split(" ", 2);
        String path = parts[1].replaceAll("\\{[^}]+}", "1");
        return MockMvcRequestBuilders.request(HttpMethod.valueOf(parts[0]), path)
            .header("X-CineFilm", "1")
            .contentType("application/json")
            .content("{}");
    }

    @Test
    void discoveryFindsTheWholeApiSoTheGuardCannotPassByFindingNothing() {
        assertThat(apiRoutes()).contains(
            "GET /api/home", "GET /api/films", "GET /api/films/{id}", "GET /api/people/{id}",
            "GET /api/collections", "GET /api/collections/{id}", "GET /api/editions/{id}/stream",
            "GET /api/editions/{id}/still",
            "PUT /api/editions/{id}/progress", "POST /api/editions/{id}/watched",
            "PUT /api/films/{id}/preferences", "GET /api/session", "POST /api/session",
            "DELETE /api/session", "GET /api/admin/scan", "POST /api/admin/scan", "GET /api/admin/attention",
            "GET /api/media-files/{id}/subtitles/{streamIndex}.vtt",
            "GET /api/editions/{id}/subtitles/{streamIndex}.vtt", "GET /api/art/{name}", "GET /api/admin/plex",
            "POST /api/admin/plex/import", "GET /api/admin/plex/credits", "POST /api/admin/plex/credits/import",
            "POST /api/editions/{id}/sessions", "GET /api/sessions/{id}/master.m3u8",
            "GET /api/sessions/{id}/{rung}/index.m3u8", "GET /api/sessions/{id}/{rung}/{file}",
            "DELETE /api/sessions/{id}", "GET /api/admin/transcoding",
            "DELETE /api/admin/transcoding/sessions/{id}", "GET /api/admin/films/{id}/match",
            "POST /api/admin/films/{id}/match", "GET /api/admin/grouping-report",
            "GET /api/admin/films/{id}/editions", "PUT /api/admin/films/{id}/editions",
            "PUT /api/playback-health/{playbackId}", "GET /api/admin/playback-health",
            "GET /api/admin/settings", "PUT /api/admin/settings",
            "GET /api/admin/playback-health/{playbackId}", "GET /api/admin/playback-health/chart",
            "GET /api/editions/{id}/forced-subtitles.vtt",
            "GET /api/editions/{id}/full-subtitles.vtt",
            "GET /api/admin/subtitles", "GET /api/admin/subtitles/{id}/cues",
            "POST /api/admin/subtitles/{id}/attach", "POST /api/admin/subtitles/{id}/detach",
            "PUT /api/admin/subtitles/{id}/offset", "POST /api/admin/subtitles/{id}/verify",
            "DELETE /api/admin/subtitles/{id}/verify", "GET /api/admin/credits",
            "GET /api/admin/credits/auto-candidates",
            "PUT /api/admin/editions/{id}/credits", "DELETE /api/admin/editions/{id}/credits",
            "POST /api/admin/journeys", "PUT /api/admin/journeys/{id}/train",
            "DELETE /api/admin/journeys/{id}/train", "GET /api/admin/journeys",
            "DELETE /api/admin/journeys/{id}", "GET /api/admin/people/{id}/activity",
            "DELETE /api/admin/people/sign-ins");
    }

    @Test
    void theSessionEndpointsAreTheOnlyAllowListedRoutesAndAllExist() {
        assertThat(apiRoutes()).containsAll(SESSION_ROUTES);
    }

    @Test
    void everyOtherApiRouteReturns401JsonWithTheAuthenticationRequiredErrorWhenSignedOut() throws Exception {
        List<String> protectedRoutes = apiRoutes().stream().filter(r -> !SESSION_ROUTES.contains(r)).toList();
        assertThat(protectedRoutes).isNotEmpty();

        for (String route : protectedRoutes) {
            mvc.perform(request(route))
                .andExpect(status().isUnauthorized())
                .andExpect(header().doesNotExist("Location"))
                .andExpect(content().contentTypeCompatibleWith("application/json"))
                .andExpect(jsonPath("$.error").value("Authentication required"));
        }
    }

    @Test
    void signedInTheSameRoutesGetPastSecurityProvingTheRequestsAreWellFormed() throws Exception {
        List<String> protectedRoutes = apiRoutes().stream().filter(r -> !SESSION_ROUTES.contains(r)).toList();

        for (String route : protectedRoutes) {
            int status = mvc.perform(request(route).with(SignedIn.owner())).andReturn()
                .getResponse().getStatus();
            assertThat(status).as(route).isNotIn(401, 403);
        }
    }

    @Test
    void everyOtherApiRouteReturns401ToAnOwnerOnAPublicRequest() throws Exception {
        List<String> protectedRoutes = apiRoutes().stream().filter(r -> !SESSION_ROUTES.contains(r)).toList();
        assertThat(protectedRoutes).isNotEmpty();

        for (String route : protectedRoutes) {
            mvc.perform(request(route).with(SignedIn.owner()).header(TestIngress.HEADER, "wrong"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("Authentication required"));
        }
    }

    @Test
    void theStreamingSessionRoutesThatChangeStateAlsoNeedTheCsrfHeaderWhenSignedIn() throws Exception {
        List<String> mutating = List.of("POST /api/editions/{id}/sessions", "DELETE /api/sessions/{id}",
            "DELETE /api/admin/transcoding/sessions/{id}", "PUT /api/playback-health/{playbackId}",
            "POST /api/admin/subtitles/{id}/attach", "POST /api/admin/subtitles/{id}/detach",
            "PUT /api/admin/subtitles/{id}/offset", "POST /api/admin/subtitles/{id}/verify",
            "DELETE /api/admin/subtitles/{id}/verify", "PUT /api/admin/editions/{id}/credits",
            "DELETE /api/admin/editions/{id}/credits", "POST /api/admin/journeys",
            "PUT /api/admin/journeys/{id}/train", "DELETE /api/admin/journeys/{id}/train",
            "DELETE /api/admin/journeys/{id}");
        assertThat(apiRoutes()).containsAll(mutating);

        for (String route : mutating) {
            String[] parts = route.split(" ", 2);
            mvc.perform(MockMvcRequestBuilders.request(HttpMethod.valueOf(parts[0]),
                    parts[1].replaceAll("\\{[^}]+}", "1")).with(SignedIn.owner())
                    .contentType("application/json").content("{}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));
        }
    }

    @Test
    void anUnmappedApiPathIsAlsoBehindAuthenticationNotA404() throws Exception {
        mvc.perform(MockMvcRequestBuilders.get("/api/not-a-route"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
    }

    private List<String> protectedRoutes() {
        return apiRoutes().stream().filter(r -> !SESSION_ROUTES.contains(r)).toList();
    }

    private int statusOf(MockHttpServletRequestBuilder request) throws Exception {
        return mvc.perform(request).andReturn().getResponse().getStatus();
    }

    /** Sends every route as a viewer: the allowlisted get past security, every other is refused with 403. */
    private void sweepAsViewer(String ingressSecret) throws Exception {
        assertThat(apiRoutes()).containsAll(VIEWER_ROUTES);
        assertThat(protectedRoutes()).hasSizeGreaterThan(VIEWER_ROUTES.size());

        for (String route : protectedRoutes()) {
            MockHttpServletRequestBuilder request = request(route).with(SignedIn.viewer())
                .header(TestIngress.HEADER, ingressSecret);
            if (VIEWER_ROUTES.contains(route)) {
                assertThat(statusOf(request)).as(route).isNotIn(401, 403);
            } else {
                mvc.perform(request)
                    .andExpect(status().isForbidden())
                    .andExpect(content().contentTypeCompatibleWith("application/json"))
                    .andExpect(jsonPath("$.error").value("Not allowed"));
            }
        }
    }

    @Test
    void aViewerGetsExactlyTheAllowListedRoutesAndIsRefusedEveryOther() throws Exception {
        sweepAsViewer(TestIngress.SECRET);
    }

    @Test
    void aViewerOnAPublicRequestGetsTheSameRoutesAndNoMore() throws Exception {
        sweepAsViewer("wrong");
    }

    @Test
    void headIsAllowedToAViewerExactlyWhereGetIs() throws Exception {
        for (String route : protectedRoutes().stream().filter(r -> r.startsWith("GET ")).toList()) {
            int status = statusOf(request("HEAD " + route.substring(4)).with(SignedIn.viewer()));
            if (VIEWER_ROUTES.contains(route)) {
                assertThat(status).as(route).isNotIn(401, 403);
            } else {
                assertThat(status).as(route).isEqualTo(403);
            }
        }
    }

    /** A path that is allowed for one method is not thereby allowed for another, mapped or not. */
    @Test
    void aViewerIsRefusedEveryOtherMethodOnTheAllowListedPaths() throws Exception {
        for (String route : VIEWER_ROUTES) {
            String path = route.substring(route.indexOf(' ') + 1);
            for (String method : List.of("GET", "POST", "PUT", "PATCH", "DELETE")) {
                if (!VIEWER_ROUTES.contains(method + " " + path)) {
                    assertThat(statusOf(request(method + " " + path).with(SignedIn.viewer())))
                        .as(method + " " + path).isEqualTo(403);
                }
            }
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"/api/not-a-route", "/api", "/api/films/1/anything", "/api/editions/1",
        "/api/sessions/1", "/api/sessions/1/a/b/c", "/api/art/a/b", "/api/session/anything", "/api/admin",
        "/api/journeys/link-map"})
    void aViewerIsRefusedAnythingElseUnderApiMappedOrNot(String path) throws Exception {
        mvc.perform(MockMvcRequestBuilders.get(path).with(SignedIn.viewer()))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Not allowed"));
    }
}
