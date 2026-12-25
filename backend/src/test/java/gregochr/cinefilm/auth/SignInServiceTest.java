package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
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
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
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
import org.springframework.transaction.support.TransactionOperations;

/** Who a name and password sign in, that each refusal costs one hash check, and what the throttle is told. */
@ExtendWith(MockitoExtension.class)
class SignInServiceTest {

    private static final String HASH = "{bcrypt}stored";
    private static final Instant NOW = TestData.NOW;
    private static final String DUMMY = "{bcrypt}dummy";
    private static final String FROM = "203.0.113.9";
    private static final String AGENT = "A browser";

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

    @Mock
    private SignInLog log;

    // What is encoded at start-up is random, so it cannot be named here.
    private SignInService service() {
        when(encoder.encode(anyString())).thenReturn(DUMMY);
        return new SignInService(ownerPassword, users, encoder, throttle, TestData.CLOCK, log);
    }

    private void admits(boolean trusted, boolean hashes) {
        when(throttle.admit(FROM, trusted, hashes)).thenReturn(turn);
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
        admits(true, false);
        when(ownerPassword.matches("sesame")).thenReturn(true);

        assertThat(service.signIn(name, "sesame", true, FROM, AGENT)).isEqualTo(owner());

        verify(encoder, never()).matches(any(), any());
        verify(turn).succeeded();
        verify(turn).release();
        verifyNoInteractions(users, log);
    }

    @Test
    void theOwnersWrongPasswordIsRefusedAndStaysCounted() {
        SignInService service = service();
        admits(true, false);
        when(ownerPassword.matches("nope")).thenReturn(false);

        assertThat(service.signIn(null, "nope", true, FROM, AGENT)).isEqualTo(REFUSED);

        verify(turn, never()).succeeded();
        verify(turn).release();
        verify(log).record(SignInOutcome.REFUSED, null, FROM, AGENT);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = "Owner")
    void theOwnerOnAPublicRequestIsRefusedAfterOneDummyCheckLikeAnyName(String name) {
        SignInService service = service();
        admits(false, true);
        when(users.findByNameKey("owner")).thenReturn(Optional.of(new AppUser("Owner", Role.OWNER, HASH, null, false,
            NOW)));

        assertThat(service.signIn(name, "sesame", false, FROM, AGENT)).isEqualTo(REFUSED);

        verify(encoder).matches("sesame", DUMMY);
        verify(turn, never()).succeeded();
        verify(log).record(SignInOutcome.REFUSED, null, FROM, AGENT);
        verifyNoInteractions(ownerPassword);
    }

    @ParameterizedTest
    @CsvSource({"owner,true,false", "owner,false,true", "viewer one,true,true", "nobody,false,true"})
    void aTryThatMustWaitLooksNothingUpAndChecksNothing(String name, boolean trusted, boolean hashes) {
        SignInService service = service();
        when(throttle.admit(FROM, trusted, hashes)).thenReturn(turn);
        when(turn.retryAfter()).thenReturn(Optional.of(Duration.ofSeconds(4)));

        assertThat(service.signIn(name, "sesame", trusted, FROM, AGENT))
            .isEqualTo(new SignInResult.Delayed(Duration.ofSeconds(4)));

        verify(encoder).encode(argThat((String secret) -> secret.length() == 44));
        verifyNoMoreInteractions(encoder);
        verifyNoInteractions(ownerPassword, users, log);
        verify(turn).release();
    }

