package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.TestData;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataAccessResourceFailureException;

/** When a viewer's session stops counting, to the millisecond. */
@ExtendWith(MockitoExtension.class)
class ViewerCheckTest {

    private static final Instant NOW = TestData.NOW;

    @Mock
    private AppUserRepository users;

    @Spy
    private java.time.Clock clock = TestData.CLOCK;

    @InjectMocks
    private ViewerCheck check;

    private static SignedInUser viewer(Instant signedInAt) {
        return new SignedInUser(7, "viewer", Role.VIEWER, signedInAt);
    }

    private void row(Role role, boolean disabled, Instant accessUntil) {
        when(users.findById(7L))
            .thenReturn(Optional.of(new AppUser("viewer", role, "{bcrypt}x", accessUntil, disabled, NOW)));
    }

    @Test
    void theOwnersSignInStandsHoweverOldWithoutReadingAnything() {
        assertThat(check.stillStands(new SignedInUser(1, "owner", Role.OWNER, NOW.minus(Duration.ofDays(400)))))
            .isTrue();

        verifyNoInteractions(users);
    }

    @Test
    void aViewersSignInStandsOneMillisecondBeforeSevenDays() {
        row(Role.VIEWER, false, null);

        assertThat(check.stillStands(viewer(NOW.minus(Duration.ofDays(7)).plusMillis(1)))).isTrue();
    }

    @Test
    void aViewersSignInEndsAtSevenDaysExactly() {
        assertThat(check.stillStands(viewer(NOW.minus(Duration.ofDays(7))))).isFalse();

        verifyNoInteractions(users);
    }

    @Test
    void aViewerWhoIsGoneIsRefused() {
        when(users.findById(7L)).thenReturn(Optional.empty());

        assertThat(check.stillStands(viewer(NOW))).isFalse();
    }

    @Test
    void aDisabledViewerIsRefused() {
        row(Role.VIEWER, true, null);

        assertThat(check.stillStands(viewer(NOW))).isFalse();
    }

    @Test
    void accessEndsAtAccessUntilExactly() {
        row(Role.VIEWER, false, NOW);

        assertThat(check.stillStands(viewer(NOW))).isFalse();
    }

    @Test
    void accessStandsOneMillisecondBeforeAccessUntil() {
        row(Role.VIEWER, false, NOW.plusMillis(1));

        assertThat(check.stillStands(viewer(NOW))).isTrue();
    }

    @Test
    void aUserWhoseRoleIsNoLongerTheSessionsIsRefused() {
        row(Role.OWNER, false, null);

        assertThat(check.stillStands(viewer(NOW))).isFalse();
    }

    @Test
    void aDatabaseFailureIsThrownNotSwallowed() {
        when(users.findById(7L)).thenThrow(new DataAccessResourceFailureException("away"));

        assertThatThrownBy(() -> check.stillStands(viewer(NOW)))
            .isInstanceOf(DataAccessResourceFailureException.class);
    }

    @Test
    void aSignInFromBeforeTheAccountsSignInsWereEndedIsRefused() {
        AppUser user = new AppUser("viewer", Role.VIEWER, "{bcrypt}x", null, false, NOW);
        user.replacePassword("{bcrypt}y");
        when(users.findById(7L)).thenReturn(Optional.of(user));

        assertThat(check.stillStands(viewer(NOW))).isFalse();
        assertThat(check.stillStands(new SignedInUser(7, "viewer", Role.VIEWER, NOW, 1))).isTrue();
    }
}
