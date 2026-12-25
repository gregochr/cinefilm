package gregochr.cinefilm.film;

import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

/** Persistence for {@link UserFilmChoice}. */
public interface UserFilmChoiceRepository extends JpaRepository<UserFilmChoice, UserFilmChoice.Key> {

    /** Every user's choices for a film: what a scan or an edit of the film's editions has to keep in step. */
    List<UserFilmChoice> findByFilmId(Long filmId);

    /** The shared part and one user's own, in one query; empty when there is no such film. */
    @Query("select new gregochr.cinefilm.film.FilmChoices(p, c) from Film f "
        + "left join FilmPreference p on p.filmId = f.id "
        + "left join UserFilmChoice c on c.filmId = f.id and c.userId = :userId where f.id = :filmId")
    Optional<FilmChoices> findChoices(Long userId, Long filmId);
}
