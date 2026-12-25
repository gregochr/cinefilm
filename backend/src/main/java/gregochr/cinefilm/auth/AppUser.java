package gregochr.cinefilm.auth;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.text.Normalizer;
import java.time.Instant;
import java.util.Locale;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;

/** A person who can sign in. The owner's row has id {@link #OWNER_ID} and no password hash. */
@Entity
@Table(name = "app_user")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class AppUser {

    /** The owner's id, set by the migration. */
    public static final long OWNER_ID = 1;

    /** The owner's name, which no viewer can take. */
    public static final String OWNER_NAME = "owner";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false)
    private String nameKey;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private Role role;

    private String passwordHash;

    private Instant accessUntil;

    @Column(nullable = false)
    private boolean disabled;

    @Column(nullable = false)
    private Instant createdAt;

    /** Raised whenever the sign-ins made so far must stop counting; a sign-in carries the value it was made under. */
    @Column(nullable = false)
    private long signInVersion;

    /**
     * Creates a user; the lower-case key that keeps names unique is taken from the name.
     *
     * @param passwordHash an encoded hash, never a password
     * @param accessUntil  when the user's access ends, or null for no end
     */
    public AppUser(String name, Role role, String passwordHash, Instant accessUntil, boolean disabled,
                   Instant createdAt) {
        this.name = name;
        this.nameKey = keyOf(name);
        this.role = role;
        this.passwordHash = passwordHash;
        this.accessUntil = accessUntil;
        this.disabled = disabled;
        this.createdAt = createdAt;
    }

    /** Replaces the password hash; every sign-in made so far stops counting. */
    public void replacePassword(String hash) {
        this.passwordHash = hash;
        this.signInVersion++;
    }

    /** Refuses the user from now on; every sign-in made so far stops counting. */
    public void disable() {
        this.disabled = true;
        this.signInVersion++;
    }

    /** Lets the user sign in again. Sign-ins from before the disabling stay ended. */
    public void enable() {
        this.disabled = false;
    }

    /**
     * Sets when the user's access ends, or with null that it does not.
     *
     * @param until the new end
     * @param now the time now
     * @return true when access had already ended, so the sign-ins made before are ended rather than revived
     */
    public boolean changeAccessUntil(Instant until, Instant now) {
        boolean hadEnded = accessUntil != null && !now.isBefore(accessUntil);
        this.accessUntil = until;
        if (hadEnded) {
            this.signInVersion++;
        }
        return hadEnded;
    }

    /** Whether the user is neither disabled nor, at {@code when}, past the end of their access. */
    public boolean mayUseAt(Instant when) {
        return !disabled && (accessUntil == null || when.isBefore(accessUntil));
    }

    /**
     * The form of a name it is stored unique under and looked up by: composed (NFC), with a typographic apostrophe
     * (which a phone's keyboard types) made a plain one, trimmed, in lower case.
     */
    public static String keyOf(String name) {
        return Normalizer.normalize(name, Normalizer.Form.NFC).replace('\u2019', '\'').strip()
            .toLowerCase(Locale.ROOT);
    }
}
