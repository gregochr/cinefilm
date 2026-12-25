package gregochr.cinefilm.auth;

import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

/** Which changes of an account end the sign-ins made before them, and how names are compared. */
class AppUserTest {

    private static AppUser viewer(Instant accessUntil) {
        return new AppUser("A viewer", Role.VIEWER, "{bcrypt}a", accessUntil, false, NOW);
    }

    @Test
    void aNewPasswordEndsTheSignInsMadeBefore() {
        AppUser user = viewer(null);

        user.replacePassword("{bcrypt}b");

        assertThat(user.getPasswordHash()).isEqualTo("{bcrypt}b");
        assertThat(user.getSignInVersion()).isEqualTo(1);
    }

    @Test
    void disablingEndsThemAndEnablingDoesNotBringThemBack() {
        AppUser user = viewer(null);

        user.disable();
        assertThat(user.isDisabled()).isTrue();
        user.enable();

        assertThat(user.isDisabled()).isFalse();
        assertThat(user.getSignInVersion()).isEqualTo(1);
    }

    @Test
    void movingAnEndStillToComeEndsNothing() {
        AppUser user = viewer(NOW.plusMillis(1));

        assertThat(user.changeAccessUntil(null, NOW)).isFalse();

        assertThat(user.getAccessUntil()).isNull();
        assertThat(user.getSignInVersion()).isZero();
        assertThat(user.changeAccessUntil(NOW.plus(Duration.ofDays(1)), NOW)).isFalse();
        assertThat(user.getAccessUntil()).isEqualTo(NOW.plus(Duration.ofDays(1)));
    }

    @Test
    void reopeningAccessThatHadEndedKeepsTheOldSignInsEnded() {
        AppUser user = viewer(NOW);

        assertThat(user.changeAccessUntil(null, NOW)).isTrue();

        assertThat(user.getSignInVersion()).isEqualTo(1);
    }

    @Test
    void namesAreComparedComposedTrimmedWithAPlainApostropheAndInLowerCase() {
        assertThat(AppUser.keyOf("  Re\u0301ne\u0301 O\u2019Viewer ")).isEqualTo("r\u00e9n\u00e9 o'viewer");
    }
}
