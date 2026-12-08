package gregochr.cinefilm.subtitle.drift;

import static gregochr.cinefilm.TestData.CLOCK;
import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.film.MediaKind;
import gregochr.cinefilm.film.Presence;
import gregochr.cinefilm.subtitle.SubtitleKind;
import gregochr.cinefilm.subtitle.SubtitleSidecar;
import gregochr.cinefilm.subtitle.SubtitleSidecarRepository;
import gregochr.cinefilm.subtitle.drift.SpeechMapRepository.DueFile;
import jakarta.persistence.EntityManager;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;

/**
 * The V41 table through Hibernate on H2: a row round-trips, a file has one row per model, a deleted file takes its
 * rows, a map is current only while the file's size is the one it was made from, and the due query picks the files of
 * editions with a forced OpenSubtitles download, newest first, that have no current map.
 */
class SpeechMapRepositoryTest extends ApiTestBase {

    @Autowired
    private SpeechMapRepository speechMaps;

    @Autowired
    private SubtitleSidecarRepository sidecars;

    @Autowired
    private EntityManager entityManager;

    private int counter;

    private MediaFile savedFile(String title, long size) {
        Film film = film(null, title, 1995, NOW, "Crime");
        Edition edition = edition(film, null, "Theatrical Cut", 100 * MIN, null);
        MediaFile file = file(edition, title + ".mkv");
        file.setSizeBytes(size);
        films.saveAndFlush(film);
        return file;
    }

    private SubtitleSidecar download(MediaFile on, SubtitleKind kind, SubtitleSidecar.Origin origin,
                                     Integer hoursAgo) {
        SubtitleSidecar row = new SubtitleSidecar();
        row.setPath("download-" + counter++ + ".srt");
        row.setMediaFileId(on.getId());
        row.setModifiedAt(NOW);
        row.setUpdatedAt(NOW);
        row.setOrigin(origin);
        row.setOpenSubtitlesFileId(origin == SubtitleSidecar.Origin.FILE ? null : 1000L + counter);
        row.setKind(kind);
        row.setDownloadedAt(hoursAgo == null ? null : NOW.minus(Duration.ofHours(hoursAgo)));
        return sidecars.saveAndFlush(row);
    }

    private SpeechMap map(MediaFile of, long size, String model) {
        SpeechMap row = new SpeechMap();
        row.setMediaFileId(of.getId());
        row.setModel(model);
        row.setSourceSize(size);
        row.setStretches("[{\"start_ms\":0,\"end_ms\":1500}]");
        row.setMadeAt(CLOCK.instant());
        return speechMaps.saveAndFlush(row);
    }

    @Test
    void aRowRoundTripsWithEveryColumn() {
        MediaFile heat = savedFile("Heat", 1000L);
        SpeechMap row = map(heat, 1000L, "tiny");
        row.setVersions("{\"faster_whisper\":\"1.2.1\"}");
        row.setSettings("{\"compute_type\":\"int8\"}");
        row.setCpuSeconds(12.5);
        row.setWallSeconds(20.0);
        speechMaps.saveAndFlush(row);
        entityManager.clear();

        SpeechMap loaded = speechMaps.findByMediaFileIdAndModel(heat.getId(), "tiny").orElseThrow();

        assertThat(loaded.getSourceSize()).isEqualTo(1000L);
        assertThat(loaded.getStretches()).isEqualTo("[{\"start_ms\":0,\"end_ms\":1500}]");
        assertThat(loaded.getVersions()).isEqualTo("{\"faster_whisper\":\"1.2.1\"}");
        assertThat(loaded.getSettings()).isEqualTo("{\"compute_type\":\"int8\"}");
        assertThat(loaded.getMadeAt()).isEqualTo(CLOCK.instant());
        assertThat(loaded.getCpuSeconds()).isEqualTo(12.5);
        assertThat(loaded.getWallSeconds()).isEqualTo(20.0);
    }

