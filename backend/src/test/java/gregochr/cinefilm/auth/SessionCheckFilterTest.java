package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import jakarta.servlet.DispatcherType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.util.WebUtils;

/** What a request is left with when its sign-in stands, does not, or cannot be checked. */
@ExtendWith(MockitoExtension.class)
class SessionCheckFilterTest {

    private static final SignedInUser VIEWER = new SignedInUser(7, "viewer", Role.VIEWER, TestData.NOW);

    @Mock
    private ViewerCheck check;

    @Mock
    private ApplicationEventPublisher events;

    @InjectMocks
    private SessionCheckFilter filter;

    private final MockHttpServletRequest request = new MockHttpServletRequest();
    private final MockFilterChain chain = new MockFilterChain();

    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    private Authentication afterFiltering() throws Exception {
        filter.doFilter(request, new MockHttpServletResponse(), chain);
        assertThat(chain.getRequest()).isSameAs(request);
        return SecurityContextHolder.getContext().getAuthentication();
    }

    private MockHttpSession signedIn() {
        SecurityContextHolder.getContext().setAuthentication(VIEWER.toAuthentication());
        return (MockHttpSession) request.getSession(true);
    }

    @Test
    void aSignedOutRequestIsNotChecked() throws Exception {
        assertThat(afterFiltering()).isNull();

        verifyNoInteractions(check);
    }

    @Test
    void aSignInThatStandsIsLeftAlone() throws Exception {
        MockHttpSession session = signedIn();
        when(check.stillStands(VIEWER)).thenReturn(true);

        assertThat(afterFiltering().getPrincipal()).isEqualTo(VIEWER);
        assertThat(session.isInvalid()).isFalse();
        verifyNoInteractions(events);
    }

    @Test
    void aSignInThatNoLongerStandsLosesItsSessionAndGoesOnSignedOut() throws Exception {
        MockHttpSession session = signedIn();
        when(check.stillStands(VIEWER)).thenReturn(false);

        assertThat(afterFiltering()).isNull();
        assertThat(session.isInvalid()).isTrue();
        verify(events).publishEvent((Object) new SignInEnded(7, 1));
    }

    @Test
    void aListenerThatFailsDoesNotFailTheRequest() throws Exception {
        signedIn();
        when(check.stillStands(VIEWER)).thenReturn(false);
        doThrow(new IllegalStateException("listener")).when(events).publishEvent((Object) new SignInEnded(7, 1));

        assertThat(afterFiltering()).isNull();
    }

    @Test
    void anOwnersRefusedSignInAnnouncesNothing() throws Exception {
        SignedInUser owner = new SignedInUser(1, "owner", Role.OWNER, TestData.NOW);
        SecurityContextHolder.getContext().setAuthentication(owner.toAuthentication());
        when(check.stillStands(owner)).thenReturn(false);

        assertThat(afterFiltering()).isNull();
        verifyNoInteractions(events);
    }

    @Test
    void aSignInWithNoSessionThatNoLongerStandsGoesOnSignedOut() throws Exception {
        SecurityContextHolder.getContext().setAuthentication(VIEWER.toAuthentication());
        when(check.stillStands(VIEWER)).thenReturn(false);

        assertThat(afterFiltering()).isNull();
    }

    @Test
    void whenTheCheckFailsTheRequestIsRefusedButTheSessionIsKept() throws Exception {
        MockHttpSession session = signedIn();
        when(check.stillStands(VIEWER)).thenThrow(new DataAccessResourceFailureException("away"));

        assertThat(afterFiltering()).isNull();
        assertThat(session.isInvalid()).isFalse();
        verifyNoInteractions(events);
    }

    @ParameterizedTest
    @EnumSource(value = DispatcherType.class, names = {"ASYNC", "ERROR"})
    void aLaterDispatchOfTheSameRequestIsCheckedAgain(DispatcherType type) throws Exception {
        signedIn();
        request.setDispatcherType(type);
        if (type == DispatcherType.ERROR) {
            request.setAttribute(WebUtils.ERROR_REQUEST_URI_ATTRIBUTE, "/api/home");
        }
        when(check.stillStands(VIEWER)).thenReturn(false);

        assertThat(afterFiltering()).isNull();
    }
}
