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
import gregochr.cinefilm.subtitle.DriftCheck;
import gregochr.cinefilm.subtitle.DriftCheckRepository;
import gregochr.cinefilm.subtitle.DriftChoice;
import gregochr.cinefilm.subtitle.SubtitleKind;
import gregochr.cinefilm.subtitle.SubtitleSidecar;
import gregochr.cinefilm.subtitle.SubtitleSidecarRepository;
import gregochr.cinefilm.subtitle.drift.DriftDirection;
import gregochr.cinefilm.subtitle.drift.SpeechMap;
import gregochr.cinefilm.subtitle.drift.SpeechMapRepository;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.annotation.Transactional;

/**
 * The drift check's migration (V42) on PostgreSQL: a result round-trips (double precision, timestamp with time zone,
 * the direction as text), a download has one result, a result goes with its download and with its map, the drift
 * columns of a download round-trip and the database refuses any {@code drift} but OFF.
 */
@Transactional
class DriftCheckIntegrationTest extends IntegrationTestBase {

    @Autowired
    private DriftCheckRepository driftChecks;

    @Autowired
    private SubtitleSidecarRepository sidecars;

    @Autowired
    private SpeechMapRepository speechMaps;

    @Autowired
    private FilmRepository films;

    @Autowired
    private EntityManager entityManager;

    private int counter;

    private MediaFile savedFile(String title) {
        Film film = film(null, title, 1995, NOW, "Crime");
        Edition edition = edition(film, null, "Theatrical Cut", 100 * MIN, null);
        MediaFile file = file(edition, title + ".mkv");
        file.setSizeBytes(1000L);
        films.saveAndFlush(film);
        return file;
    }

    private SubtitleSidecar download(MediaFile on) {
        SubtitleSidecar row = new SubtitleSidecar();
        row.setPath("download-" + counter++ + ".srt");
        row.setMediaFileId(on.getId());
        row.setModifiedAt(NOW);
        row.setUpdatedAt(NOW);
        row.setOrigin(SubtitleSidecar.Origin.OPENSUBTITLES);
        row.setOpenSubtitlesFileId(1000L + counter);
        row.setKind(SubtitleKind.FORCED);
        row.setCueCount(20);
        return sidecars.saveAndFlush(row);
    }

    private SpeechMap map(MediaFile of) {
        SpeechMap row = new SpeechMap();
        row.setMediaFileId(of.getId());
        row.setModel("tiny");
        row.setSourceSize(1000L);
        row.setStretches("[]");
        row.setMadeAt(NOW);
        return speechMaps.saveAndFlush(row);
    }

    private DriftCheck result(SubtitleSidecar of, SpeechMap on) {
        DriftCheck result = new DriftCheck();
        result.setSidecarId(of.getId());
        result.setCuesHash("W/\"0123456789abcdef\"");
        result.setPlayedK(23.976 / 25);
        result.setOffsetMs(-1_500);
        result.setSpeechMapId(on.getId());
        result.setSpeechMapSize(on.getSourceSize());
        result.setFOne(0.03);
        result.setFKhat(0.41);
        result.setKhat(DriftDirection.FAST_TO_SLOW);
        result.setFlagged(true);
        result.setMeasuredAt(NOW);
        return driftChecks.saveAndFlush(result);
    }

    @Test
    void aResultRoundTripsWithEveryColumn() {
        MediaFile heat = savedFile("Heat");
        SubtitleSidecar row = download(heat);
        SpeechMap map = map(heat);
        result(row, map);
        entityManager.clear();

        DriftCheck loaded = driftChecks.findBySidecarId(row.getId()).orElseThrow();

        assertThat(loaded.getCuesHash()).isEqualTo("W/\"0123456789abcdef\"");
        assertThat(loaded.getPlayedK()).isEqualTo(23.976 / 25);
        assertThat(loaded.getOffsetMs()).isEqualTo(-1_500);
        assertThat(loaded.getSpeechMapId()).isEqualTo(map.getId());
        assertThat(loaded.getSpeechMapSize()).isEqualTo(1000L);
        assertThat(loaded.getFOne()).isEqualTo(0.03);
        assertThat(loaded.getFKhat()).isEqualTo(0.41);
        assertThat(loaded.getKhat()).isEqualTo(DriftDirection.FAST_TO_SLOW);
        assertThat(loaded.isFlagged()).isTrue();
        assertThat(loaded.getMeasuredAt()).isEqualTo(NOW);
    }

    @Test
    void aDownloadHasOneResult() {
        MediaFile heat = savedFile("Heat");
        SubtitleSidecar row = download(heat);
        SpeechMap map = map(heat);
        result(row, map);

        assertThatThrownBy(() -> result(row, map)).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void aResultGoesWithItsDownloadAndWithItsMap() {
        MediaFile heat = savedFile("Heat");
        MediaFile taken = savedFile("Taken");
        SubtitleSidecar heatRow = download(heat);
        SubtitleSidecar takenRow = download(taken);
        result(heatRow, map(heat));
        SpeechMap takenMap = map(taken);
        result(takenRow, takenMap);

        sidecars.deleteById(heatRow.getId());
        sidecars.flush();
        entityManager.clear();
        assertThat(driftChecks.findAll()).extracting(DriftCheck::getSidecarId).containsExactly(takenRow.getId());

        speechMaps.deleteById(takenMap.getId());
        speechMaps.flush();
        entityManager.clear();
        assertThat(driftChecks.findAll()).isEmpty();
    }

    @Test
    void theDriftColumnsOfADownloadRoundTripAndTheDatabaseRefusesAnyChoiceButOff() {
        MediaFile heat = savedFile("Heat");
        SubtitleSidecar row = download(heat);
        row.setDriftK(25 / 23.976);
        row.setDriftPlayedK(23.976 / 25);
        row.setDrift(DriftChoice.OFF);
        sidecars.saveAndFlush(row);
        entityManager.clear();

        SubtitleSidecar loaded = sidecars.findById(row.getId()).orElseThrow();

        assertThat(loaded.getDriftK()).isEqualTo(25 / 23.976);
        assertThat(loaded.getDriftPlayedK()).isEqualTo(23.976 / 25);
        assertThat(loaded.getDrift()).isEqualTo(DriftChoice.OFF);
        assertThatThrownBy(() -> entityManager.createNativeQuery("update subtitle_sidecar set drift = 'ON'")
            .executeUpdate()).hasMessageContaining("subtitle_sidecar_drift_check");
    }

    @Test
    void theDriftCandidateQueryRunsOnPostgreSql() {
        MediaFile heat = savedFile("Heat");
        SubtitleSidecar flagged = download(heat);
        flagged.setDriftK(23.976 / 25);
        sidecars.saveAndFlush(flagged);

        assertThat(sidecars.findDriftCandidateIds(8)).containsExactly(flagged.getId());
    }
}
