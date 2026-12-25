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

/** Who a name and password sign in, and that each refusal costs one hash check. */
@ExtendWith(MockitoExtension.class)
class SignInServiceTest {

    private static final String HASH = "{bcrypt}stored";
    private static final Instant NOW = TestData.NOW;
    private static final String DUMMY = "{bcrypt}dummy";

    @Mock
    private PasswordChecker ownerPassword;

    @Mock
    private AppUserRepository users;

    @Mock
    private PasswordEncoder encoder;

    // What is encoded at start-up is random, so it cannot be named here.
    private SignInService service() {
        when(encoder.encode(anyString())).thenReturn(DUMMY);
        return new SignInService(ownerPassword, users, encoder, TestData.CLOCK);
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
        when(ownerPassword.matches("sesame")).thenReturn(true);

        assertThat(service.signIn(name, "sesame", true)).isEqualTo(owner());

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(users);
    }

    @Test
    void theOwnersWrongPasswordIsRefused() {
        SignInService service = service();
        when(ownerPassword.matches("nope")).thenReturn(false);

        assertThat(service.signIn(null, "nope", true)).isEqualTo(REFUSED);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = "Owner")
    void theOwnerOnAPublicRequestIsRefusedAfterOneDummyCheckAndThePasswordIsNeverCompared(String name) {
        SignInService service = service();

        assertThat(service.signIn(name, "sesame", false)).isEqualTo(REFUSED);

        verify(encoder).matches("sesame", DUMMY);
        verifyNoInteractions(ownerPassword, users);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {" ", "\t\n"})
    void aMissingOrBlankPasswordIsRefusedBeforeAnyCheck(String password) {
        SignInService service = service();

        assertThat(service.signIn(null, password, true)).isEqualTo(REFUSED);
        assertThat(service.signIn("viewer one", password, true)).isEqualTo(REFUSED);

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(ownerPassword, users);
    }

    @Test
    void anOverLongPasswordOrNameIsRefusedBeforeAnyCheck() {
        SignInService service = service();

        assertThat(service.signIn(null, "p".repeat(201), true)).isEqualTo(REFUSED);
        assertThat(service.signIn("n".repeat(101), "secret", true)).isEqualTo(REFUSED);

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(ownerPassword, users);
    }

    @ParameterizedTest
    @ValueSource(strings = {"a\u0000b", "\u0000"})
    void aNameHoldingAControlCharacterIsRefusedBeforeAnyCheck(String name) {
        SignInService service = service();

        assertThat(service.signIn(name, "secret", true)).isEqualTo(REFUSED);

        verify(encoder, never()).matches(any(), any());
        verifyNoInteractions(ownerPassword, users);
    }

    @Test
    void theLongestNameAndPasswordAreStillLookedAt() {
        String name = "n".repeat(100);
        String password = "p".repeat(200);
        SignInService service = service();
        when(users.findByNameKey(name)).thenReturn(Optional.empty());

        assertThat(service.signIn(name, password, false)).isEqualTo(REFUSED);

        verify(encoder).matches(password, DUMMY);
    }

    @ParameterizedTest
    @CsvSource({"true", "false"})
    void aViewerSignsInByNameWhateverTheCaseAndSpacesFromAnywhere(boolean trusted) {
        AppUser user = stored(null);
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));
        when(encoder.matches("secret", HASH)).thenReturn(true);

        assertThat(service.signIn("  VIEWER One ", "secret", trusted)).isEqualTo(new SignInResult.SignedIn(
            new SignedInUser(7, "Viewer One", Role.VIEWER, NOW), Duration.ofDays(7)));

        verifyNoInteractions(ownerPassword);
    }

    @ParameterizedTest
    @CsvSource({"PT0.001S,PT0.001S", "PT167H59M59.999S,PT167H59M59.999S", "PT168H,PT168H", "PT168H0.001S,PT168H",
        "PT240H,PT168H"})
    void theSessionLastsAsLongAsTheSoonerOfSevenDaysAndTheEndOfAccess(Duration left, Duration limit) {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(stored(NOW.plus(left))));
        when(encoder.matches("secret", HASH)).thenReturn(true);

        assertThat(service.signIn("viewer one", "secret", false))
            .isEqualTo(new SignInResult.SignedIn(new SignedInUser(7, "Viewer One", Role.VIEWER, NOW), limit));
    }

    @Test
    void aViewersWrongPasswordIsRefused() {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(viewer(null, false)));
        when(encoder.matches("nope", HASH)).thenReturn(false);

        assertThat(service.signIn("Viewer One", "nope", false)).isEqualTo(REFUSED);
    }

    @Test
    void anUnknownNameIsRefusedAfterOneDummyCheckEvenIfItMatched() {
        SignInService service = service();
        when(users.findByNameKey("nobody")).thenReturn(Optional.empty());
        when(encoder.matches("secret", DUMMY)).thenReturn(true);

        assertThat(service.signIn("nobody", "secret", false)).isEqualTo(REFUSED);
    }

    private void assertRefusedAfterOnlyTheDummyCheck(AppUser user) {
        SignInService service = service();
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));

        assertThat(service.signIn("viewer one", "secret", false)).isEqualTo(REFUSED);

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
        return new SignInService(new PasswordChecker("sesame"), users, encoder, TestData.CLOCK);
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

    @Test
    void aPasswordPastBcryptsLengthIsRefusedNotAnError() {
        SignInService service = withRealEncoder(users, PasswordEncoderFactories.createDelegatingPasswordEncoder());
        when(users.findByNameKey("nobody")).thenReturn(Optional.empty());

        assertThat(service.signIn("nobody", "é".repeat(200), false)).isEqualTo(REFUSED);
    }
}
