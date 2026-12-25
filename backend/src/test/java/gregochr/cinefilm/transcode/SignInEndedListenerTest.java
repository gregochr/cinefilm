package gregochr.cinefilm.transcode;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;

import gregochr.cinefilm.auth.SignInEnded;
import org.junit.jupiter.api.Test;

/** The event's user and version reach the sessions unchanged. */
class SignInEndedListenerTest {

    @Test
    void endsThatUsersSessionsBelowThatVersion() {
        SessionManager sessions = mock(SessionManager.class);

        new SignInEndedListener(sessions).signInEnded(new SignInEnded(7, 4));

        verify(sessions).endUser(7, 4);
        verifyNoMoreInteractions(sessions);
    }
}
