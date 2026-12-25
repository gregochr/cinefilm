package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import gregochr.cinefilm.auth.SessionController.Status;
import gregochr.cinefilm.config.BadRequestException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.AuthorityUtils;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import tools.jackson.databind.json.JsonMapper;

/** The controller in isolation: which authentication states count as signed in, and what a sign-in leaves behind. */
@ExtendWith(MockitoExtension.class)
class SessionControllerTest {

    private static final SignedInUser OWNER = new SignedInUser(1, "owner", Role.OWNER, TestData.NOW);
    private static final SignedInUser VIEWER = new SignedInUser(2, "viewer", Role.VIEWER, TestData.NOW);

    @Mock
    private SignInService signIns;

    @Mock
    private SignInRegistry registry;

    @Mock
    private ApplicationEventPublisher events;

    @Spy
    private JsonMapper mapper = JsonMapper.builder().build();

    @InjectMocks
    private SessionController controller;

    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    private ResponseEntity<Status> statusFor(Authentication authentication) {
        SecurityContextHolder.getContext().setAuthentication(authentication);
        return controller.status();
    }

    @Test
    void noAuthenticationAtAllIsSignedOut() {
        ResponseEntity<Status> response = statusFor(null);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(response.getBody()).isEqualTo(new Status(false, null, null));
    }

    @Test
    void anAuthenticationThatIsNotMarkedAuthenticatedIsSignedOut() {
        Authentication pending = UsernamePasswordAuthenticationToken.unauthenticated(OWNER, null);

        assertThat(statusFor(pending).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    @Test
    void anAuthenticationThatIsNotOneOfOursIsSignedOutEvenWithTheOwnersRole() {
        Authentication other = new TestingAuthenticationToken("owner", "pw",
            AuthorityUtils.createAuthorityList("ROLE_OWNER"));
        assertThat(other.isAuthenticated()).isTrue();

        ResponseEntity<Status> response = statusFor(other);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(response.getBody()).isEqualTo(new Status(false, null, null));
    }

    @Test
    void theAnonymousTokenIsSignedOutEvenThoughItIsMarkedAuthenticated() {
        Authentication anonymous = new AnonymousAuthenticationToken("key", "anonymousUser",
            AuthorityUtils.createAuthorityList("ROLE_ANONYMOUS"));

        assertThat(statusFor(anonymous).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    @Test
    void aSignedInUserIsToldTheirNameAndRole() {
        ResponseEntity<Status> response = statusFor(VIEWER.toAuthentication());

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).isEqualTo(new Status(true, "viewer", Role.VIEWER));
    }

    private static MockHttpServletRequest requestMarked(String ingressHeader) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        if (ingressHeader != null) {
            request.addHeader(IngressPolicy.HEADER, ingressHeader);
        }
        new IngressFilter(new IngressPolicy("TestOnlyIngressSecretNotARealOne0123456789", false, false))
            .doFilter(request, new MockHttpServletResponse(), new MockFilterChain());
        return request;
    }

    private static MockHttpServletRequest with(MockHttpServletRequest request, String body) {
        request.setContent(body.getBytes(StandardCharsets.UTF_8));
        return request;
    }

    private static MockHttpServletRequest login(MockHttpServletRequest request, String name) {
        String named = name == null ? "" : "\"name\":\"" + name + "\",";
        return with(request, "{" + named + "\"password\":\"sesame\"}");
    }

    /** A sign-in body for the viewer of exactly {@code length} characters, padded in a field nobody reads. */
    private static String bodyOfLength(int length) {
        String start = "{\"name\":\"viewer\",\"password\":\"sesame\",\"pad\":\"";
        return start + "a".repeat(length - start.length() - 2) + "\"}";
    }

    @Test
    void theSignInRuleIsToldTheRequestCameThroughTheProxy() throws Exception {
        MockHttpServletRequest request = requestMarked("TestOnlyIngressSecretNotARealOne0123456789");
        when(signIns.signIn(null, "sesame", true, "127.0.0.1", null))
            .thenReturn(new SignInResult.SignedIn(OWNER, null));

        ResponseEntity<Status> response = controller.signIn(login(request, null), new MockHttpServletResponse());

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).isEqualTo(new Status(true, "owner", Role.OWNER));
        assertThat(SecurityContextHolder.getContext().getAuthentication().getName()).isEqualTo("owner");
        // The owner's session keeps the container's default idle limit.
        assertThat(request.getSession(false).getMaxInactiveInterval()).isZero();
        verify(registry).register(OWNER, request.getSession(false));
    }

    @Test
    void aRequestTheIngressFilterNeverSawIsPublicAndARefusalMakesNoSession() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        when(signIns.signIn(null, "sesame", false, "127.0.0.1", null)).thenReturn(new SignInResult.Refused());

        ResponseEntity<Status> response = controller.signIn(login(request, null), new MockHttpServletResponse());

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(response.getBody()).isEqualTo(new Status(false, null, null));
        assertThat(request.getSession(false)).isNull();
        verifyNoInteractions(registry);
    }

