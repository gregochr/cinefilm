package gregochr.cinefilm.people;

import static gregochr.cinefilm.TestData.NOW;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.auth.SignInEvent;
import gregochr.cinefilm.auth.SignInLog;
import gregochr.cinefilm.auth.SignInOutcome;
import gregochr.cinefilm.auth.SignInRegistry;
import gregochr.cinefilm.auth.ViewerPasswords;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.health.PlaybackHealthRepository;
import gregochr.cinefilm.people.PeopleDtos.NewPassword;
import gregochr.cinefilm.people.PeopleDtos.Person;
import gregochr.cinefilm.people.PeopleDtos.SignIn;
import gregochr.cinefilm.people.PeopleDtos.SignIns;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import gregochr.cinefilm.transcode.SessionManager;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.function.BiConsumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.Mockito;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionOperations;

/** Making, changing and removing viewers, over mocked accounts, sign-ins and sessions. */
@ExtendWith(MockitoExtension.class)
class PeopleServiceTest {

    @Mock
    private AppUserRepository users;

    @Mock
    private PasswordEncoder encoder;

    @Mock
    private SignInRegistry signIns;

    @Mock
    private SessionManager sessions;

    @Mock
    private PlaybackStateRepository states;

    @Mock
    private UserFilmChoiceRepository choices;

    @Mock
    private PlaybackHealthRepository records;

    @Mock
    private SignInLog log;

    private final Commits transactions = new Commits();

    // Moved on by a test that makes a change wait for the account's lock.
    private Instant now = NOW;

    private PeopleService people;

    @BeforeEach
    void create() {
        people = new PeopleService(users, encoder, signIns, sessions, states, choices, records,
            transactions, new TestClock(), log);
    }

    private final class TestClock extends Clock {

        @Override
        public Instant instant() {
            return now;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }
    }

    // The account's lock is had only after this much later.
    private AppUser foundAfterWaiting(Duration wait, Instant accessUntil) {
        AppUser user = viewer(accessUntil, false);
        when(users.findForUpdate(7)).thenAnswer(call -> {
            now = now.plus(wait);
            return Optional.of(user);
        });
        return user;
    }

    @Test
    void anEndThatPassesWhileWaitingForTheAccountCountsAsPassedSoNothingOldComesBack() {
        AppUser user = foundAfterWaiting(Duration.ofSeconds(2), NOW.plusSeconds(1));
        when(users.save(user)).thenReturn(user);

        people.setAccessUntil(7, NOW.plus(Duration.ofDays(1)));

        assertThat(user.getSignInVersion()).isEqualTo(1);
        verify(signIns).endOlder(7, 1);
        verify(sessions).endUser(7, 1);
    }

    @Test
    void anAskedForEndThatPassesWhileWaitingForTheAccountIsRefusedAndNothingChanges() {
        AppUser user = foundAfterWaiting(Duration.ofSeconds(2), null);

        assertThatThrownBy(() -> people.setAccessUntil(7, NOW.plusSeconds(1))).isInstanceOf(BadRequestException.class)
            .hasMessage("accessUntil must be in the future");

        assertThat(user.getAccessUntil()).isNull();
        assertThat(transactions.committed).isZero();
    }

    private static AppUser viewer(Instant accessUntil, boolean disabled) {
        AppUser user = new AppUser("A viewer", Role.VIEWER, "{bcrypt}old", accessUntil, disabled, NOW);
        ReflectionTestUtils.setField(user, "id", 7L);
        return user;
    }

    private AppUser found(Instant accessUntil, boolean disabled) {
        AppUser user = viewer(accessUntil, disabled);
        when(users.findForUpdate(7)).thenReturn(Optional.of(user));
        return user;
    }

    private AppUser saved(Instant accessUntil, boolean disabled) {
        AppUser user = found(accessUntil, disabled);
        when(users.save(user)).thenReturn(user);
        return user;
    }

