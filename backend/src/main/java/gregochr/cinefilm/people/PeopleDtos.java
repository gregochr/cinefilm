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
     * One edition a viewer has played or marked watched.
     *
     * @param filmId the film
     * @param title its title
     * @param year its year, or null
     * @param posterPath its poster, or null
     * @param editionName the edition, when the film has more than one to choose from; else null
     * @param browsable whether the film has a page to go to
     * @param at when it was last played or marked watched, whichever is later
     * @param positionMs where they are in it; 0 on becoming watched, and above 0 again if it is played again
     * @param runtimeMs the edition's length, or null when unknown
     * @param watched whether it is watched
     * @param played false when it was only marked watched
     */
    public record Activity(long filmId, String title, Integer year, String posterPath, String editionName,
                           boolean browsable, Instant at, long positionMs, Long runtimeMs, boolean watched,
                           boolean played) {
    }

    /**
     * What a viewer has watched, newest first.
     *
     * @param films the most recent of them
     * @param total all there are
     */
    public record Activities(List<Activity> films, long total) {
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
