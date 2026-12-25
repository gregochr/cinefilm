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
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;

/** One sign-in, refused try or lockout. It never holds what was typed. */
@Entity
@Table(name = "sign_in_event")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class SignInEvent {

    /** The longest address and user agent kept. */
    static final int MAX_ADDRESS = 64;
    static final int MAX_USER_AGENT = 300;

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private Long userId;

    @Column(nullable = false)
    private Instant happenedAt;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private SignInOutcome outcome;

    private String clientAddress;

    private String userAgent;

    /**
     * Creates an event; the address and user agent, which the client sends, are cleaned of control characters and cut.
     *
     * @param userId the viewer it was for, or null
     */
    public SignInEvent(Long userId, Instant happenedAt, SignInOutcome outcome, String clientAddress,
                       String userAgent) {
        this.userId = userId;
        this.happenedAt = happenedAt;
        this.outcome = outcome;
        this.clientAddress = cut(clientAddress, MAX_ADDRESS);
        this.userAgent = cut(userAgent, MAX_USER_AGENT);
    }

    // PostgreSQL refuses a NUL, and a surrogate pair is not split.
    private static String cut(String text, int max) {
        if (text == null) {
            return null;
        }
        String clean = text.replaceAll("\\p{Cc}", "");
        if (clean.length() <= max) {
            return clean;
        }
        return clean.substring(0, Character.isHighSurrogate(clean.charAt(max - 1)) ? max - 1 : max);
    }
}