    @Test
    void theListIsEveryViewerByNameWithWhetherTheyAreSignedIn() {
        AppUser user = viewer(NOW.plusSeconds(60), false);
        when(users.findByRoleOrderByNameKey(Role.VIEWER)).thenReturn(List.of(user));
        when(signIns.isSignedIn(user, NOW)).thenReturn(true);

        assertThat(people.list().people())
            .containsExactly(new Person(7, "A viewer", NOW, false, NOW.plusSeconds(60), true));
    }

    @Test
    void aNewViewerIsStoredWithOnlyTheHashOfTheGeneratedPassword() {
        ArgumentCaptor<String> hashed = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<AppUser> stored = ArgumentCaptor.forClass(AppUser.class);
        when(users.findByNameKey("a viewer")).thenReturn(Optional.empty());
        when(encoder.encode(hashed.capture())).thenReturn("{bcrypt}new");
        when(users.saveAndFlush(stored.capture())).thenAnswer(call -> {
            ReflectionTestUtils.setField(stored.getValue(), "id", 7L);
            return stored.getValue();
        });

        NewPassword made = people.create("  A viewer ", NOW.plusSeconds(1));

        assertThat(made.password()).matches("([a-km-np-z2-9]{4}-){3}[a-km-np-z2-9]{4}");
        assertThat(hashed.getValue()).isEqualTo(ViewerPasswords.canonical(made.password())).hasSize(16);
        AppUser user = stored.getValue();
        assertThat(user.getName()).isEqualTo("A viewer");
        assertThat(user.getNameKey()).isEqualTo("a viewer");
        assertThat(user.getRole()).isEqualTo(Role.VIEWER);
        assertThat(user.getPasswordHash()).isEqualTo("{bcrypt}new");
        assertThat(user.getAccessUntil()).isEqualTo(NOW.plusSeconds(1));
        assertThat(user.isDisabled()).isFalse();
        assertThat(user.getCreatedAt()).isEqualTo(NOW);
        assertThat(made.person()).isEqualTo(new Person(7, "A viewer", NOW, false, NOW.plusSeconds(1), false));
        assertThat(made.toString()).doesNotContain(made.password()).endsWith("password=***]");
    }

    @Test
    void aNameSomeoneHasIsRefusedInAnyCase() {
        when(users.findByNameKey("a viewer")).thenReturn(Optional.of(viewer(null, false)));

        assertThatThrownBy(() -> people.create("A VIEWER", null)).isInstanceOf(ConflictException.class)
            .hasMessage("That name is taken");

        verifyNoInteractions(encoder);
    }

    @Test
    void aNameTakenWhileThisOneWasBeingMadeIsRefusedTheSameWay() {
        when(users.findByNameKey("a viewer")).thenReturn(Optional.empty());
        ArgumentCaptor<AppUser> stored = ArgumentCaptor.forClass(AppUser.class);
        when(users.saveAndFlush(stored.capture())).thenThrow(new DataIntegrityViolationException("duplicate"));

        assertThatThrownBy(() -> people.create("A viewer", null)).isInstanceOf(ConflictException.class)
            .hasMessage("That name is taken");
    }

    @ParameterizedTest
    @ValueSource(strings = {"2024-03-31T23:30:00Z", "2024-03-31T23:29:59.999Z", "+10000-01-01T00:00:00Z"})
    void anEndOfAccessMustBeInTheFutureAndWithinReason(String when) {
        Instant end = Instant.parse(when);

        assertThatThrownBy(() -> people.create("A viewer", end)).isInstanceOf(BadRequestException.class)
            .hasMessage("accessUntil must be in the future");
        assertThatThrownBy(() -> people.setAccessUntil(7, end)).isInstanceOf(BadRequestException.class)
            .hasMessage("accessUntil must be in the future");

        verifyNoInteractions(users);
    }

    @Test
    void aResetPasswordIsCommittedBeforeTheSignInsAndSessionsAreEnded() {
        AppUser user = saved(null, false);
        ArgumentCaptor<String> hashed = ArgumentCaptor.forClass(String.class);
        when(encoder.encode(hashed.capture())).thenReturn("{bcrypt}new");
        List<String> ended = endings();

        NewPassword made = people.resetPassword(7);

        assertThat(hashed.getValue()).isEqualTo(ViewerPasswords.canonical(made.password()));
        assertThat(user.getPasswordHash()).isEqualTo("{bcrypt}new");
        assertThat(user.getSignInVersion()).isEqualTo(1);
        // Ending them before the commit would leave a gap for a sign-in with the old password.
        assertThat(ended).containsExactly("sign-ins after 1 commit", "sessions after 1 commit");
    }

