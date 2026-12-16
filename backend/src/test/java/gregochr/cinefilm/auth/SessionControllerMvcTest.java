package gregochr.cinefilm.auth;

import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.TestIngress;
import gregochr.cinefilm.TrustedIngress;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/** The session routes through the real security chain: 401, the missing CSRF header, and the public request. */
@WebMvcTest(SessionController.class)
@Import(SecurityConfig.class)
@TrustedIngress
class SessionControllerMvcTest {

    private static final String JSON = "application/json";

    @Autowired
    private MockMvc mvc;

    @MockitoBean
    private PasswordChecker passwords;

    @Test
    void statusIs401WhenSignedOut() throws Exception {
        mvc.perform(get("/api/session"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void statusIs200WhenSignedIn() throws Exception {
        mvc.perform(get("/api/session").with(user("owner")))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.authenticated").value(true));
    }

    @Test
    void aWrongPasswordIs401() throws Exception {
        when(passwords.matches("nope")).thenReturn(false);

        mvc.perform(post("/api/session").header("X-CineFilm", "1").contentType(JSON)
                .content("{\"password\":\"nope\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void signInWithoutTheCineFilmHeaderIsForbidden() throws Exception {
        when(passwords.matches("sesame")).thenReturn(true);

        mvc.perform(post("/api/session").contentType(JSON).content("{\"password\":\"sesame\"}"))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));
    }

    @Test
    void signOutWithoutTheCineFilmHeaderIsForbidden() throws Exception {
        mvc.perform(delete("/api/session").with(user("owner")))
            .andExpect(status().isForbidden());
    }

    @Test
    void aTrustedSignOutIs200() throws Exception {
        mvc.perform(delete("/api/session").header("X-CineFilm", "1").with(user("owner")))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void aPublicSignOutIs401() throws Exception {
        mvc.perform(delete("/api/session").header("X-CineFilm", "1").header(TestIngress.HEADER, "wrong")
                .with(user("owner")))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void theRightPasswordSignsIn() throws Exception {
        when(passwords.matches("sesame")).thenReturn(true);

        mvc.perform(post("/api/session").header("X-CineFilm", "1").contentType(JSON)
                .content("{\"password\":\"sesame\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.authenticated").value(true));
    }

    @Test
    void aPublicRequestCannotSignInEvenWithTheRightPassword() throws Exception {
        when(passwords.matches("sesame")).thenReturn(true);

        mvc.perform(post("/api/session").header("X-CineFilm", "1").header(TestIngress.HEADER, "wrong")
                .contentType(JSON).content("{\"password\":\"sesame\"}"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
    }

    @Test
    void aPublicRequestSeesAnOwnerSessionAsSignedOut() throws Exception {
        mvc.perform(get("/api/session").with(user("owner")).header(TestIngress.HEADER, "wrong"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.authenticated").value(false));
    }
}
