package gregochr.cinefilm.film;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;
import java.io.Serializable;
import lombok.AllArgsConstructor;
import lombok.EqualsAndHashCode;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/** One user's remembered choices for one film: edition last played, quality, audio track and subtitles. */
@Entity
@Table(name = "user_film_choice")
@IdClass(UserFilmChoice.Key.class)
@Getter
@Setter
@NoArgsConstructor
public class UserFilmChoice {

    /** The primary key: whose choices, for which film. */
    @EqualsAndHashCode
    @NoArgsConstructor
    @AllArgsConstructor
    public static class Key implements Serializable {

        private static final long serialVersionUID = 1L;

        private Long userId;
        private Long filmId;
    }

    @Id
    private Long userId;

    @Id
    private Long filmId;

    private Long lastEditionId;

    private String quality;

    private Long audioStreamId;

    private String subtitle;

    /** Creates a user's choices for a film with nothing chosen yet. */
    public UserFilmChoice(Long userId, Long filmId) {
        this.userId = userId;
        this.filmId = filmId;
    }

    /** The same user's same choices for another film (the film is part of the key, so a move is a new row). */
    public UserFilmChoice onFilm(Long otherFilmId) {
        UserFilmChoice moved = new UserFilmChoice(userId, otherFilmId);
        moved.lastEditionId = lastEditionId;
        moved.quality = quality;
        moved.audioStreamId = audioStreamId;
        moved.subtitle = subtitle;
        return moved;
    }
}