    @Test
    void disablingRefusesTheViewerAndEndsEverythingOfTheirs() {
        AppUser user = saved(null, false);

        Person person = people.disable(7);

        assertThat(person.disabled()).isTrue();
        assertThat(user.getSignInVersion()).isEqualTo(1);
        verify(signIns).endOlder(7, 1);
        verify(sessions).endUser(7, 1);
    }

    @Test
    void enablingLetsThemSignInAgainAndEndsNothing() {
        saved(null, true);

        assertThat(people.enable(7).disabled()).isFalse();

        verifyNoInteractions(sessions);
    }

    @Test
    void anEndOfAccessStillToComeChangesWithoutEndingAnything() {
        saved(NOW.plus(Duration.ofDays(1)), false);

        assertThat(people.setAccessUntil(7, NOW.plus(Duration.ofDays(2))).accessUntil())
            .isEqualTo(NOW.plus(Duration.ofDays(2)));

        verifyNoInteractions(sessions);
    }

    @Test
    void clearingAnEndThatHadPassedEndsWhatWasSignedInBefore() {
        AppUser user = saved(NOW.minusSeconds(1), false);

        assertThat(people.setAccessUntil(7, null).accessUntil()).isNull();

        assertThat(user.getSignInVersion()).isEqualTo(1);
        verify(signIns).endOlder(7, 1);
        verify(sessions).endUser(7, 1);
    }

    @Test
    void removingAViewerDisablesThemEndsEverythingAndThenRemovesAllTheirRows() {
        AppUser user = saved(null, false);
        List<String> ended = new ArrayList<>();
        doAnswer(call -> ended.add("sign-ins " + transactions.state())).when(signIns).endOlder(7, 1);
        doAnswer(call -> ended.add("sessions " + transactions.state())).when(sessions).endUser(7, 1);
        doAnswer(call -> ended.add("sign-ins " + transactions.state())).when(signIns).endOlder(7, Long.MAX_VALUE);
        doAnswer(call -> ended.add("sessions " + transactions.state())).when(sessions).endUser(7, Long.MAX_VALUE);

        people.delete(7);

        assertThat(user.isDisabled()).isTrue();
        // Once before the rows go, and again once they have, for anything started in between.
        assertThat(ended).containsExactly("sign-ins after 1 commit", "sessions after 1 commit",
            "sign-ins after 2 commit", "sessions after 2 commit");
        verify(states).deleteByUserId(7);
        verify(choices).deleteByUserId(7);
        verify(records).deleteByUserId(7);
        verify(users).deleteAccount(7);
        assertThat(transactions.committed).isEqualTo(2);
    }

    @Test
    void aRemovalTheDatabaseStopsIsTriedAgainAndGivesUpAfterFive() {
        saved(null, false);
        CannotAcquireLockException deadlock = new CannotAcquireLockException("deadlock");
        doThrow(deadlock, deadlock, deadlock, deadlock).doNothing().when(users).deleteAccount(7);

        people.delete(7);

        // The first of the two commits is the disabling; only the fifth try at the rows got through.
        assertThat(transactions.committed).isEqualTo(2);

        doThrow(deadlock).when(users).deleteAccount(7);
        assertThatThrownBy(() -> people.delete(7)).isSameAs(deadlock);
    }

