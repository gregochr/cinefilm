package gregochr.cinefilm.transcode;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.SignedIn;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.TrustedIngress;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.auth.SecurityConfig;
import gregochr.cinefilm.auth.SignedInUser;
import gregochr.cinefilm.auth.ViewerCheck;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.GoneException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.config.ServiceUnavailableException;
import gregochr.cinefilm.transcode.SessionDtos.CreateRequest;
import gregochr.cinefilm.transcode.SessionDtos.RenditionDto;
import gregochr.cinefilm.transcode.SessionDtos.SessionCreated;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.security.authentication.AuthenticationCredentialsNotFoundException;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(HlsSessionController.class)
@Import(SecurityConfig.class)
@TrustedIngress
class HlsSessionControllerTest {

    private static final String ID = "5b0f1c1e-6a52-4d5e-9a4c-0a7d3c1f2b11";

    @TempDir
    Path dir;

    @Autowired
    private MockMvc mvc;

    @MockitoBean
    private SessionService service;

    @MockitoBean
    private ViewerCheck viewers;

    private static final SignedInUser VIEWER = new SignedInUser(2, "viewer", Role.VIEWER, TestData.NOW);

    private static final SessionCreated MADE = new SessionCreated(ID, "/api/sessions/" + ID + "/master.m3u8", "720p",
        List.of());

