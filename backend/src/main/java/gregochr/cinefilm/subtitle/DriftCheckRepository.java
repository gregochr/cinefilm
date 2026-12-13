package gregochr.cinefilm.subtitle;

import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;

/** Persistence for {@link DriftCheck}. */
public interface DriftCheckRepository extends JpaRepository<DriftCheck, Long> {

    /** The stored result for a download. */
    Optional<DriftCheck> findBySidecarId(Long sidecarId);
}
