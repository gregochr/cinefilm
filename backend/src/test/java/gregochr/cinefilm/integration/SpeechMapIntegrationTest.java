package gregochr.cinefilm.integration;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.MediaFile;
import gregochr.cinefilm.subtitle.SubtitleKind;
import gregochr.cinefilm.subtitle.SubtitleSidecar;
import gregochr.cinefilm.subtitle.SubtitleSidecarRepository;
import gregochr.cinefilm.subtitle.drift.SpeechMap;
import gregochr.cinefilm.subtitle.drift.SpeechMapRepository;
import gregochr.cinefilm.subtitle.drift.SpeechMapRepository.DueFile;
import jakarta.persistence.EntityManager;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.annotation.Transactional;

/**
 * The speech map table (V41) and the due query on PostgreSQL: a row round-trips (TEXT JSON, timestamp with time zone,
 * double precision), a deleted media file takes its maps, a file has one row per model, and the due files come in
 * newest-download order across editions, with a download that has no time last (PostgreSQL sorts a null first in a
 * descending order unless told otherwise).
 */
@Transactional
class SpeechMapIntegrationTest extends IntegrationTestBase {

    private static final String STRETCHES = "[{\"start_ms\":0,\"end_ms\":1500,\"vad_p\":0.9,\"p_en\":0.1,"
        + "\"no_speech_p\":0.02}]";

    @Autowired
    private SpeechMapRepository speechMaps;

    @Autowired
    private FilmRepository films;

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

    private void forcedDownload(MediaFile on, Integer hoursAgo) {
        SubtitleSidecar row = new SubtitleSidecar();
        row.setPath("download-" + counter++ + ".srt");
        row.setMediaFileId(on.getId());
        row.setModifiedAt(NOW);
        row.setUpdatedAt(NOW);
        row.setOrigin(SubtitleSidecar.Origin.OPENSUBTITLES);
        row.setOpenSubtitlesFileId(1000L + counter);
        row.setKind(SubtitleKind.FORCED);
        row.setDownloadedAt(hoursAgo == null ? null : NOW.minus(Duration.ofHours(hoursAgo)));
        sidecars.saveAndFlush(row);
    }

    private SpeechMap map(MediaFile of, long size, String model) {
        SpeechMap row = new SpeechMap();
        row.setMediaFileId(of.getId());
        row.setModel(model);
        row.setSourceSize(size);
        row.setStretches(STRETCHES);
        row.setMadeAt(Instant.parse("2026-12-08T10:15:30Z"));
        return speechMaps.saveAndFlush(row);
    }

    @Test
    void aRowRoundTripsWithEveryColumn() {
        MediaFile heat = savedFile("Heat", 4_000_000_000L);
        SpeechMap row = map(heat, 4_000_000_000L, "tiny");
        row.setVersions("{\"faster_whisper\":\"1.2.1\"}");
        row.setSettings("{\"compute_type\":\"int8\"}");
        row.setCpuSeconds(12.5);
        row.setWallSeconds(20.25);
        speechMaps.saveAndFlush(row);
        entityManager.clear();

        SpeechMap loaded = speechMaps.findByMediaFileIdAndModel(heat.getId(), "tiny").orElseThrow();

        assertThat(loaded.getSourceSize()).isEqualTo(4_000_000_000L);
        assertThat(loaded.getStretches()).isEqualTo(STRETCHES);
        assertThat(loaded.getVersions()).isEqualTo("{\"faster_whisper\":\"1.2.1\"}");
        assertThat(loaded.getSettings()).isEqualTo("{\"compute_type\":\"int8\"}");
        assertThat(loaded.getMadeAt()).isEqualTo(Instant.parse("2026-12-08T10:15:30Z"));
        assertThat(loaded.getCpuSeconds()).isEqualTo(12.5);
        assertThat(loaded.getWallSeconds()).isEqualTo(20.25);
        assertThat(speechMaps.findCurrent(heat.getId(), "tiny")).isPresent();
    }

    @Test
    void deletingTheMediaFileDeletesItsMaps() {
        MediaFile heat = savedFile("Heat", 1000L);
        MediaFile taken = savedFile("Taken", 2000L);
        map(heat, 1000L, "tiny");
        map(heat, 1000L, "small");
        map(taken, 2000L, "tiny");

        films.delete(heat.getEdition().getFilm());
        films.flush();
        entityManager.clear();

        assertThat(speechMaps.findAll()).extracting(SpeechMap::getMediaFileId).containsExactly(taken.getId());
    }

    @Test
    void aFileHasOneRowPerModel() {
        MediaFile heat = savedFile("Heat", 1000L);
        map(heat, 1000L, "tiny");
        map(heat, 1000L, "small");

        assertThatThrownBy(() -> map(heat, 1000L, "tiny")).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void theDueFilesComeNewestDownloadFirstAcrossEditionsWithAnUndatedDownloadLast() {
        MediaFile older = savedFile("Older", 100L);
        MediaFile newer = savedFile("Newer", 200L);
        MediaFile undated = savedFile("Undated", 300L);
        MediaFile mapped = savedFile("Mapped", 400L);
        MediaFile resized = savedFile("Resized", 500L);
        forcedDownload(older, 48);
        forcedDownload(newer, 2);
        forcedDownload(undated, null);
        forcedDownload(mapped, 1);
        forcedDownload(resized, 24);
        map(mapped, 400L, "tiny");
        map(resized, 499L, "tiny");
        entityManager.clear();

        assertThat(speechMaps.findDue("tiny")).containsExactly(new DueFile(newer.getId(), "Newer.mkv", 200L),
            new DueFile(resized.getId(), "Resized.mkv", 500L), new DueFile(older.getId(), "Older.mkv", 100L),
            new DueFile(undated.getId(), "Undated.mkv", 300L));
    }
}
