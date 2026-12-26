package gregochr.cinefilm.people;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.AppUserRepository;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.auth.SignInEvent;
import gregochr.cinefilm.auth.SignInLog;
import gregochr.cinefilm.auth.SignInRegistry;
import gregochr.cinefilm.auth.ViewerPasswords;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.film.UserFilmChoiceRepository;
import gregochr.cinefilm.health.PlaybackHealthRepository;
import gregochr.cinefilm.people.PeopleDtos.NewPassword;
import gregochr.cinefilm.people.PeopleDtos.People;
import gregochr.cinefilm.people.PeopleDtos.Person;
import gregochr.cinefilm.people.PeopleDtos.SignIn;
import gregochr.cinefilm.people.PeopleDtos.SignIns;
import gregochr.cinefilm.playback.PlaybackStateRepository;
import gregochr.cinefilm.transcode.SessionManager;
import java.time.Clock;
import java.time.Instant;
import java.util.function.Consumer;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.data.domain.Page;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionOperations;

/**
 * The owner's management of viewers. The owner's own account is none of these: every method answers for it, as for an
 * unknown id, with a 404.
 *
 * <p>The sign-in log is read here too: a viewer's, and the tries that are no viewer's.
 *
 * <p>Ending someone's access is done in this order. The account is changed and committed first, raising its sign-in
 * version where sign-ins must stop counting, so that from then on the per-request check refuses them, a sign-in still
 * being made included. Only then are their live sign-ins and streaming sessions ended, and only those from before
 * that version: a later change may have let them in again by then.
 */
@Service
public class PeopleService {

    private static final Instant LATEST_ACCESS_END = Instant.parse("9999-12-31T23:59:59Z");
    private static final int REMOVAL_ATTEMPTS = 5;
    private static final int DEFAULT_PAGE_SIZE = 20;
    private static final int MAX_PAGE_SIZE = 100;

    private final AppUserRepository users;
    private final PasswordEncoder encoder;
    private final SignInRegistry signIns;
    private final SessionManager sessions;
    private final PlaybackStateRepository states;
    private final UserFilmChoiceRepository choices;
    private final PlaybackHealthRepository records;
    private final TransactionOperations transactions;
    private final Clock clock;
    private final SignInLog log;

    /** Creates the service. */
    public PeopleService(AppUserRepository users, PasswordEncoder encoder, SignInRegistry signIns,
                         SessionManager sessions, PlaybackStateRepository states, UserFilmChoiceRepository choices,
                         PlaybackHealthRepository records, TransactionOperations transactions, Clock clock,
                         SignInLog log) {
        this.users = users;
        this.encoder = encoder;
        this.signIns = signIns;
        this.sessions = sessions;
        this.states = states;
        this.choices = choices;
        this.records = records;
        this.transactions = transactions;
        this.clock = clock;
        this.log = log;
    }

    /** Every viewer, by name. */
    public People list() {
        return new People(users.findByRoleOrderByNameKey(Role.VIEWER).stream().map(this::person).toList());
    }

    /**
     * One page of a viewer's sign-ins and refused tries.
     *
     * @param page counted from 0; null is 0
     * @param size 1 to 100; null is 20
     */
    public SignIns signIns(long id, Integer page, Integer size) {
        users.findById(id).filter(user -> user.getRole() == Role.VIEWER).orElseThrow(PeopleService::noSuchPerson);
        return events(id, page, size);
    }

    /** One page of the refused tries and lockouts that are no viewer's, paged as {@link #signIns}. */
    public SignIns unknownSignIns(Integer page, Integer size) {
        return events(null, page, size);
    }

    /**
     * Clears the refused tries and lockouts that are no viewer's, up to and at {@code through}: the newest one the
     * owner was shown, so that one arriving since is not removed unseen.
     *
     * @throws BadRequestException when {@code through} is missing
     */
    public void clearUnknownSignIns(Instant through) {
        if (through == null) {
            throw new BadRequestException("Invalid request");
        }
        log.clearUnknown(through);
    }

    private SignIns events(Long id, Integer page, Integer size) {
        int number = page == null ? 0 : page;
        int rows = size == null ? DEFAULT_PAGE_SIZE : size;
        if (number < 0 || rows < 1 || rows > MAX_PAGE_SIZE || (long) number * rows > Integer.MAX_VALUE) {
            throw new BadRequestException("Invalid request");
        }
        Page<SignInEvent> found = log.page(id, number, rows);
        return new SignIns(found.getContent().stream()
            .map(e -> new SignIn(e.getHappenedAt(), e.getOutcome(), e.getClientAddress(), e.getUserAgent()))
            .toList(), found.getTotalElements());
    }

