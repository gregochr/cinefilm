package gregochr.cinefilm.playback;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;
import java.io.Serializable;
import java.time.Instant;
import lombok.AllArgsConstructor;
import lombok.EqualsAndHashCode;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/** One user's resume position, watched flag and Continue watching visibility of one edition. */
@Entity
@Table(name = "user_playback_state")
@IdClass(PlaybackState.Key.class)
@Getter
@Setter
@NoArgsConstructor
public class PlaybackState {

    /** The primary key: whose state, of which edition. */
    @EqualsAndHashCode
    @NoArgsConstructor
    @AllArgsConstructor
    public static class Key implements Serializable {

        private static final long serialVersionUID = 1L;

        private Long userId;
        private Long editionId;
    }

    @Id
    private Long userId;

    @Id
    private Long editionId;

    @Column(nullable = false)
    private long positionMs;

    @Column(nullable = false)
    private boolean watched;

    private Instant watchedAt;

    private Instant lastPlayedAt;

    @Column(name = "hidden_from_continue_watching", nullable = false)
    private boolean hiddenFromContinueWatching;

    private Instant hiddenAt;

    /** Creates an unplayed, unwatched state of an edition for a user. */
    public PlaybackState(Long userId, Long editionId) {
        this.userId = userId;
        this.editionId = editionId;
    }
}
