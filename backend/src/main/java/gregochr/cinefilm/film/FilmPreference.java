package gregochr.cinefilm.film;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * What is remembered for a film and shared by every user: the edition it opens on. What a person chose for themselves
 * is a {@link UserFilmChoice}. The table still has the columns those came from, unmapped, for a rollback.
 */
@Entity
@Table(name = "film_preference")
@Getter
@Setter
@NoArgsConstructor
public class FilmPreference {

    @Id
    private Long filmId;

    private Long defaultEditionId;

    /** True once the owner picked the default edition (Film detail or Edit editions); the scan then leaves it. */
    @Column(nullable = false)
    private boolean defaultEditionChosen;

    /** Creates a film's shared preferences with no default yet. */
    public FilmPreference(Long filmId) {
        this.filmId = filmId;
    }
}
