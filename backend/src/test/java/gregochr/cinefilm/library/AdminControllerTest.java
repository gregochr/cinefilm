package gregochr.cinefilm.library;

import static gregochr.cinefilm.TestData.NOW;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.SignedIn;
import gregochr.cinefilm.TrustedIngress;
import gregochr.cinefilm.auth.SecurityConfig;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.ratings.RatingsRefresher;
import gregochr.cinefilm.library.AdminDtos.Attention;
import gregochr.cinefilm.library.AdminDtos.AttentionItem;
import gregochr.cinefilm.library.AdminDtos.CandidateDto;
import gregochr.cinefilm.library.AdminDtos.CountsDto;
import gregochr.cinefilm.library.AdminDtos.ProgressDto;
import gregochr.cinefilm.library.AdminDtos.ScanStatusDto;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(AdminController.class)
@Import(SecurityConfig.class)
@TrustedIngress
class AdminControllerTest {

    private static final ScanStatusDto IDLE = new ScanStatusDto(false, "/media", null, null,
        new CountsDto(5, 1, 2, 3, 4, 6, 7, 8), null, false, false, null, false, false, false, null);

    @Autowired
    private MockMvc mvc;

    @MockitoBean
    private AdminService admin;

    @MockitoBean
    private ScanService scans;

    @MockitoBean
    private RatingsRefresher ratings;

    @Test
    void getScanWithRatingsNeverRefreshedAndNoKeyReportsNullAndDisabled() throws Exception {
        when(admin.status()).thenReturn(IDLE);

        mvc.perform(get("/api/admin/scan").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.ratingsLastRefreshedAt").value((Object) null))
            .andExpect(jsonPath("$.ratingsRunning").value(false))
            .andExpect(jsonPath("$.ratingsEnabled").value(false));
    }

    @Test
    void postRatingsRefreshStartsAForcedRefreshAndAnswers202WithTheStatus() throws Exception {
        when(admin.status()).thenReturn(IDLE);

        mvc.perform(post("/api/admin/ratings/refresh").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isAccepted())
            .andExpect(jsonPath("$.folder").value("/media"));

        verify(ratings).startForced();
    }

    @Test
    void postRatingsRefreshWhileOneRunsIs409WithTheMessage() throws Exception {
        doThrow(new ConflictException("A ratings refresh is already running")).when(ratings).startForced();

        mvc.perform(post("/api/admin/ratings/refresh").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isConflict())
            .andExpect(jsonPath("$.error").value("A ratings refresh is already running"));
    }

    @Test
    void postRatingsRefreshWithoutAKeyIs404WithTheMessage() throws Exception {
        doThrow(new NotFoundException("Ratings need an OMDb API key")).when(ratings).startForced();

        mvc.perform(post("/api/admin/ratings/refresh").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("Ratings need an OMDb API key"));
    }

    @Test
    void postRatingsRefreshWithoutTheCsrfHeaderIs403AndNeverStartsARefresh() throws Exception {
        mvc.perform(post("/api/admin/ratings/refresh").with(SignedIn.owner()))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));

