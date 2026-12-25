package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import java.time.Instant;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.crypto.factory.PasswordEncoderFactories;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;

/** Who a name and password sign in, and that each refusal costs the same one hash check. */
@ExtendWith(MockitoExtension.class)
class SignInServiceTest {

    private static final String HASH = "{bcrypt}stored";
    private static final Instant NOW = TestData.NOW;

    @Mock
    private PasswordChecker ownerPassword;

    @Mock
    private AppUserRepository users;

    @Mock
    private PasswordEncoder encoder;

    private SignInService service() {
        return new SignInService(ownerPassword, users, encoder, TestData.CLOCK);
    }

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
        when(ownerPassword.matches("sesame")).thenReturn(true);

        assertThat(service().signIn(name, "sesame", true))
            .contains(new SignedInUser(1, "owner", Role.OWNER, NOW));

        verifyNoInteractions(users, encoder);
    }

    @Test
    void theOwnersWrongPasswordIsRefused() {
        when(ownerPassword.matches("nope")).thenReturn(false);

        assertThat(service().signIn(null, "nope", true)).isEmpty();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = "Owner")
    void theOwnerOnAPublicRequestIsRefusedAfterOneDummyCheckAndThePasswordIsNeverCompared(String name) {
        assertThat(service().signIn(name, "sesame", false)).isEmpty();

        verify(encoder).matches("sesame", SignInService.DUMMY_HASH);
        verifyNoInteractions(ownerPassword, users);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {" ", "\t\n"})
    void aMissingOrBlankPasswordIsRefusedBeforeAnyCheck(String password) {
        assertThat(service().signIn(null, password, true)).isEmpty();
        assertThat(service().signIn("viewer one", password, true)).isEmpty();

        verifyNoInteractions(ownerPassword, users, encoder);
    }

    @Test
    void anOverLongPasswordOrNameIsRefusedBeforeAnyCheck() {
        assertThat(service().signIn(null, "p".repeat(201), true)).isEmpty();
        assertThat(service().signIn("n".repeat(101), "secret", true)).isEmpty();

        verifyNoInteractions(ownerPassword, users, encoder);
    }

    @ParameterizedTest
    @ValueSource(strings = {"a\u0000b", "\u0000"})
    void aNameHoldingAControlCharacterIsRefusedBeforeAnyCheck(String name) {
        assertThat(service().signIn(name, "secret", true)).isEmpty();

        verifyNoInteractions(ownerPassword, users, encoder);
    }

    @Test
    void theLongestNameAndPasswordAreStillLookedAt() {
        String name = "n".repeat(100);
        String password = "p".repeat(200);
        when(users.findByNameKey(name)).thenReturn(Optional.empty());

        assertThat(service().signIn(name, password, true)).isEmpty();

        verify(encoder).matches(password, SignInService.DUMMY_HASH);
    }

    @ParameterizedTest
    @CsvSource({"true", "false"})
    void aViewerSignsInByNameWhateverTheCaseAndSpacesFromAnywhere(boolean trusted) {
        AppUser user = stored(null);
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));
        when(encoder.matches("secret", HASH)).thenReturn(true);

        assertThat(service().signIn("  VIEWER One ", "secret", trusted))
            .contains(new SignedInUser(7, "Viewer One", Role.VIEWER, NOW));

        verifyNoInteractions(ownerPassword);
    }

    @Test
    void aViewersWrongPasswordIsRefused() {
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(viewer(null, false)));
        when(encoder.matches("nope", HASH)).thenReturn(false);

        assertThat(service().signIn("Viewer One", "nope", false)).isEmpty();
    }

    @Test
    void anUnknownNameIsRefusedAfterOneDummyCheck() {
        when(users.findByNameKey("nobody")).thenReturn(Optional.empty());
        when(encoder.matches("secret", SignInService.DUMMY_HASH)).thenReturn(true);

        assertThat(service().signIn("nobody", "secret", false)).isEmpty();
    }

    private void assertRefusedAfterOnlyTheDummyCheck(AppUser user) {
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));

        assertThat(service().signIn("viewer one", "secret", false)).isEmpty();

        verify(encoder).matches("secret", SignInService.DUMMY_HASH);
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
    void aViewerOneMillisecondBeforeTheEndOfTheirAccessSignsIn() {
        AppUser user = stored(NOW.plusMillis(1));
        when(users.findByNameKey("viewer one")).thenReturn(Optional.of(user));
        when(encoder.matches("secret", HASH)).thenReturn(true);

        assertThat(service().signIn("viewer one", "secret", false)).isPresent();
    }

    @Test
    void aUserWithNoHashIsRefusedAfterOneDummyCheck() {
        assertRefusedAfterOnlyTheDummyCheck(new AppUser("Viewer One", Role.VIEWER, null, null, false, NOW));
    }

    @Test
    void aStoredHashNeverSignsAnOwnerIn() {
        assertRefusedAfterOnlyTheDummyCheck(new AppUser("Viewer One", Role.OWNER, HASH, null, false, NOW));
    }

    @Test
    void theDummyHashIsARealBcryptHashAtTheEncodersOwnCostSoCheckingItTakesAsLong() {
        PasswordEncoder real = PasswordEncoderFactories.createDelegatingPasswordEncoder();

        assertThat(real.matches("no-account-has-this-password", SignInService.DUMMY_HASH)).isTrue();
        assertThat(SignInService.DUMMY_HASH.substring(0, 15)).isEqualTo(real.encode("x").substring(0, 15));
    }

    @Test
    void aPasswordPastBcryptsLengthIsRefusedNotAnError() {
        PasswordEncoder real = PasswordEncoderFactories.createDelegatingPasswordEncoder();
        SignInService withRealEncoder = new SignInService(ownerPassword, users, real, TestData.CLOCK);
        when(users.findByNameKey("nobody")).thenReturn(Optional.empty());

        assertThat(withRealEncoder.signIn("nobody", "é".repeat(200), false)).isEmpty();
    }
}
