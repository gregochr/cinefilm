package gregochr.cinefilm.auth;

import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;

/** The people who can sign in. */
public interface AppUserRepository extends JpaRepository<AppUser, Long> {

    /** The user whose name, trimmed and in lower case, is {@code nameKey}. */
    Optional<AppUser> findByNameKey(String nameKey);
}