    /**
     * Makes a viewer and their password.
     *
     * @throws BadRequestException when the name breaks a rule ({@link NameRules}) or the end is not in the future
     * @throws ConflictException when the name is taken, in any case
     */
    public NewPassword create(String name, Instant accessUntil) {
        String clean = NameRules.clean(name);
        requireFuture(accessUntil);
        if (users.findByNameKey(AppUser.keyOf(clean)).isPresent()) {
            throw nameTaken();
        }
        String password = ViewerPasswords.generate();
        AppUser viewer = new AppUser(clean, Role.VIEWER, hash(password), accessUntil, false, clock.instant());
        try {
            viewer = users.saveAndFlush(viewer);
        } catch (DataIntegrityViolationException e) {
            // Made by another request since the look above.
            throw nameTaken();
        }
        return new NewPassword(person(viewer), password);
    }

    /** A new password for a viewer; the old one and every sign-in of theirs end. */
    public NewPassword resetPassword(long id) {
        String password = ViewerPasswords.generate();
        String hash = hash(password);
        AppUser viewer = change(id, user -> user.replacePassword(hash));
        endOlder(viewer);
        return new NewPassword(person(viewer), password);
    }

    /** Signs a viewer out everywhere and refuses them until {@link #enable(long)}. */
    public Person disable(long id) {
        AppUser viewer = change(id, AppUser::disable);
        endOlder(viewer);
        return person(viewer);
    }

    /** Lets a disabled viewer sign in again. */
    public Person enable(long id) {
        return person(change(id, AppUser::enable));
    }

    /**
     * Sets or (with null) clears when a viewer's access ends. Sign-ins from before an end that had already passed are
     * not brought back.
     *
     * @throws BadRequestException when the end is not in the future
     */
    public Person setAccessUntil(long id, Instant accessUntil) {
        requireFuture(accessUntil);
        boolean[] revived = new boolean[1];
        AppUser viewer = change(id, user -> {
            // Both again with the account locked: waiting for it can take past either end.
            requireFuture(accessUntil);
            revived[0] = user.changeAccessUntil(accessUntil, clock.instant());
        });
        if (revived[0]) {
            endOlder(viewer);
        }
        return person(viewer);
    }

    /**
     * Removes a viewer and everything of theirs. They are disabled first, in a transaction of its own, so that nothing
     * new of theirs starts; what a request already running writes afterwards has no user to belong to, and the
     * database refuses it. Their rows go progress, choices, records, and the account last, as most of their own writes
     * lock them. One write can still deadlock with this: a first progress report for a film they have only made a
     * choice about locks the account (by its new progress row) before the choice. The database then stops one of the
     * two. A removal that is stopped is tried again, up to {@value #REMOVAL_ATTEMPTS} times in all: the viewer is
     * disabled, so the writes already running run out.
     */
    public void delete(long id) {
        endOlder(change(id, AppUser::disable));
        removeRowsDespiteWriters(id);
        // Enabled and signed in between the two, they could have started something since; nothing of theirs is left.
        endEverything(id);
    }

    private void removeRowsDespiteWriters(long id) {
        for (int attemptsLeft = REMOVAL_ATTEMPTS - 1;; attemptsLeft--) {
            try {
                removeRows(id);
                return;
            } catch (PessimisticLockingFailureException e) {
                if (attemptsLeft == 0) {
                    throw e;
                }
            }
        }
    }

    private void removeRows(long id) {
        transactions.executeWithoutResult(status -> {
            states.deleteByUserId(id);
            choices.deleteByUserId(id);
            records.deleteByUserId(id);
            users.deleteAccount(id);
        });
    }

    private AppUser change(long id, Consumer<AppUser> change) {
        return transactions.execute(status -> {
            AppUser viewer = users.findForUpdate(id).filter(user -> user.getRole() == Role.VIEWER)
                .orElseThrow(PeopleService::noSuchPerson);
            change.accept(viewer);
            return users.save(viewer);
        });
    }

    // Whatever its version: for an account that is being removed.
    private void endEverything(long id) {
        signIns.endOlder(id, Long.MAX_VALUE);
        sessions.endUser(id, Long.MAX_VALUE);
    }

    // Everything made before the version the account now has; what was made under it stands.
    private void endOlder(AppUser changed) {
        signIns.endOlder(changed.getId(), changed.getSignInVersion());
        sessions.endUser(changed.getId(), changed.getSignInVersion());
    }

    // The canonical form is what a typed password is turned into before it is checked.
    private String hash(String password) {
        return encoder.encode(ViewerPasswords.canonical(password));
    }

    private Person person(AppUser user) {
        return new Person(user.getId(), user.getName(), user.getCreatedAt(), user.isDisabled(), user.getAccessUntil(),
            signIns.isSignedIn(user, clock.instant()));
    }

    private void requireFuture(Instant accessUntil) {
        if (accessUntil != null
            && (!accessUntil.isAfter(clock.instant()) || accessUntil.isAfter(LATEST_ACCESS_END))) {
            throw new BadRequestException("accessUntil must be in the future");
        }
    }

    static NotFoundException noSuchPerson() {
        return new NotFoundException("No such person");
    }

    private static ConflictException nameTaken() {
        return new ConflictException("That name is taken");
    }
}
