package gregochr.cinefilm.subtitle.drift;

import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

/** Persistence for {@link SpeechMap}. */
public interface SpeechMapRepository extends JpaRepository<SpeechMap, Long> {

    /**
     * A media file to map.
     *
     * @param id the media file
     * @param path its path relative to the library root
     * @param sizeBytes its size when it was picked
     */
    record DueFile(Long id, String path, Long sizeBytes) {
    }

    /** The row of a file and model, current or not. */
    Optional<SpeechMap> findByMediaFileIdAndModel(Long mediaFileId, String model);

    /** The row of a file and model only while it is current: made from a file of the size the file has now. */
    @Query("select p from SpeechMap p, MediaFile m where m.id = p.mediaFileId and p.mediaFileId = :mediaFileId "
        + "and p.model = :model and p.sourceSize = m.sizeBytes")
    Optional<SpeechMap> findCurrent(Long mediaFileId, String model);

    /**
     * The present original files, of editions that have a forced subtitle downloaded from OpenSubtitles, that have no
     * current map for the model: the file with the newest download first (a download with no time last), then by id.
     */
    @Query("select new gregochr.cinefilm.subtitle.drift.SpeechMapRepository$DueFile(m.id, m.path, m.sizeBytes) "
        + "from SubtitleSidecar s, MediaFile d, MediaFile m "
        + "where d.id = s.mediaFileId and m.edition = d.edition "
        + "and s.origin = gregochr.cinefilm.subtitle.SubtitleSidecar.Origin.OPENSUBTITLES "
        + "and s.kind = gregochr.cinefilm.subtitle.SubtitleKind.FORCED "
        + "and m.kind = gregochr.cinefilm.film.MediaKind.ORIGINAL "
        + "and m.presence = gregochr.cinefilm.film.Presence.PRESENT and m.sizeBytes is not null "
        + "and not exists (select 1 from SpeechMap p where p.mediaFileId = m.id and p.model = :model "
        + "and p.sourceSize = m.sizeBytes) "
        + "group by m.id, m.path, m.sizeBytes order by max(s.downloadedAt) desc nulls last, m.id")
    List<DueFile> findDue(String model);
}
