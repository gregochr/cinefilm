package gregochr.cinefilm.auth;

import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.TestIngress;
import gregochr.cinefilm.TrustedIngress;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

/**
 * A request without the proxy's secret is public: the owner cannot sign in, an owner's session counts for nothing, the
 * commit is hidden, and only health and the SPA shell answer. The default MockMvc header is the right secret, so a
 * public request sets its own wrong value (or an empty one).
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@TrustedIngress
class PublicIngressApiTest {

    private static final String JSON = "application/json";

    @Autowired
    private MockMvc mvc;

    /** Signs the owner in and returns the session the server made for it. */
    private MockHttpSession signedInAsOwner() throws Exception {
        return (MockHttpSession) mvc.perform(post("/api/session").header("X-CineFilm", "1").contentType(JSON)
                .content("{\"password\":\"sesame\"}"))
            .andExpect(status().isOk())
            .andReturn().getRequest().getSession(false);
    }

    @Test
    void aPublicRequestCannotSignInEvenWithTheRightPassword() throws Exception {
        mvc.perform(post("/api/session").header(TestIngress.HEADER, "wrong").header("X-CineFilm", "1")
                .contentType(JSON).content("{\"password\":\"sesame\"}").remoteAddress("192.0.2.33"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void aPublicSignOutCannotEndTheOwnersSession() throws Exception {
        MockHttpSession session = signedInAsOwner();

        mvc.perform(delete("/api/session").session(session).header(TestIngress.HEADER, "wrong")
                .header("X-CineFilm", "1"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));

        mvc.perform(get("/api/home").session(session)).andExpect(status().isOk());
    }

    @Test
    void aPublicSignInLeavesNoSession() throws Exception {
        MockHttpSession session = new MockHttpSession();
        mvc.perform(post("/api/session").session(session).header(TestIngress.HEADER, "").header("X-CineFilm", "1")
                .contentType(JSON).content("{\"password\":\"sesame\"}").remoteAddress("192.0.2.34"))
            .andExpect(status().isUnauthorized());

        mvc.perform(get("/api/session").session(session))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void anOwnerSessionIsSignedOutOnAPublicRequestButWorksThroughTheProxy() throws Exception {
        MockHttpSession session = signedInAsOwner();
        mvc.perform(get("/api/home").session(session)).andExpect(status().isOk());

        mvc.perform(get("/api/home").session(session).header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
        mvc.perform(get("/api/session").session(session).header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
        mvc.perform(get("/api/home").session(session)).andExpect(status().isOk());
    }

    @ParameterizedTest
    @ValueSource(strings = {"wrong", ""})
    void theCommitIsHiddenFromAPublicRequest(String value) throws Exception {
        mvc.perform(get("/actuator/info").header(TestIngress.HEADER, value))
            .andExpect(status().isUnauthorized());
    }

    @Test
    void theCommitIsShownThroughTheProxyWithNoSignIn() throws Exception {
        mvc.perform(get("/actuator/info"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.git.commit.id.full").exists());
    }

    @Test
    void healthStaysOpenToAPublicRequestAndShowsNoDetails() throws Exception {
        mvc.perform(get("/actuator/health").header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.status").value("UP"))
            .andExpect(jsonPath("$.components").doesNotExist());
        mvc.perform(get("/actuator/health/container").header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isOk());
    }

    @ParameterizedTest
    @ValueSource(strings = {"/index.html", "/library", "/films/12/play", "/admin"})
    void theSpaShellStillLoadsOnAPublicRequest(String path) throws Exception {
        mvc.perform(get(path).header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isOk())
            .andExpect(content().string(containsString("<div id=\"root\"></div>")));
    }
}
