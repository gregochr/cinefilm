package gregochr.cinefilm.auth;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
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

    /** Whether the user is neither disabled nor, at {@code when}, past the end of their access. */
    boolean mayUseAt(Instant when) {
        return !disabled && (accessUntil == null || when.isBefore(accessUntil));
    }

    /** The form of a name it is stored unique under and looked up by: trimmed, in lower case. */
    static String keyOf(String name) {
        return name.strip().toLowerCase(Locale.ROOT);
    }
}
