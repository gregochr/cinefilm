package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.crypto.factory.PasswordEncoderFactories;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;

/** Who a name and password sign in, that each refusal costs one hash check, and what the throttle is told. */
@ExtendWith(MockitoExtension.class)
class SignInServiceTest {

    private static final String HASH = "{bcrypt}stored";
    private static final Instant NOW = TestData.NOW;
    private static final String DUMMY = "{bcrypt}dummy";
    private static final String FROM = "203.0.113.9";

    @Mock
    private PasswordChecker ownerPassword;

    @Mock
    private AppUserRepository users;

    @Mock
    private PasswordEncoder encoder;

    @Mock
    private LoginThrottle throttle;

    @Mock
    private LoginThrottle.Turn turn;

    // What is encoded at start-up is random, so it cannot be named here.
    private SignInService service() {
        when(encoder.encode(anyString())).thenReturn(DUMMY);
        return new SignInService(ownerPassword, users, encoder, throttle, TestData.CLOCK);
    }

    private void admits(String name, boolean trusted, boolean hashes) {
        when(throttle.admit(new LoginThrottle.Attempt(name, FROM, trusted, hashes))).thenReturn(turn);
        when(turn.retryAfter()).thenReturn(Optional.empty());
    }

    private static SignInResult.SignedIn owner() {
        return new SignInResult.SignedIn(new SignedInUser(1, "owner", Role.OWNER, NOW), null);
    }

    private static final SignInResult REFUSED = new SignInResult.Refused();

    /** A viewer as the database hands it back, with an id. */
    private static AppUser stored(Instant accessUntil) {
        AppUser user = viewer(accessUntil, false);
        ReflectionTestUtils.setField(user, "id", 7L);
        return user;
    }

