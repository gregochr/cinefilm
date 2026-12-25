package gregochr.cinefilm.people;

import gregochr.cinefilm.auth.SignInOutcome;
import java.time.Instant;
import java.util.List;

/** The bodies of the {@code /api/admin/people} routes. */
public final class PeopleDtos {

    private PeopleDtos() {
    }

    /**
     * One viewer. The password hash is never part of it.
     *
     * @param id the user id
     * @param name the sign-in name
     * @param createdAt when the account was made
     * @param disabled whether the owner has disabled it
     * @param accessUntil when access ends, or null for no end
     * @param signedIn whether a sign-in of theirs is live now
     */
    public record Person(long id, String name, Instant createdAt, boolean disabled, Instant accessUntil,
                         boolean signedIn) {
    }

    /**
     * Every viewer, by name.
     *
     * @param people the viewers; the owner is not among them
     */
    public record People(List<Person> people) {
    }

    /**
     * A viewer to make.
     *
     * @param name the sign-in name
     * @param accessUntil when access ends, or null for no end
     */
    public record CreateRequest(String name, Instant accessUntil) {
    }

    /**
     * A new end of access.
     *
     * @param accessUntil when access ends, or null for no end
     */
    public record AccessRequest(Instant accessUntil) {
    }

    /**
     * One sign-in, refused try or lockout.
     *
     * @param at when
     * @param outcome what came of it
     * @param address where it came from, or null
     * @param userAgent what the client said it was, or null
     */
    public record SignIn(Instant at, SignInOutcome outcome, String address, String userAgent) {
    }

    /**
     * One page of the log, newest first.
     *
     * @param events the rows of this page
     * @param total all there are
     */
    public record SignIns(List<SignIn> events, long total) {
    }

    /**
     * A viewer and the password just made for them: the only time it can be read.
     *
     * @param person the viewer
     * @param password the password
     */
    public record NewPassword(Person person, String password) {

        /** Never shows the password: Spring logs response bodies at debug level. */
        @Override
        public String toString() {
            return "NewPassword[person=" + person + ", password=***]";
        }
    }
}
