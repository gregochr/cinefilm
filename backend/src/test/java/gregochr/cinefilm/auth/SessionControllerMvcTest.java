package gregochr.cinefilm.auth;

import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.SignedIn;
import gregochr.cinefilm.TestData;
import gregochr.cinefilm.TestIngress;
import gregochr.cinefilm.TrustedIngress;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.MockMvc;

/** The session routes through the real security chain: 401, the missing CSRF header, and the public request. */
@WebMvcTest(SessionController.class)
@Import({SecurityConfig.class, SignInRegistry.class})
@TrustedIngress
class SessionControllerMvcTest {

    private static final String JSON = "application/json";

    @Autowired
    private MockMvc mvc;

    @MockitoBean
    private SignInService signIns;

    private static SignedInUser viewer() {
        return new SignedInUser(2, "viewer", Role.VIEWER, TestData.NOW);
    }

    @Test
    void statusIs401WithNothingElseWhenSignedOut() throws Exception {
        mvc.perform(get("/api/session"))
            .andExpect(status().isUnauthorized())
            .andExpect(content().json("{\"authenticated\":false}", JsonCompareMode.STRICT));
    }

    @Test
    void statusNamesTheOwnerAndTheirRole() throws Exception {
        mvc.perform(get("/api/session").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(content().json("{\"authenticated\":true,\"name\":\"owner\",\"role\":\"OWNER\"}",
                JsonCompareMode.STRICT));
    }

    @Test
    void aRefusedSignInIs401WithNothingElse() throws Exception {
        when(signIns.signIn("viewer", "nope", true, "127.0.0.1", null)).thenReturn(new SignInResult.Refused());

        mvc.perform(post("/api/session").header("X-CineFilm", "1").contentType(JSON)
                .content("{\"name\":\"viewer\",\"password\":\"nope\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(content().json("{\"authenticated\":false}", JsonCompareMode.STRICT));
    }

    @Test
    void aSignInAnswersWithTheNameAndRole() throws Exception {
        when(signIns.signIn("viewer", "sesame", true, "127.0.0.1", null))
            .thenReturn(new SignInResult.SignedIn(viewer(), Duration.ofDays(7)));

        mvc.perform(post("/api/session").header("X-CineFilm", "1").contentType(JSON)
                .content("{\"name\":\"viewer\",\"password\":\"sesame\"}"))
            .andExpect(status().isOk())
            .andExpect(content().json("{\"authenticated\":true,\"name\":\"viewer\",\"role\":\"VIEWER\"}",
                JsonCompareMode.STRICT));
    }

    @Test
    void aSignInThatMustWaitIs429WithTheWaitInWholeSecondsRoundedUp() throws Exception {
        when(signIns.signIn("viewer", "nope", true, "127.0.0.1", null))
            .thenReturn(new SignInResult.Delayed(Duration.ofMillis(1001)));

        mvc.perform(post("/api/session").header("X-CineFilm", "1").contentType(JSON)
                .content("{\"name\":\"viewer\",\"password\":\"nope\"}"))
            .andExpect(status().isTooManyRequests())
            .andExpect(header().string("Retry-After", "2"))
            .andExpect(content().json("{\"authenticated\":false}", JsonCompareMode.STRICT));
    }

    @Test
    void theSignInRuleIsToldWhenARequestIsPublic() throws Exception {
        when(signIns.signIn(null, "sesame", false, "127.0.0.1", null)).thenReturn(new SignInResult.Refused());

        mvc.perform(post("/api/session").header("X-CineFilm", "1").header(TestIngress.HEADER, "wrong")
                .contentType(JSON).content("{\"password\":\"sesame\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void signInWithoutTheCineFilmHeaderIsForbidden() throws Exception {
        mvc.perform(post("/api/session").contentType(JSON).content("{\"password\":\"sesame\"}"))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));
    }

    @Test
    void signOutWithoutTheCineFilmHeaderIsForbidden() throws Exception {
        mvc.perform(delete("/api/session").with(SignedIn.owner()))
            .andExpect(status().isForbidden());
    }

    @Test
    void aTrustedSignOutIs200() throws Exception {
        mvc.perform(delete("/api/session").header("X-CineFilm", "1").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(content().json("{\"authenticated\":false}", JsonCompareMode.STRICT));
    }

    @Test
    void aPublicSignOutOfAnOwnerIs401() throws Exception {
        mvc.perform(delete("/api/session").header("X-CineFilm", "1").header(TestIngress.HEADER, "wrong")
                .with(SignedIn.owner()))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void aViewerSignsOutOnAPublicRequest() throws Exception {
        mvc.perform(delete("/api/session").header("X-CineFilm", "1").header(TestIngress.HEADER, "wrong")
                .with(SignedIn.viewer()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void aPublicRequestSeesAnOwnerSessionAsSignedOutButAViewersAsSignedIn() throws Exception {
        mvc.perform(get("/api/session").with(SignedIn.owner()).header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
        mvc.perform(get("/api/session").with(SignedIn.viewer()).header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.role").value("VIEWER"));
    }

    @Test
    void anOversizedBodyAnswersLikeAMalformedOneAndTriesNoPassword() throws Exception {
        String oversized = "{\"name\":\"viewer\",\"password\":\"" + "a".repeat(SessionController.MAX_BODY_CHARS)
            + "\"}";

        for (String body : new String[] {oversized, "{\"name\":"}) {
            mvc.perform(post("/api/session").header("X-CineFilm", "1").contentType(JSON).content(body))
                .andExpect(status().isBadRequest())
                .andExpect(content().json("{\"error\":\"Invalid request\"}", JsonCompareMode.STRICT));
        }
        verifyNoInteractions(signIns);
    }

    @Test
    void aBodyThatIsNotJsonIsStillRefusedByItsType() throws Exception {
        mvc.perform(post("/api/session").header("X-CineFilm", "1").contentType("text/plain")
                .content("{\"password\":\"sesame\"}"))
            .andExpect(status().isUnsupportedMediaType());
        verifyNoInteractions(signIns);
    }
}
