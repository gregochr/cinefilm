package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.TestData;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.RequestDispatcher;
import jakarta.servlet.ServletException;
import java.io.IOException;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.core.task.support.TaskExecutorAdapter;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.context.request.async.StandardServletAsyncWebRequest;
import org.springframework.web.context.request.async.WebAsyncManager;
import org.springframework.web.context.request.async.WebAsyncUtils;

/** The filter marks the request and, on a public one, drops every sign-in but a viewer's. */
class IngressFilterTest {

    private static final String SECRET = "TestOnlyIngressSecretNotARealOne0123456789";

    private final IngressFilter filter = new IngressFilter(new IngressPolicy(SECRET, false, false));

    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    private static void signInAs(Authentication authentication) {
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(authentication);
        SecurityContextHolder.setContext(context);
    }

    private static void signInAsTheOwner() {
        signInAs(new SignedInUser(1, "owner", Role.OWNER, TestData.NOW).toAuthentication());
    }

    private static void signInAsAViewer() {
        signInAs(new SignedInUser(2, "viewer", Role.VIEWER, TestData.NOW).toAuthentication());
    }

    /** Runs the filter and returns the authentication the rest of the chain saw. */
    private Authentication authenticationSeenDownstream(MockHttpServletRequest request)
        throws ServletException, IOException {
        AtomicReference<Authentication> seen = new AtomicReference<>();
        MockFilterChain chain = new MockFilterChain() {
            @Override
            public void doFilter(jakarta.servlet.ServletRequest req, jakarta.servlet.ServletResponse res) {
                seen.set(SecurityContextHolder.getContext().getAuthentication());
            }
        };
        filter.doFilter(request, new MockHttpServletResponse(), chain);
        return seen.get();
    }

    @Test
    void aRequestWithTheSecretIsMarkedTrustedAndKeepsItsSignIn() throws Exception {
        signInAsTheOwner();
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.addHeader(IngressPolicy.HEADER, SECRET);

        Authentication seen = authenticationSeenDownstream(request);

        assertThat(IngressFilter.isTrusted(request)).isTrue();
        assertThat(seen).isNotNull();
        assertThat(seen.getName()).isEqualTo("owner");
    }

    @Test
    void aRequestWithoutTheSecretIsMarkedPublicAndLosesItsSignIn() throws Exception {
        signInAsTheOwner();
        MockHttpServletRequest request = new MockHttpServletRequest();

        Authentication seen = authenticationSeenDownstream(request);

        assertThat(IngressFilter.isTrusted(request)).isFalse();
        assertThat(seen).isNull();
    }

    @Test
    void aViewersSignInCountsOnAPublicRequest() throws Exception {
        signInAsAViewer();
        MockHttpServletRequest request = new MockHttpServletRequest();

        Authentication seen = authenticationSeenDownstream(request);

        assertThat(IngressFilter.isTrusted(request)).isFalse();
        assertThat(seen).isNotNull();
        assertThat(seen.getName()).isEqualTo("viewer");
    }

    @Test
    void anAuthenticationThatIsNotOneOfOursIsDroppedFromAPublicRequestEvenWithTheViewersRole() throws Exception {
        signInAs(new TestingAuthenticationToken("viewer", "pw", "ROLE_VIEWER"));

        assertThat(authenticationSeenDownstream(new MockHttpServletRequest())).isNull();
    }

    /** Runs the first (REQUEST) dispatch, so the once-per-request marker is set as it is in a real container. */
    private MockHttpServletRequest requestAlreadyFilteredOnce(String secret) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setAsyncSupported(true);
        if (secret != null) {
            request.addHeader(IngressPolicy.HEADER, secret);
        }
        authenticationSeenDownstream(request);
        return request;
    }

    private static void finishAsyncWork(MockHttpServletRequest request) throws Exception {
        MockHttpServletResponse response = new MockHttpServletResponse();
        WebAsyncManager manager = WebAsyncUtils.getAsyncManager(request);
        manager.setTaskExecutor(new TaskExecutorAdapter(Runnable::run));
        manager.setAsyncWebRequest(new StandardServletAsyncWebRequest(request, response));
        manager.startCallableProcessing(() -> "done");
        request.setDispatcherType(DispatcherType.ASYNC);
    }

    @Test
    void anAsyncDispatchOfAPublicRequestLosesTheSignInToo() throws Exception {
        MockHttpServletRequest request = requestAlreadyFilteredOnce(null);
        finishAsyncWork(request);
        signInAsTheOwner();

        assertThat(authenticationSeenDownstream(request)).isNull();
    }

    @Test
    void anErrorDispatchOfAPublicRequestLosesTheSignInToo() throws Exception {
        MockHttpServletRequest request = requestAlreadyFilteredOnce(null);
        request.setDispatcherType(DispatcherType.ERROR);
        request.setAttribute(RequestDispatcher.ERROR_REQUEST_URI, "/api/home");
        signInAsTheOwner();

        assertThat(authenticationSeenDownstream(request)).isNull();
    }

    @Test
    void anAsyncDispatchWithTheSecretKeepsTheSignIn() throws Exception {
        MockHttpServletRequest request = requestAlreadyFilteredOnce(SECRET);
        finishAsyncWork(request);
        signInAsTheOwner();

        assertThat(authenticationSeenDownstream(request)).isNotNull();
        assertThat(IngressFilter.isTrusted(request)).isTrue();
    }

    @Test
    void aRequestTheFilterNeverSawIsPublic() {
        assertThat(IngressFilter.isTrusted(new MockHttpServletRequest())).isFalse();
    }
}
