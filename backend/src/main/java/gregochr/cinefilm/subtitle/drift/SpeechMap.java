package gregochr.cinefilm.subtitle.drift;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * The stored speech map of one media file for one model. It is current only while {@link #sourceSize} equals the
 * file's {@code size_bytes}.
 */
@Entity
@Table(name = "speech_map")
@Getter
@Setter
@NoArgsConstructor
public class SpeechMap {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private Long mediaFileId;

    @Column(nullable = false, length = 20)
    private String model;

    /** The media file's {@code size_bytes} when it was mapped. */
    @Column(nullable = false)
    private long sourceSize;

    /** The map's {@code stretches} array as JSON text. */
    @Column(nullable = false, columnDefinition = "TEXT")
    private String stretches;

    /** The library versions that made the map, as JSON text; null when the maker gave none. */
    @Column(columnDefinition = "TEXT")
    private String versions;

    /** The settings that made the map, as JSON text; null when the maker gave none. */
    @Column(columnDefinition = "TEXT")
    private String settings;

    @Column(nullable = false)
    private Instant madeAt;

    private Double cpuSeconds;

    private Double wallSeconds;
}
