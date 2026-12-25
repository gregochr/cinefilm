package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.TestData;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;

/** Ending a session whose stored sign-in is missing or cannot be read. */
class SignInEndedTest {

    private final List<Object> published = new ArrayList<>();

    @Test
    void aSessionThatHoldsNoSignInIsEndedAndAnnouncesNothing() {
        MockHttpSession session = new MockHttpSession();

        SignInEnded.endSession(session, published::add);

        assertThat(session.isInvalid()).isTrue();
        assertThat(published).isEmpty();
    }

    @Test
    void aStoredContextWithNobodyInItAnnouncesNothing() {
        MockHttpSession session = new MockHttpSession();
        session.setAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY,
            SecurityContextHolder.createEmptyContext());

        SignInEnded.endSession(session, published::add);

        assertThat(published).isEmpty();
    }

    @Test
    void aSessionEndedByAnotherAfterItWasReadAnnouncesNothing() {
        MockHttpSession session = new MockHttpSession() {
            @Override
            public void invalidate() {
                throw new IllegalStateException("already ended");
            }
        };
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW).toAuthentication());
        session.setAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY, context);

        SignInEnded.endSession(session, published::add);

        assertThat(published).isEmpty();
    }

    @Test
    void aSessionThatHasAlreadyEndedIsNoError() {
        MockHttpSession session = new MockHttpSession();
        session.invalidate();

        SignInEnded.endSession(session, published::add);

        assertThat(published).isEmpty();
    }
}
