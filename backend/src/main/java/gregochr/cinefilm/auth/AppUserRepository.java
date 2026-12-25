package gregochr.cinefilm.auth;

import jakarta.persistence.LockModeType;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;

/** The people who can sign in. */
public interface AppUserRepository extends JpaRepository<AppUser, Long> {

    /** The user whose name, trimmed and in lower case, is {@code nameKey}. */
    Optional<AppUser> findByNameKey(String nameKey);

    /** Everyone of a role, by name. */
    List<AppUser> findByRoleOrderByNameKey(Role role);

    /** The user, locked until the transaction ends, so that two changes of one account take turns. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select u from AppUser u where u.id = :id")
    Optional<AppUser> findForUpdate(long id);
}
