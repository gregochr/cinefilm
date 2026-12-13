package gregochr.cinefilm.subtitle;

import gregochr.cinefilm.subtitle.drift.DriftDirection;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * The stored result of measuring one forced download against its film's speech map
 * (docs/engineering/subtitle-drift-check-plan.md, "What it runs on"). One row per download, removed with it. It is
 * current while the cues hash of the original cues, the played k, the offset and the speech map (its id and the size of
 * the file it was made from) are what they were when it was measured.
 */
@Entity
@Table(name = "drift_check")
@Getter
@Setter
@NoArgsConstructor
public class DriftCheck {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, unique = true)
    private Long sidecarId;

    /** The weak ETag of the original cues' text. */
    @Column(nullable = false, length = 40)
    private String cuesHash;

    /** The k the download played at without any drift fix. */
    @Column(name = "played_k", nullable = false)
    private double playedK;

    /** The offset the measure took as c, in ms. */
    @Column(nullable = false)
    private int offsetMs;

    @Column(nullable = false)
    private Long speechMapId;

    /** The size of the file the map was made from. */
    @Column(nullable = false)
    private long speechMapSize;

    /** f(1). */
    @Column(name = "f_one", nullable = false)
    private double fOne;

    /** f(k-hat). */
    @Column(name = "f_khat", nullable = false)
    private double fKhat;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 20)
    private DriftDirection khat;

    @Column(nullable = false)
    private boolean flagged;

    @Column(nullable = false)
    private Instant measuredAt;
}