    @ParameterizedTest
    @CsvSource({"true", "false"})
    void theTurnIsGivenBackWhenTheLookUpOrTheCheckThrows(boolean lookUpThrows) {
        SignInService service = service();
        admits(false, true);
        var failure = new IllegalStateException("down");
        if (lookUpThrows) {
            when(users.findByNameKey("viewer one")).thenThrow(failure);
        } else {
            when(users.findByNameKey("viewer one")).thenReturn(Optional.empty());
            when(encoder.matches("secret", DUMMY)).thenThrow(failure);
        }

        assertThatThrownBy(() -> service.signIn("viewer one", "secret", false, FROM, AGENT)).isSameAs(failure);

        verify(turn).release();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {" ", "\t\n"})
    void aMissingOrBlankPasswordIsRefusedBeforeAnyCheckOrCount(String password) {
        SignInService service = service();

        assertThat(service.signIn(null, password, true, FROM, AGENT)).isEqualTo(REFUSED);
        assertThat(service.signIn("viewer one", password, true, FROM, AGENT)).isEqualTo(REFUSED);

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(ownerPassword, users, throttle);
    }

    @Test
    void anOverLongPasswordOrNameIsRefusedBeforeAnyCheckOrCount() {
        SignInService service = service();

        assertThat(service.signIn(null, "p".repeat(201), true, FROM, AGENT)).isEqualTo(REFUSED);
        assertThat(service.signIn("n".repeat(101), "secret", true, FROM, AGENT)).isEqualTo(REFUSED);

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(ownerPassword, users, throttle);
    }

    @ParameterizedTest
    @ValueSource(strings = {"a\u0000b", "\u0000"})
    void aNameHoldingAControlCharacterIsRefusedBeforeAnyCheck(String name) {
        SignInService service = service();

        assertThat(service.signIn(name, "secret", true, FROM, AGENT)).isEqualTo(REFUSED);

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(ownerPassword, users, throttle);
    }

    @Test
    void theLongestNameAndPasswordAreStillLookedAt() {
        String name = "n".repeat(100);
        String password = "p".repeat(200);
        SignInService service = service();
        when(users.findByNameKey(name)).thenReturn(Optional.empty());
        admits(false, true);

        assertThat(service.signIn(name, password, false, FROM, AGENT)).isEqualTo(REFUSED);

        verify(encoder).matches(password, DUMMY);
    }