    @Test
    void theOwnerAndAnUnknownIdAreNoSuchPersonToEveryChangeAndNothingElseHappens() {
        AppUser owner = new AppUser("owner", Role.OWNER, null, null, false, NOW);
        when(users.findForUpdate(1)).thenReturn(Optional.of(owner));
        when(users.findForUpdate(99)).thenReturn(Optional.empty());
        List<BiConsumer<PeopleService, Long>> changes = List.of(PeopleService::resetPassword,
            PeopleService::disable, PeopleService::enable, (service, id) -> service.setAccessUntil(id, null),
            PeopleService::delete);
        when(encoder.encode(Mockito.anyString())).thenReturn("{bcrypt}unused");

        for (BiConsumer<PeopleService, Long> change : changes) {
            for (long id : new long[] {1, 99}) {
                assertThatThrownBy(() -> change.accept(people, id)).isInstanceOf(NotFoundException.class)
                    .hasMessage("No such person");
            }
        }

        assertThat(owner.getSignInVersion()).isZero();
        assertThat(owner.isDisabled()).isFalse();
        assertThat(owner.getPasswordHash()).isNull();
        assertThat(transactions.committed).isZero();
        verifyNoInteractions(signIns, sessions, states, choices, records);
    }

    // What had been committed, and whether a change was still open, when each ending was asked for.
    private List<String> endings() {
        List<String> ended = new ArrayList<>();
        doAnswer(call -> ended.add("sign-ins " + transactions.state())).when(signIns).endOlder(7, 1);
        doAnswer(call -> ended.add("sessions " + transactions.state())).when(sessions).endUser(7, 1);
        return ended;
    }

    // Runs each change at once, as a transaction would, and records which have committed.
    private static final class Commits implements TransactionOperations {

        private int committed;
        private boolean open;

        @Override
        public <T> T execute(TransactionCallback<T> action) {
            open = true;
            try {
                T result = action.doInTransaction(new SimpleTransactionStatus());
                committed++;
                return result;
            } finally {
                open = false;
            }
        }

        private String state() {
            return open ? "inside a transaction" : "after " + committed + " commit";
        }
    }

    @Test
    void aViewersLogIsShownNewestFirstAsStoredTwentyToAPageByDefault() {
        when(users.findById(7L)).thenReturn(Optional.of(viewer(null, false)));
        when(log.page(7L, 0, 20)).thenReturn(new PageImpl<>(List.of(
            new SignInEvent(7L, NOW, SignInOutcome.REFUSED, "203.0.113.9", "A browser")), PageRequest.of(0, 20), 1));

        assertThat(people.signIns(7, null, null)).isEqualTo(new SignIns(List.of(
            new SignIn(NOW, SignInOutcome.REFUSED, "203.0.113.9", "A browser")), 1));
    }

    @Test
    void theOwnersAndAnUnknownIdHaveNoViewersLog() {
        when(users.findById(1L)).thenReturn(Optional.of(new AppUser("owner", Role.OWNER, null, null, false, NOW)));
        when(users.findById(99L)).thenReturn(Optional.empty());

        for (long id : new long[] {1, 99}) {
            assertThatThrownBy(() -> people.signIns(id, 0, 20)).isInstanceOf(NotFoundException.class)
                .hasMessage("No such person");
        }

        verifyNoInteractions(log);
    }

    @Test
    void clearingTheOtherTriesGoesThroughTheInstantGiven() {
        people.clearUnknownSignIns(NOW);

        verify(log).clearUnknown(NOW);
    }

    @Test
    void clearingWithNoInstantIsRefused() {
        assertThatThrownBy(() -> people.clearUnknownSignIns(null)).isInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");

        verifyNoInteractions(log);
    }

    @ParameterizedTest
    @CsvSource({"0,1", "0,100", "21474836,100"})
    void thePageAndSizeAtTheirLimitsReachTheLog(int page, int size) {
        when(log.page(null, page, size)).thenReturn(new PageImpl<>(List.of()));

        assertThat(people.unknownSignIns(page, size).events()).isEmpty();
    }

    @ParameterizedTest
    @CsvSource({"-1,20", "0,0", "0,101", "21474837,100"})
    void aPageOrSizeOutOfRangeIsRefused(int page, int size) {
        assertThatThrownBy(() -> people.unknownSignIns(page, size)).isInstanceOf(BadRequestException.class)
            .hasMessage("Invalid request");

        verifyNoInteractions(log);
    }
}