    @Test
    void aFileHasOneRowPerModel() {
        MediaFile heat = savedFile("Heat", 1000L);
        map(heat, 1000L, "tiny");
        map(heat, 1000L, "small");

        assertThatThrownBy(() -> map(heat, 1000L, "tiny")).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void deletingAFileDeletesItsMaps() {
        MediaFile heat = savedFile("Heat", 1000L);
        map(heat, 1000L, "tiny");
        Film film = heat.getEdition().getFilm();

        films.delete(film);
        films.flush();
        entityManager.clear();

        assertThat(speechMaps.findAll()).isEmpty();
    }

    @Test
    void aMapIsCurrentOnlyWhileTheFileHasTheSizeItWasMadeFrom() {
        MediaFile heat = savedFile("Heat", 1000L);
        map(heat, 1000L, "tiny");

        assertThat(speechMaps.findCurrent(heat.getId(), "tiny")).isPresent();
        assertThat(speechMaps.findCurrent(heat.getId(), "small")).isEmpty();

        heat.setSizeBytes(1001L);
        films.saveAndFlush(heat.getEdition().getFilm());

        assertThat(speechMaps.findCurrent(heat.getId(), "tiny")).isEmpty();
    }

    @Test
    void theDueFilesAreThoseOfEditionsWithAForcedDownloadWithoutACurrentMapNewestDownloadFirst() {
        MediaFile older = savedFile("Older", 100L);
        MediaFile newer = savedFile("Newer", 200L);
        MediaFile mapped = savedFile("Mapped", 300L);
        MediaFile resized = savedFile("Resized", 400L);
        MediaFile fullOnly = savedFile("FullOnly", 500L);
        MediaFile fromFile = savedFile("FromFile", 600L);
        MediaFile missing = savedFile("Missing", 700L);
        MediaFile none = savedFile("None", 800L);
        MediaFile smallOnly = savedFile("SmallOnly", 900L);
        MediaFile unsized = savedFile("Unsized", 1000L);
        MediaFile undated = savedFile("Undated", 1100L);
        download(older, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, 48);
        download(newer, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, 2);
        download(mapped, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, 1);
        download(resized, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, 24);
        download(fullOnly, SubtitleKind.FULL, SubtitleSidecar.Origin.OPENSUBTITLES, 1);
        download(fromFile, SubtitleKind.FORCED, SubtitleSidecar.Origin.FILE, 1);
        download(missing, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, 3);
        download(smallOnly, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, 5);
        download(unsized, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, 4);
        download(undated, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, null);
        missing.setPresence(Presence.MISSING);
        unsized.setSizeBytes(null);
        films.saveAndFlush(missing.getEdition().getFilm());
        films.saveAndFlush(unsized.getEdition().getFilm());
        map(mapped, 300L, "tiny");
        map(resized, 399L, "tiny");
        map(smallOnly, 900L, "small");
        entityManager.clear();

        List<DueFile> due = speechMaps.findDue("tiny");

        // Newest download first, the one with no time last; another model's map does not count; no size, not listed.
        assertThat(due).containsExactly(new DueFile(newer.getId(), "Newer.mkv", 200L),
            new DueFile(smallOnly.getId(), "SmallOnly.mkv", 900L), new DueFile(resized.getId(), "Resized.mkv", 400L),
            new DueFile(older.getId(), "Older.mkv", 100L), new DueFile(undated.getId(), "Undated.mkv", 1100L));
        assertThat(none.getId()).isNotNull();
    }

    @Test
    void everyOriginalPartOfAnEditionWithADownloadIsDueAndAFileIsListedOnceWhateverItsDownloads() {
        Film film = film(null, "Split", 1990, NOW, "Drama");
        Edition edition = edition(film, null, "Theatrical Cut", 200 * MIN, null);
        MediaFile part1 = file(edition, "Split-1.mkv");
        part1.setSizeBytes(10L);
        MediaFile part2 = file(edition, "Split-2.mkv");
        part2.setSizeBytes(20L);
        part2.setPartNumber(2);
        MediaFile extra = file(edition, "Split-extra.mkv");
        extra.setSizeBytes(30L);
        extra.setKind(MediaKind.PREMADE_480);
        films.saveAndFlush(film);
        download(part1, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, 5);
        download(part1, SubtitleKind.FORCED, SubtitleSidecar.Origin.OPENSUBTITLES, 4);

        assertThat(speechMaps.findDue("tiny")).containsExactly(
            new DueFile(part1.getId(), "Split-1.mkv", 10L), new DueFile(part2.getId(), "Split-2.mkv", 20L));
    }
}