    @ParameterizedTest
    @CsvSource({"true", "false"})
    void aViewerSignsInByNameWhateverTheCaseAndSpacesFromAnywhere(boolean trusted) {
        AppUser user = stored(null);
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));
        admits(trusted, true);
        when(encoder.matches("secret", HASH)).thenReturn(true);

        assertThat(service.signIn("  VIEWER One ", "secret", trusted, FROM, AGENT)).isEqualTo(new SignInResult.SignedIn(
            new SignedInUser(7, "Viewer One", Role.VIEWER, NOW), Duration.ofDays(7)));

        verify(turn).succeeded();
        verify(turn).release();
        verify(log).record(SignInOutcome.SIGNED_IN, 7L, FROM, AGENT);
        verifyNoInteractions(ownerPassword);
    }

    @ParameterizedTest
    @CsvSource({"PT0.001S,PT0.001S", "PT167H59M59.999S,PT167H59M59.999S", "PT168H,PT168H", "PT168H0.001S,PT168H",
        "PT240H,PT168H"})
    void theSessionLastsAsLongAsTheSoonerOfSevenDaysAndTheEndOfAccess(Duration left, Duration limit) {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(stored(NOW.plus(left))));
        admits(false, true);
        when(encoder.matches("secret", HASH)).thenReturn(true);

        assertThat(service.signIn("viewer one", "secret", false, FROM, AGENT))
            .isEqualTo(new SignInResult.SignedIn(new SignedInUser(7, "Viewer One", Role.VIEWER, NOW), limit));
    }

    @Test
    void aViewersWrongPasswordIsRefusedAndStaysCounted() {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(stored(null)));
        admits(false, true);
        when(encoder.matches("nope", HASH)).thenReturn(false);

        assertThat(service.signIn("Viewer One", "nope", false, FROM, AGENT)).isEqualTo(REFUSED);

        verify(turn, never()).succeeded();
        verify(turn).release();
        // The viewer it was aimed at, never what was typed.
        verify(log).record(SignInOutcome.REFUSED, 7L, FROM, AGENT);
    }

    @Test
    void anUnknownNameIsRefusedAfterOneDummyCheckEvenIfItMatched() {
        SignInService service = service();
        when(users.findByNameKey("nobody")).thenReturn(Optional.empty());
        admits(false, true);
        when(encoder.matches("secret", DUMMY)).thenReturn(true);

        assertThat(service.signIn("nobody", "secret", false, FROM, AGENT)).isEqualTo(REFUSED);

        verify(turn, never()).succeeded();
        verify(log).record(SignInOutcome.REFUSED, null, FROM, AGENT);
    }

    private void assertRefusedAfterOnlyTheDummyCheck(AppUser user) {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));
        admits(false, true);

        assertThat(service.signIn("viewer one", "secret", false, FROM, AGENT)).isEqualTo(REFUSED);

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
            TestData.CLOCK, mock(SignInLog.class));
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
     * A real name, a made-up one and the owner's, each guessed at from one public source through the real throttle: the
     * answers (and so the statuses and the {@code Retry-After}) are the same at every count.
     */
    @Test
    void realMadeUpAndOwnerNamesAreAnsweredAlikeFromOnePublicSourceAtEveryCount() {
        when(encoder.encode(anyString())).thenReturn(DUMMY);
        when(users.findByNameKey(anyString())).thenAnswer(call ->
            "viewer one".equals(call.getArgument(0)) ? Optional.of(stored(null)) : Optional.empty());

        List<SignInResult> real = guesses("viewer one");

        assertThat(real).contains(REFUSED, new SignInResult.Delayed(Duration.ofMinutes(1)));
        assertThat(guesses("made up")).isEqualTo(real);
        assertThat(guesses("owner")).isEqualTo(real);
    }

    private List<SignInResult> guesses(String name) {
        MovingClock clock = new MovingClock(NOW);
        SignInService service = new SignInService(ownerPassword, users, encoder, new LoginThrottle(clock), clock, log);
        List<SignInResult> answers = new ArrayList<>();
        for (int i = 0; i < 60; i++) {
            answers.add(service.signIn(name, "wrong", false, FROM, AGENT));
            clock.advance(Duration.ofSeconds(i % 2 == 0 ? 0 : i));
        }
        return answers;
    }

    /** Guessing at another name, with a sign-in of one's own now and then, is slowed all the same. */
    @ParameterizedTest
    @CsvSource({"true,owner", "false,made up"})
    void aViewersOwnSignInDoesNotStartTheCountForTheirAddressAgain(boolean trusted, String target) {
        when(encoder.encode(anyString())).thenReturn(DUMMY);
        when(users.findByNameKey(anyString())).thenAnswer(call ->
            "viewer one".equals(call.getArgument(0)) ? Optional.of(stored(null)) : Optional.empty());
        when(encoder.matches(anyString(), anyString())).thenAnswer(call -> "secret".equals(call.getArgument(0)));
        MovingClock clock = new MovingClock(NOW);
        SignInService service = new SignInService(ownerPassword, users, encoder, new LoginThrottle(clock), clock, log);
        for (int i = 0; i < 5; i++) {
            service.signIn(target, "wrong", trusted, FROM, AGENT);
        }

        clock.advance(Duration.ofSeconds(1));
        assertThat(service.signIn("viewer one", "secret", trusted, FROM, AGENT))
            .isInstanceOf(SignInResult.SignedIn.class);
        assertThat(service.signIn(target, "wrong", trusted, FROM, AGENT)).isEqualTo(REFUSED);

        assertThat(service.signIn(target, "wrong", trusted, FROM, AGENT))
            .isEqualTo(new SignInResult.Delayed(Duration.ofSeconds(2)));
    }

    @Test
    void aPasswordPastBcryptsLengthIsRefusedNotAnError() {
        SignInService service = withRealEncoder(users, PasswordEncoderFactories.createDelegatingPasswordEncoder());
        when(users.findByNameKey("nobody")).thenReturn(Optional.empty());

        assertThat(service.signIn("nobody", "é".repeat(200), false, FROM, AGENT)).isEqualTo(REFUSED);
    }

    @Test
    void aGeneratedPasswordTypedWithOtherCaseAndSpacesIsCheckedInItsStoredForm() {
        SignInService service = service();
        AppUser user = stored(null);
        user.replacePassword(HASH);
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));
        admits(false, true);
        when(encoder.matches("abcdefghijkmnpqr", HASH)).thenReturn(true);

        assertThat(service.signIn("viewer one", " ABCD efgh\u2013ijkm-NPQR ", false, FROM, AGENT))
            .isEqualTo(new SignInResult.SignedIn(new SignedInUser(7, "Viewer One", Role.VIEWER, NOW, 1),
                Duration.ofDays(7)));
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void onlyTheFirstTryOfALockoutIsLogged(boolean starts) {
        SignInService service = service();
        when(throttle.admit(FROM, false, true)).thenReturn(turn);
        when(turn.retryAfter()).thenReturn(Optional.of(Duration.ofSeconds(4)));
        when(turn.startsLockout()).thenReturn(starts);
        List<SignInOutcome> logged = new ArrayList<>();
        if (starts) {
            doAnswer(call -> logged.add(call.getArgument(0))).when(log)
                .record(SignInOutcome.LOCKED_OUT, null, FROM, AGENT);
        }

        service.signIn("viewer one", "secret", false, FROM, AGENT);

        if (starts) {
            assertThat(logged).containsExactly(SignInOutcome.LOCKED_OUT);
        } else {
            verifyNoInteractions(log);
        }
    }

    @Test
    void theLogIsWrittenOnlyAfterTheTurnIsGivenBackSoThatNoCheckWaitsOnIt() {
        SignInService service = service();
        admits(true, false);
        when(ownerPassword.matches("nope")).thenReturn(false);
        AtomicBoolean released = new AtomicBoolean();
        List<Boolean> loggedAfterRelease = new ArrayList<>();
        doAnswer(call -> {
            released.set(true);
            return null;
        }).when(turn).release();
        doAnswer(call -> loggedAfterRelease.add(released.get())).when(log)
            .record(SignInOutcome.REFUSED, null, FROM, AGENT);

        service.signIn(null, "nope", true, FROM, AGENT);

        assertThat(loggedAfterRelease).containsExactly(true);
    }

    @Test
    void aDisabledViewersRefusedTryIsLoggedAsTheirs() {
        SignInService service = service();
        AppUser user = viewer(null, true);
        ReflectionTestUtils.setField(user, "id", 7L);
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));
        admits(false, true);

        service.signIn("viewer one", "secret", false, FROM, AGENT);

        verify(log).record(SignInOutcome.REFUSED, 7L, FROM, AGENT);
    }

    @Test
    void theAnswerDoesNotWaitForTheLogToBeWritten() {
        SignInEventRepository events = mock(SignInEventRepository.class);
        CountDownLatch open = new CountDownLatch(1);
        doAnswer(call -> {
            open.await(20, TimeUnit.SECONDS);
            return null;
        }).when(events).countByUserIdIsNull();
        SignInLog stuck = new SignInLog(events, TransactionOperations.withoutTransaction(), TestData.CLOCK);
        SignInService service = new SignInService(ownerPassword, users, encoder, throttle, TestData.CLOCK, stuck);
        admits(true, false);
        when(ownerPassword.matches("nope")).thenReturn(false);
        try {
            assertTimeoutPreemptively(Duration.ofSeconds(5), () -> assertThat(
                service.signIn(null, "nope", true, FROM, AGENT)).isEqualTo(REFUSED));
        } finally {
            open.countDown();
            stuck.close();
        }
    }
}