        verify(ratings, never()).startForced();
    }

    @Test
    void postRatingsRefreshSignedOutIs401() throws Exception {
        mvc.perform(post("/api/admin/ratings/refresh").header("X-CineFilm", "1"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));

        verify(ratings, never()).startForced();
    }

    @Test
    void getScanReturnsTheStatusThePollingPanelReads() throws Exception {
        when(admin.status()).thenReturn(new ScanStatusDto(true, "/media", new ProgressDto(3, 10, "Heat.m4v"), null,
            new CountsDto(5, 1, 2, 3, 4, 6, 7, 8), NOW, true, true, NOW.minusSeconds(60), true, true, true,
            NOW.minusSeconds(30)));

        mvc.perform(get("/api/admin/scan").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.ratingsLastRefreshedAt").value("2024-03-31T23:30:00Z"))
            .andExpect(jsonPath("$.ratingsRunning").value(true))
            .andExpect(jsonPath("$.ratingsEnabled").value(true))
            .andExpect(jsonPath("$.openSubtitlesLastSearchedAt").value("2024-03-31T23:29:00Z"))
            .andExpect(jsonPath("$.openSubtitlesRunning").value(true))
            .andExpect(jsonPath("$.openSubtitlesEnabled").value(true))
            .andExpect(jsonPath("$.subtitleChecksRunning").value(true))
            .andExpect(jsonPath("$.subtitleChecksLastFinishedAt").value("2024-03-31T23:29:30Z"))
            .andExpect(jsonPath("$.running").value(true))
            .andExpect(jsonPath("$.folder").value("/media"))
            .andExpect(jsonPath("$.progress.processed").value(3))
            .andExpect(jsonPath("$.progress.total").value(10))
            .andExpect(jsonPath("$.progress.current").value("Heat.m4v"))
            .andExpect(jsonPath("$.counts.films").value(5))
            .andExpect(jsonPath("$.counts.newFiles").value(1))
            .andExpect(jsonPath("$.counts.missing").value(2))
            .andExpect(jsonPath("$.counts.protectedFiles").value(3))
            .andExpect(jsonPath("$.counts.needsConversion").value(4))
            .andExpect(jsonPath("$.counts.needsMatch").value(6))
            .andExpect(jsonPath("$.counts.filmsWithCredits").value(8))
            .andExpect(jsonPath("$.counts.unreadable").value(7));
    }

    @Test
    void getGroupingReportReturnsTheLinesAsItems() throws Exception {
        when(admin.groupingReport()).thenReturn(new AdminDtos.GroupingReport(List.of(
            new AdminDtos.GroupingChangeDto(NOW, "join", "Joined 2 files"))));

        mvc.perform(get("/api/admin/grouping-report").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.items[0].happenedAt").value("2024-03-31T23:30:00Z"))
            .andExpect(jsonPath("$.items[0].kind").value("join"))
            .andExpect(jsonPath("$.items[0].summary").value("Joined 2 files"));
    }

    @Test
    void getGroupingReportSignedOutIs401() throws Exception {
        mvc.perform(get("/api/admin/grouping-report")).andExpect(status().isUnauthorized());
    }

    @Test
    void postScanStartsAnAdminScanAndAnswers202WithTheStatus() throws Exception {
        when(admin.status()).thenReturn(IDLE);

        mvc.perform(post("/api/admin/scan").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isAccepted())
            .andExpect(jsonPath("$.folder").value("/media"));

        verify(scans).start("admin");
    }

    @Test
    void postScanWhileOneIsRunningIs409WithTheMessage() throws Exception {
        doThrow(new ScanAlreadyRunningException()).when(scans).start("admin");

        mvc.perform(post("/api/admin/scan").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isConflict())
            .andExpect(jsonPath("$.error").value("A scan is already running"));
    }

    @Test
    void postScanWithoutTheCsrfHeaderIs403AndNeverStartsAScan() throws Exception {
        mvc.perform(post("/api/admin/scan").with(SignedIn.owner()))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));

        verify(scans, never()).start("admin");
    }

    @Test
    void signedOutEveryAdminRouteIs401() throws Exception {
        mvc.perform(get("/api/admin/scan")).andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
        mvc.perform(post("/api/admin/scan").header("X-CineFilm", "1")).andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
        mvc.perform(get("/api/admin/attention")).andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));

        verify(scans, never()).start("admin");
    }

    @Test
    void getAttentionReturnsTheItemsWithTheirCandidates() throws Exception {
        when(admin.attention()).thenReturn(new Attention(List.of(new AttentionItem("needs-match", 9L, "Dune", null,
            "2 possible matches", List.of("Dune.m4v"),
            List.of(new CandidateDto(841, "Dune", 1984, 136, "/p.jpg", 72)), true, false, "/dune.jpg"),
            new AttentionItem("protected", 10L, "Kes", 1969, "Protected", List.of("Kes.m4v"), List.of(), false, true,
                null))));

        mvc.perform(get("/api/admin/attention").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.items[0].kind").value("needs-match"))
            .andExpect(jsonPath("$.items[0].filmId").value(9))
            .andExpect(jsonPath("$.items[0].browsable").value(false))
            .andExpect(jsonPath("$.items[0].title").value("Dune"))
            .andExpect(jsonPath("$.items[0].year").doesNotExist())
            .andExpect(jsonPath("$.items[0].detail").value("2 possible matches"))
            .andExpect(jsonPath("$.items[0].files[0]").value("Dune.m4v"))
            .andExpect(jsonPath("$.items[0].candidates[0].tmdbId").value(841))
            .andExpect(jsonPath("$.items[0].candidates[0].runtimeMinutes").value(136))
            .andExpect(jsonPath("$.items[0].candidates[0].posterPath").value("/p.jpg"))
            .andExpect(jsonPath("$.items[0].candidates[0].score").value(72))
            .andExpect(jsonPath("$.items[0].confident").value(true))
            .andExpect(jsonPath("$.items[0].posterPath").value("/dune.jpg"))
            .andExpect(jsonPath("$.items[1].posterPath").value((Object) null));
    }
}