    private static AppUser viewer(Instant accessUntil, boolean disabled) {
        return new AppUser("Viewer One", Role.VIEWER, HASH, accessUntil, disabled, NOW);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"  ", "owner", "OWNER", " Owner "})
    void aMissingNameOrTheOwnersNameIsTheOwnerOnATrustedRequest(String name) {
        SignInService service = service();
        admits("owner", true, false);
        when(ownerPassword.matches("sesame")).thenReturn(true);

        assertThat(service.signIn(name, "sesame", true, FROM)).isEqualTo(owner());

        verify(encoder, never()).matches(any(), any());
        verify(turn).succeeded();
        verify(turn).release();
        verifyNoInteractions(users);
    }

    @Test
    void theOwnersWrongPasswordIsRefusedAndStaysCounted() {
        SignInService service = service();
        admits("owner", true, false);
        when(ownerPassword.matches("nope")).thenReturn(false);

        assertThat(service.signIn(null, "nope", true, FROM)).isEqualTo(REFUSED);

        verify(turn, never()).succeeded();
        verify(turn).release();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = "Owner")
    void theOwnerOnAPublicRequestIsRefusedAfterOneDummyCheckAndThePasswordIsNeverCompared(String name) {
        SignInService service = service();
        admits("owner", false, true);

        assertThat(service.signIn(name, "sesame", false, FROM)).isEqualTo(REFUSED);

        verify(encoder).matches("sesame", DUMMY);
        verify(turn, never()).succeeded();
        verifyNoInteractions(ownerPassword, users);
    }

    @ParameterizedTest
    @CsvSource({"true,false", "false,true"})
    void anOwnerTryThatMustWaitChecksNothing(boolean trusted, boolean hashes) {
        SignInService service = service();
        when(throttle.admit(new LoginThrottle.Attempt("owner", FROM, trusted, hashes))).thenReturn(turn);
        when(turn.retryAfter()).thenReturn(Optional.of(Duration.ofSeconds(4)));

        assertThat(service.signIn(null, "sesame", trusted, FROM))
            .isEqualTo(new SignInResult.Delayed(Duration.ofSeconds(4)));

        verify(encoder).encode(argThat((String secret) -> secret.length() == 44));
        verifyNoMoreInteractions(encoder);
        verifyNoInteractions(ownerPassword);
    }

    @Test
    void aViewerTryThatMustWaitChecksNoPassword() {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(viewer(null, false)));
        when(throttle.admit(new LoginThrottle.Attempt("viewer one", FROM, false, true))).thenReturn(turn);
        when(turn.retryAfter()).thenReturn(Optional.of(Duration.ofSeconds(2)));

        assertThat(service.signIn("viewer one", "secret", false, FROM))
            .isEqualTo(new SignInResult.Delayed(Duration.ofSeconds(2)));

        verify(encoder).encode(argThat((String secret) -> secret.length() == 44));
        verifyNoMoreInteractions(encoder);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {" ", "\t\n"})
    void aMissingOrBlankPasswordIsRefusedBeforeAnyCheckOrCount(String password) {
        SignInService service = service();

        assertThat(service.signIn(null, password, true, FROM)).isEqualTo(REFUSED);
        assertThat(service.signIn("viewer one", password, true, FROM)).isEqualTo(REFUSED);

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(ownerPassword, users, throttle);
    }

    @Test
    void anOverLongPasswordOrNameIsRefusedBeforeAnyCheckOrCount() {
        SignInService service = service();

        assertThat(service.signIn(null, "p".repeat(201), true, FROM)).isEqualTo(REFUSED);
        assertThat(service.signIn("n".repeat(101), "secret", true, FROM)).isEqualTo(REFUSED);

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(ownerPassword, users, throttle);
    }

    @ParameterizedTest
    @ValueSource(strings = {"a\u0000b", "\u0000"})
    void aNameHoldingAControlCharacterIsRefusedBeforeAnyCheck(String name) {
        SignInService service = service();

        assertThat(service.signIn(name, "secret", true, FROM)).isEqualTo(REFUSED);

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(ownerPassword, users, throttle);
    }

    @Test
    void theLongestNameAndPasswordAreStillLookedAt() {
        String name = "n".repeat(100);
        String password = "p".repeat(200);
        SignInService service = service();
        when(users.findByNameKey(name)).thenReturn(Optional.empty());
        admits(name, false, true);

        assertThat(service.signIn(name, password, false, FROM)).isEqualTo(REFUSED);

        verify(encoder).matches(password, DUMMY);
    }

    @ParameterizedTest
    @CsvSource({"true", "false"})
    void aViewerSignsInByNameWhateverTheCaseAndSpacesFromAnywhere(boolean trusted) {
        AppUser user = stored(null);
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));
        admits("viewer one", trusted, true);
        when(encoder.matches("secret", HASH)).thenReturn(true);

        assertThat(service.signIn("  VIEWER One ", "secret", trusted, FROM)).isEqualTo(new SignInResult.SignedIn(
            new SignedInUser(7, "Viewer One", Role.VIEWER, NOW), Duration.ofDays(7)));

        verify(turn).succeeded();
        verify(turn).release();
        verifyNoInteractions(ownerPassword);
    }

    @ParameterizedTest
    @CsvSource({"PT0.001S,PT0.001S", "PT167H59M59.999S,PT167H59M59.999S", "PT168H,PT168H", "PT168H0.001S,PT168H",
        "PT240H,PT168H"})
    void theSessionLastsAsLongAsTheSoonerOfSevenDaysAndTheEndOfAccess(Duration left, Duration limit) {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(stored(NOW.plus(left))));
        admits("viewer one", false, true);
        when(encoder.matches("secret", HASH)).thenReturn(true);

        assertThat(service.signIn("viewer one", "secret", false, FROM))
            .isEqualTo(new SignInResult.SignedIn(new SignedInUser(7, "Viewer One", Role.VIEWER, NOW), limit));
    }

    @Test
    void aViewersWrongPasswordIsRefusedAndStaysCounted() {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(viewer(null, false)));
        admits("viewer one", false, true);
        when(encoder.matches("nope", HASH)).thenReturn(false);

        assertThat(service.signIn("Viewer One", "nope", false, FROM)).isEqualTo(REFUSED);

        verify(turn, never()).succeeded();
        verify(turn).release();
    }

    @Test
    void anUnknownNameIsRefusedAfterOneDummyCheckEvenIfItMatched() {
        SignInService service = service();
        when(users.findByNameKey("nobody")).thenReturn(Optional.empty());
        admits("nobody", false, true);
        when(encoder.matches("secret", DUMMY)).thenReturn(true);

        assertThat(service.signIn("nobody", "secret", false, FROM)).isEqualTo(REFUSED);

        verify(turn, never()).succeeded();
    }

    private void assertRefusedAfterOnlyTheDummyCheck(AppUser user) {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));
        admits("viewer one", false, true);

        assertThat(service.signIn("viewer one", "secret", false, FROM)).isEqualTo(REFUSED);

        verify(encoder).encode(argThat((String secret) -> secret.length() == 44));
        verify(encoder).matches("secret", DUMMY);
        verifyNoMoreInteractions(encoder);
    }

    @Test
    void aDisabledViewerIsRefusedAfterOneDummyCheck() {
        assertRefusedAfterOnlyTheDummyCheck(viewer(null, true));
    }

    @Test
    void aViewerAtTheEndOfTheirAccessIsRefused() {
        assertRefusedAfterOnlyTheDummyCheck(viewer(NOW, false));
    }

    @Test
    void aViewerOneMillisecondPastTheEndOfTheirAccessIsRefused() {
        assertRefusedAfterOnlyTheDummyCheck(viewer(NOW.minusMillis(1), false));
    }

    @Test
    void aUserWithNoHashIsRefusedAfterOneDummyCheck() {
        assertRefusedAfterOnlyTheDummyCheck(new AppUser("Viewer One", Role.VIEWER, null, null, false, NOW));
    }

    @Test
    void aStoredHashNeverSignsAnOwnerIn() {
        assertRefusedAfterOnlyTheDummyCheck(new AppUser("Viewer One", Role.OWNER, HASH, null, false, NOW));
    }

    private static SignInService withRealEncoder(AppUserRepository users, PasswordEncoder encoder) {
        return new SignInService(new PasswordChecker("sesame"), users, encoder, new LoginThrottle(TestData.CLOCK),
            TestData.CLOCK);
    }

    @Test
    void theDummyHashIsABcryptHashOfSomethingNewEachStartAtTheEncodersOwnCost() {
        PasswordEncoder real = spy(PasswordEncoderFactories.createDelegatingPasswordEncoder());

        withRealEncoder(users, real);
        withRealEncoder(users, real);

        ArgumentCaptor<String> encoded = ArgumentCaptor.forClass(String.class);
        verify(real, times(2)).encode(encoded.capture());
        assertThat(encoded.getAllValues().get(0)).hasSize(44).isNotEqualTo(encoded.getAllValues().get(1));
    }

    /**
     * A real name and a made-up one, tried in step against the real throttle: the answer (and so the status and the
     * {@code Retry-After}) is the same every time, while the map is filled by other names and after.
     */
    @Test
    void aRealNameAndAMadeUpOneAreAnsweredAlikeBeforeDuringAndAfterAFloodThatFillsTheMap() {
        MovingClock clock = new MovingClock(NOW);
        when(encoder.encode(anyString())).thenReturn(DUMMY);
        when(users.findByNameKey(anyString())).thenAnswer(call ->
            "viewer one".equals(call.getArgument(0)) ? Optional.of(stored(null)) : Optional.empty());
        LoginThrottle throttle = new LoginThrottle(clock);
        SignInService service = new SignInService(ownerPassword, users, encoder, throttle, clock);
        List<SignInResult> real = new ArrayList<>();
        List<SignInResult> madeUp = new ArrayList<>();
        int flooded = 0;

        for (int round = 0; round < 120; round++) {
            String address = "192.0.2." + round / 9;
            real.add(service.signIn("viewer one", "wrong", false, address));
            madeUp.add(service.signIn("made up one", "wrong", false, address));
            if (round >= 40 && round < 80) {
                // Others with one failure each, and in two rounds enough failures each to push both names out.
                int names = round == 60 || round == 70 ? 500 : 20;
                int each = names == 500 ? 26 : 1;
                for (int i = 0; i < names; i++) {
                    String junk = "junk-" + flooded++;
                    for (int j = 0; j < each; j++) {
                        service.signIn(junk, "wrong", false, FROM);
                        clock.advance(Duration.ofMillis(1));
                    }
                }
                assertThat(throttle.counted()).isLessThanOrEqualTo(1000);
            }
            clock.advance(Duration.ofSeconds(round % 7));
        }

        assertThat(throttle.counted()).isEqualTo(1000);
        assertThat(madeUp).isEqualTo(real).contains(REFUSED).hasAtLeastOneElementOfType(SignInResult.Delayed.class);
    }

    @Test
    void aPasswordPastBcryptsLengthIsRefusedNotAnError() {
        SignInService service = withRealEncoder(users, PasswordEncoderFactories.createDelegatingPasswordEncoder());
        when(users.findByNameKey("nobody")).thenReturn(Optional.empty());

        assertThat(service.signIn("nobody", "é".repeat(200), false, FROM)).isEqualTo(REFUSED);
    }
}