    @Test
    void aSignInThatMustWaitMakesNoSessionAndSaysHowLongFromTheClientsAddress() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr("203.0.113.9");
        when(signIns.signIn("viewer", "sesame", false, "203.0.113.9", null))
            .thenReturn(new SignInResult.Delayed(Duration.ofSeconds(8)));

        ResponseEntity<Status> response = controller.signIn(login(request, "viewer"), new MockHttpServletResponse());

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(response.getHeaders().getFirst("Retry-After")).isEqualTo("8");
        assertThat(response.getBody()).isEqualTo(new Status(false, null, null));
        assertThat(request.getSession(false)).isNull();
        verifyNoInteractions(registry);
    }

    @Test
    void aViewersSessionIsGivenTheTimeLeftRoundedUpToAWholeSecond() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        when(signIns.signIn("viewer", "sesame", false, "127.0.0.1", null))
            .thenReturn(new SignInResult.SignedIn(VIEWER, Duration.ofMillis(500)));

        controller.signIn(login(request, "viewer"), new MockHttpServletResponse());

        assertThat(request.getSession(false).getMaxInactiveInterval()).isEqualTo(1);
    }

    @Test
    void aRefusedSignInLeavesTheExistingSessionAlone() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        MockHttpSession session = (MockHttpSession) request.getSession(true);
        when(signIns.signIn("viewer", "sesame", false, "127.0.0.1", null)).thenReturn(new SignInResult.Refused());

        controller.signIn(login(request, "viewer"), new MockHttpServletResponse());

        assertThat(session.isInvalid()).isFalse();
    }

    @Test
    void signingInReplacesTheOldSessionAndNothingItHeldCarriesOver() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        MockHttpSession old = (MockHttpSession) request.getSession(true);
        old.setAttribute("leftOver", "theOwners");
        when(signIns.signIn("viewer", "sesame", false, "127.0.0.1", null))
            .thenReturn(new SignInResult.SignedIn(VIEWER, Duration.ofDays(7)));

        controller.signIn(login(request, "viewer"), new MockHttpServletResponse());

        assertThat(old.isInvalid()).isTrue();
        assertThat(request.getSession(false).getAttribute("leftOver")).isNull();
        SecurityContext saved = (SecurityContext) request.getSession(false)
            .getAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY);
        assertThat(saved.getAuthentication().getPrincipal()).isEqualTo(VIEWER);
        assertThat(request.getSession(false).getMaxInactiveInterval()).isEqualTo(604_800);
        verify(registry).register(VIEWER, request.getSession(false));
    }

    @Test
    void aBodyAtTheLimitIsRead() throws Exception {
        MockHttpServletRequest request = with(new MockHttpServletRequest(),
            bodyOfLength(SessionController.MAX_BODY_CHARS));
        when(signIns.signIn("viewer", "sesame", false, "127.0.0.1", null)).thenReturn(new SignInResult.Refused());

        ResponseEntity<Status> response = controller.signIn(request, new MockHttpServletResponse());

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    @Test
    void aBodyOneCharacterOverTheLimitTriesNoPassword() {
        MockHttpServletRequest request = with(new MockHttpServletRequest(),
            bodyOfLength(SessionController.MAX_BODY_CHARS + 1));

        assertThatThrownBy(() -> controller.signIn(request, new MockHttpServletResponse()))
            .isInstanceOf(BadRequestException.class).hasMessage("Invalid request");
        verifyNoInteractions(signIns, registry, mapper);
    }

    @Test
    void aBodyThatIsNotALoginTriesNoPasswordAndItsTextIsNotKept() {
        for (String body : new String[] {"", "null", "{\"password\":\"secret-sentinel\"", "[]"}) {
            MockHttpServletRequest request = with(new MockHttpServletRequest(), body);

            assertThatThrownBy(() -> controller.signIn(request, new MockHttpServletResponse()))
                .isInstanceOf(BadRequestException.class).hasMessage("Invalid request").hasNoCause();
        }
        verifyNoInteractions(signIns, registry);
    }

    @Test
    void theLoginBodyNeverShowsItsValues() {
        assertThat(new SessionController.Login("viewer", "hunter2-sentinel").toString())
            .isEqualTo("Login[name=***, password=***]");
    }

    @Test
    void signOutFromOutsideTheProxyWithNoViewerIsRefusedAndLeavesTheSessionAlone() throws Exception {
        MockHttpServletRequest request = requestMarked(null);
        MockHttpSession session = (MockHttpSession) request.getSession(true);

        ResponseEntity<Status> response = controller.signOut(request);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(response.getBody()).isEqualTo(new Status(false, null, null));
        assertThat(session.isInvalid()).isFalse();
        verifyNoInteractions(events);
    }

    @Test
    void aViewerSignsOutFromOutsideTheProxy() throws Exception {
        MockHttpServletRequest request = requestMarked(null);
        MockHttpSession session = (MockHttpSession) request.getSession(true);
        SecurityContextHolder.getContext().setAuthentication(VIEWER.toAuthentication());
        holding(session, VIEWER);

        ResponseEntity<Status> response = controller.signOut(request);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(session.isInvalid()).isTrue();
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        verify(events).publishEvent((Object) new SignInEnded(2, 1));
    }

    @Test
    void theOwnersSignOutAnnouncesNothing() throws Exception {
        MockHttpServletRequest request = requestMarked("TestOnlyIngressSecretNotARealOne0123456789");
        SecurityContextHolder.getContext().setAuthentication(OWNER.toAuthentication());
        holding((MockHttpSession) request.getSession(true), OWNER);

        controller.signOut(request);

        verifyNoInteractions(events);
    }

    @Test
    void signOutAfterAFailedCheckStillAnnouncesWhoseSessionEnded() throws Exception {
        MockHttpServletRequest request = requestMarked("TestOnlyIngressSecretNotARealOne0123456789");
        // The check failed: the request is signed out, but the session still holds the viewer's sign-in.
        holding((MockHttpSession) request.getSession(true), VIEWER);

        controller.signOut(request);

        verify(events).publishEvent((Object) new SignInEnded(2, 1));
    }

    @Test
    void signOutThroughTheProxyEndsTheSession() throws Exception {
        MockHttpServletRequest request = requestMarked("TestOnlyIngressSecretNotARealOne0123456789");
        MockHttpSession session = (MockHttpSession) request.getSession(true);

        ResponseEntity<Status> response = controller.signOut(request);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).isEqualTo(new Status(false, null, null));
        assertThat(session.isInvalid()).isTrue();
    }

    @Test
    void signOutThroughTheProxyWithNoSessionIsHarmless() throws Exception {
        MockHttpServletRequest request = requestMarked("TestOnlyIngressSecretNotARealOne0123456789");

        assertThat(controller.signOut(request).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(request.getSession(false)).isNull();
    }

    private static void holding(MockHttpSession session, SignedInUser user) {
        SecurityContext context = SecurityContextHolder.createEmptyContext();
        context.setAuthentication(user.toAuthentication());
        session.setAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY, context);
    }

    // Signs "over" over a session that holds "held", and returns that old session.
    private MockHttpSession signInOver(SignedInUser held, SignedInUser over) throws Exception {
        MockHttpServletRequest request = requestMarked("TestOnlyIngressSecretNotARealOne0123456789");
        request.setMethod("POST");
        request.setContent("{\"name\":\"x\",\"password\":\"y\"}".getBytes(StandardCharsets.UTF_8));
        MockHttpSession old = (MockHttpSession) request.getSession(true);
        holding(old, held);
        when(signIns.signIn("x", "y", true, request.getRemoteAddr(), null))
            .thenReturn(new SignInResult.SignedIn(over, null));

        controller.signIn(request, new MockHttpServletResponse());

        assertThat(old.isInvalid()).isTrue();
        return old;
    }

    @Test
    void aViewerSigningInOverAnotherViewersSessionAnnouncesThatOnesEnd() throws Exception {
        signInOver(VIEWER, new SignedInUser(3, "other", Role.VIEWER, TestData.NOW));

        verify(events).publishEvent((Object) new SignInEnded(2, 1));
    }

    @Test
    void theOwnerSigningInOverAViewersSessionAnnouncesTheViewersEnd() throws Exception {
        signInOver(VIEWER, OWNER);

        verify(events).publishEvent((Object) new SignInEnded(2, 1));
    }

    @Test
    void aViewerSigningInOverTheOwnersSessionAnnouncesNothingOfTheOwners() throws Exception {
        signInOver(OWNER, VIEWER);

        verifyNoInteractions(events);
    }
}