    // A MockitoBean answers false to a question it was not told of, and the filter asks about viewers too.
    @BeforeEach
    void theSignInsStand() {
        when(viewers.stillStands(new SignedInUser(1, "owner", Role.OWNER, TestData.NOW))).thenReturn(true);
        when(viewers.stillStands(new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW))).thenReturn(true);
    }

    private static final String BODY =
        "{\"audioStreamId\":3,\"startMs\":120000,\"quality\":\"auto\",\"probeKbps\":5000}";

    @Test
    void createReturns201WithTheSessionTheClientNeeds() throws Exception {
        when(service.create(1L, 40L, TestSessions.createRequest(3L, 120_000L, "auto", 5000L), 0L))
            .thenReturn(new SessionCreated(ID,
            "/api/sessions/" + ID + "/master.m3u8", "720p",
            List.of(new RenditionDto("original", 1080, 24_000_000, true), new RenditionDto("720p", 720, 2_500_000,
                false))));

        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content(BODY))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.sessionId").value(ID))
            .andExpect(jsonPath("$.masterUrl").value("/api/sessions/" + ID + "/master.m3u8"))
            .andExpect(jsonPath("$.startRung").value("720p"))
            .andExpect(jsonPath("$.renditions[0].id").value("original"))
            .andExpect(jsonPath("$.renditions[0].height").value(1080))
            .andExpect(jsonPath("$.renditions[0].bitrate").value(24_000_000))
            .andExpect(jsonPath("$.renditions[0].copy").value(true))
            .andExpect(jsonPath("$.renditions[1].id").value("720p"))
            .andExpect(jsonPath("$.renditions[1].copy").value(false));
    }

    @Test
    void createOptionalFieldsMayBeOmitted() throws Exception {
        when(service.create(1L, 40L, TestSessions.createRequest(null, null, "original", null), 0L))
            .thenReturn(new SessionCreated(ID,
            "/api/sessions/" + ID + "/master.m3u8", "original", List.of()));

        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"original\"}"))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.startRung").value("original"));
    }

    @Test
    void createForASplitFilmWhoseLaterPartsAreStillBeingIndexedIs503WithRetryAfterOne() throws Exception {
        when(service.create(1L, 41L, TestSessions.createRequest(null, null, "auto", null), 0L))
            .thenThrow(new SegmentNotReadyException("The film is still being prepared"));

        mvc.perform(post("/api/editions/41/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"auto\"}"))
            .andExpect(status().isServiceUnavailable())
            .andExpect(header().string("Retry-After", "1"))
            .andExpect(jsonPath("$.error").value("The film is still being prepared"));
    }

    @Test
    void createMapsTheServiceErrorsToTheirStatusesWithTheExactMessage() throws Exception {
        when(service.create(1L, 1L, TestSessions.createRequest(null, null, "bogus", null), 0L))
            .thenThrow(new BadRequestException("Invalid quality"));
        when(service.create(1L, 2L, TestSessions.createRequest(null, null, "auto", null), 0L))
            .thenThrow(new ConflictException("Transcoding is unavailable"));
        when(service.create(1L, 3L, TestSessions.createRequest(null, null, "auto", null), 0L))
            .thenThrow(new NotFoundException("No such edition"));

        mvc.perform(post("/api/editions/1/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"bogus\"}"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.error").value("Invalid quality"));
        mvc.perform(post("/api/editions/2/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"auto\"}"))
            .andExpect(status().isConflict()).andExpect(jsonPath("$.error").value("Transcoding is unavailable"));
        mvc.perform(post("/api/editions/3/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"auto\"}"))
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.error").value("No such edition"));
    }

    @Test
    void createWithAMalformedBodyOrIdIs400() throws Exception {
        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("not json"))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.error").value("Invalid request"));
        mvc.perform(post("/api/editions/abc/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content(BODY))
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.error").value("Invalid request"));

        verifyNoInteractions(service);
    }

    @Test
    void createNeedsTheSignInAndTheCsrfHeader() throws Exception {
        mvc.perform(post("/api/editions/40/sessions").header("X-CineFilm", "1").contentType("application/json")
                .content(BODY))
            .andExpect(status().isUnauthorized()).andExpect(jsonPath("$.error").value("Authentication required"));
        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.owner()).contentType("application/json")
                .content(BODY))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));

        verifyNoInteractions(service);
    }

    @Test
    void theMasterPlaylistIsServedAsHlsAndNeverCached() throws Exception {
        when(service.master(1L, ID)).thenReturn("#EXTM3U\n");

        mvc.perform(get("/api/sessions/" + ID + "/master.m3u8").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(header().string("Content-Type", "application/vnd.apple.mpegurl"))
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(content().string("#EXTM3U\n"));
    }

    @Test
    void theMediaPlaylistIsServedAsHlsAndNeverCached() throws Exception {
        when(service.media(1L, ID, "720p")).thenReturn("#EXTM3U\n#EXT-X-ENDLIST\n");

        mvc.perform(get("/api/sessions/" + ID + "/720p/index.m3u8").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(header().string("Content-Type", "application/vnd.apple.mpegurl"))
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(content().string("#EXTM3U\n#EXT-X-ENDLIST\n"));
    }

    @Test
    void aSegmentIsServedWithItsLengthAsMpegTsAndNeverCached() throws Exception {
        Path segment = Files.write(dir.resolve("seg-3.ts"), new byte[] {0x47, 1, 2, 3, 4});
        when(service.segment(1L, ID, "original", "seg-3.ts")).thenReturn(segment);

        mvc.perform(get("/api/sessions/" + ID + "/original/seg-3.ts").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(header().string("Content-Type", "video/mp2t"))
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(header().longValue("Content-Length", 5))
            .andExpect(content().bytes(new byte[] {0x47, 1, 2, 3, 4}));
    }

    @Test
    void aSegmentNotReadyIs503WithRetryAfterOneAndNeverA404() throws Exception {
        when(service.segment(1L, ID, "original", "seg-3.ts")).thenThrow(new SegmentNotReadyException());

        mvc.perform(get("/api/sessions/" + ID + "/original/seg-3.ts").with(SignedIn.owner()))
            .andExpect(status().isServiceUnavailable())
            .andExpect(header().string("Retry-After", "1"))
            .andExpect(jsonPath("$.error").value("The segment is not ready yet"));
    }

    @Test
    void aFailedSessionIs503WithoutRetryAfter() throws Exception {
        when(service.segment(1L, ID, "original", "seg-3.ts")).thenThrow(new SessionUnavailableException());

        mvc.perform(get("/api/sessions/" + ID + "/original/seg-3.ts").with(SignedIn.owner()))
            .andExpect(status().isServiceUnavailable())
            .andExpect(header().doesNotExist("Retry-After"))
            .andExpect(jsonPath("$.error").value("Transcoding failed for this session"));
    }

    @Test
    void anUnknownSessionOrSegmentIs404() throws Exception {
        when(service.master(1L, ID)).thenThrow(new NotFoundException("No such session"));
        when(service.media(1L, ID, "720p")).thenThrow(new NotFoundException("No such session"));
        when(service.segment(1L, ID, "720p", "seg-1000000.ts")).thenThrow(new NotFoundException("No such segment"));

        mvc.perform(get("/api/sessions/" + ID + "/master.m3u8").with(SignedIn.owner()))
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.error").value("No such session"));
        mvc.perform(get("/api/sessions/" + ID + "/720p/index.m3u8").with(SignedIn.owner()))
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.error").value("No such session"));
        mvc.perform(get("/api/sessions/" + ID + "/720p/seg-1000000.ts").with(SignedIn.owner()))
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.error").value("No such segment"));
    }

    @Test
    void createPassesTheViewingsPlaybackIdOn() throws Exception {
        String playback = "c1000000-0000-4000-8000-000000000001";
        CreateRequest named = new CreateRequest(null, null, "auto", null, playback);
        when(service.create(1L, 40L, named, 0L)).thenReturn(new SessionCreated(
            ID, "/api/sessions/" + ID + "/master.m3u8", "original", List.of()));

        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"auto\",\"playbackId\":\"" + playback + "\"}"))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.sessionId").value(ID));
    }

    @Test
    void createForAPlaybackStoppedFromAdminIs410NotA404OrANewSession() throws Exception {
        String playback = "c1000000-0000-4000-8000-000000000001";
        when(service.create(1L, 40L, new CreateRequest(null, null, "auto", null, playback), 0L))
            .thenThrow(new GoneException("Playback was stopped from Admin"));

        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"auto\",\"playbackId\":\"" + playback + "\"}"))
            .andExpect(status().isGone())
            .andExpect(jsonPath("$.error").value("Playback was stopped from Admin"));
    }

    @Test
    void thePlaylistsAndSegmentsOfASessionStoppedFromAdminAre410() throws Exception {
        when(service.master(1L, ID)).thenThrow(new GoneException("Playback was stopped from Admin"));
        when(service.media(1L, ID, "720p")).thenThrow(new GoneException("Playback was stopped from Admin"));
        when(service.segment(1L, ID, "720p",
            "seg-1.ts")).thenThrow(new GoneException("Playback was stopped from Admin"));

        for (String url : List.of("/api/sessions/" + ID + "/master.m3u8", "/api/sessions/" + ID + "/720p/index.m3u8",
            "/api/sessions/" + ID + "/720p/seg-1.ts")) {
            mvc.perform(get(url).with(SignedIn.owner()))
                .andExpect(status().isGone())
                .andExpect(jsonPath("$.error").value("Playback was stopped from Admin"));
        }
    }

    @Test
    void everyReadRouteNeedsTheSignIn() throws Exception {
        for (String url : List.of("/api/sessions/" + ID + "/master.m3u8", "/api/sessions/" + ID + "/720p/index.m3u8",
            "/api/sessions/" + ID + "/720p/seg-1.ts")) {
            mvc.perform(get(url)).andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("Authentication required"));
        }

        verifyNoInteractions(service);
    }

    @Test
    void deleteEndsTheSessionAndAnswers204() throws Exception {
        mvc.perform(delete("/api/sessions/" + ID).with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isNoContent());

        verify(service).end(1L, ID);
    }

    @Test
    void deleteNeedsTheSignInAndTheCsrfHeader() throws Exception {
        mvc.perform(delete("/api/sessions/" + ID).header("X-CineFilm", "1"))
            .andExpect(status().isUnauthorized()).andExpect(jsonPath("$.error").value("Authentication required"));
        mvc.perform(delete("/api/sessions/" + ID).with(SignedIn.owner()))
            .andExpect(status().isForbidden()).andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));

        verify(service, never()).end(1L, ID);
    }

    @Test
    void deleteOfAMalformedIdIs404() throws Exception {
        doThrow(new NotFoundException("No such session")).when(service).end(1L, "x");

        mvc.perform(delete("/api/sessions/x").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.error").value("No such session"));
    }

    @Test
    void everyRouteHandsTheServiceTheSignedInUsersId() throws Exception {
        CreateRequest request = TestSessions.createRequest(null, null, "auto", null);
        when(service.create(7L, 40L, request, 0L)).thenReturn(new SessionCreated(ID, "/m", "720p", List.of()));
        when(service.master(7L, ID)).thenReturn("#EXTM3U\n");
        when(service.media(7L, ID, "720p")).thenReturn("#EXTM3U\n");
        Path segment = Files.write(dir.resolve("seg-0.ts"), new byte[] {0x47});
        when(service.segment(7L, ID, "720p", "seg-0.ts")).thenReturn(segment);

        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.viewer(7)).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"auto\"}"))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.sessionId").value(ID));
        // Each body comes only from the stub for this user's id.
        mvc.perform(get("/api/sessions/" + ID + "/master.m3u8").with(SignedIn.viewer(7)))
            .andExpect(status().isOk())
            .andExpect(content().string("#EXTM3U\n"));
        mvc.perform(get("/api/sessions/" + ID + "/720p/index.m3u8").with(SignedIn.viewer(7)))
            .andExpect(status().isOk())
            .andExpect(content().string("#EXTM3U\n"));
        mvc.perform(get("/api/sessions/" + ID + "/720p/seg-0.ts").with(SignedIn.viewer(7)))
            .andExpect(status().isOk())
            .andExpect(content().bytes(new byte[] {0x47}));
        mvc.perform(delete("/api/sessions/" + ID).with(SignedIn.viewer(7)).header("X-CineFilm", "1"))
            .andExpect(status().isNoContent());

        verify(service).end(7L, ID);
    }

    @Test
    void theSessionIsMadeUnderTheSignInsVersion() throws Exception {
        SignedInUser third = new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW, 3);
        when(viewers.stillStands(third)).thenReturn(true);
        when(service.create(7L, 40L, TestSessions.createRequest(null, null, "auto", null), 3L))
            .thenReturn(new SessionCreated(ID, "/m", "720p", List.of()));

        mvc.perform(post("/api/editions/40/sessions").with(authentication(third.toAuthentication()))
                .header("X-CineFilm", "1").contentType("application/json").content("{\"quality\":\"auto\"}"))
            .andExpect(status().isCreated())
            // Answered only by the stub for version 3.
            .andExpect(jsonPath("$.sessionId").value(ID));
    }

    @Test
    void aSessionRefusedBecauseANewerSignInHasOneIs401() throws Exception {
        when(service.create(7L, 40L, TestSessions.createRequest(null, null, "auto", null), 0L))
            .thenThrow(new AuthenticationCredentialsNotFoundException("The sign-in has ended"));

        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.viewer(7)).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"auto\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
    }

    @Test
    void aViewerWithNoRoomIsA503WithTheMessage() throws Exception {
        when(service.create(7L, 40L, TestSessions.createRequest(null, null, "auto", null), 0L))
            .thenThrow(new ServiceUnavailableException("The server is busy with other viewings"));

        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.viewer(7)).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"quality\":\"auto\"}"))
            .andExpect(status().isServiceUnavailable())
            .andExpect(header().doesNotExist("Retry-After"))
            .andExpect(jsonPath("$.error").value("The server is busy with other viewings"));
    }

    @Test
    void aSessionMadeForASignInThatEndedMeanwhileIsEndedAndTheAnswerIs401() throws Exception {
        // Stands when the request arrives, and no longer once the session has been made.
        when(viewers.stillStands(VIEWER)).thenReturn(true, false);
        when(service.create(2L, 40L, TestSessions.createRequest(3L, 120_000L, "auto", 5000L), 0L)).thenReturn(MADE);

        mvc.perform(post("/api/editions/40/sessions").with(SignedIn.viewer()).header("X-CineFilm", "1")
                .contentType("application/json").content(BODY))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));

        verify(service).end(2L, ID);
    }

    @Test
    void aSignInThatCannotBeCheckedAfterwardsLeavesNoSessionBehind() throws Exception {
        when(viewers.stillStands(VIEWER)).thenReturn(true).thenThrow(new DataAccessResourceFailureException("away"));
        when(service.create(2L, 40L, TestSessions.createRequest(3L, 120_000L, "auto", 5000L), 0L)).thenReturn(MADE);

        assertThatThrownBy(() -> mvc.perform(post("/api/editions/40/sessions").with(SignedIn.viewer())
            .header("X-CineFilm", "1").contentType("application/json").content(BODY)))
            .hasCauseInstanceOf(DataAccessResourceFailureException.class);

        verify(service).end(2L, ID);
    }
}
