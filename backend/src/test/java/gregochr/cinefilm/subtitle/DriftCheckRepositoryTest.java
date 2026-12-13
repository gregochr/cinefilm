package gregochr.cinefilm.subtitle;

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
import gregochr.cinefilm.film.Presence;
import gregochr.cinefilm.subtitle.drift.DriftDirection;
import gregochr.cinefilm.subtitle.drift.SpeechMap;
import gregochr.cinefilm.subtitle.drift.SpeechMapRepository;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;

/**
 * V42 through Hibernate on H2: the drift result round-trips and is one row per download, it goes with its download and
 * with its map, the drift columns of a download round-trip, and the two candidate queries pick the right downloads.
 */
class DriftCheckRepositoryTest extends ApiTestBase {

    @Autowired
    private DriftCheckRepository driftChecks;

    @Autowired
    private SubtitleSidecarRepository sidecars;

    @Autowired
    private SpeechMapRepository speechMaps;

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

    private SubtitleSidecar download(MediaFile on, SubtitleSidecar.Origin origin, SubtitleKind kind, int cues) {
        SubtitleSidecar row = new SubtitleSidecar();
        row.setPath("download-" + counter++ + ".srt");
        row.setMediaFileId(on.getId());
        row.setModifiedAt(NOW);
        row.setUpdatedAt(NOW);
        row.setOrigin(origin);
        row.setOpenSubtitlesFileId(origin == SubtitleSidecar.Origin.FILE ? null : 1000L + counter);
        row.setKind(kind);
        row.setCueCount(cues);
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
        SubtitleSidecar row = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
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
        SubtitleSidecar row = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
        SpeechMap map = map(heat);
        result(row, map);

        assertThatThrownBy(() -> result(row, map)).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void aResultGoesWithItsDownloadAndWithItsMap() {
        MediaFile heat = savedFile("Heat");
        MediaFile taken = savedFile("Taken");
        SubtitleSidecar heatRow = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
        SubtitleSidecar takenRow = download(taken, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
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
    void theDriftColumnsOfADownloadRoundTrip() {
        MediaFile heat = savedFile("Heat");
        SubtitleSidecar row = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
        row.setDriftK(25 / 23.976);
        row.setDriftPlayedK(23.976 / 25);
        row.setDrift(DriftChoice.OFF);
        sidecars.saveAndFlush(row);
        entityManager.clear();

        SubtitleSidecar loaded = sidecars.findById(row.getId()).orElseThrow();

        assertThat(loaded.getDriftK()).isEqualTo(25 / 23.976);
        assertThat(loaded.getDriftPlayedK()).isEqualTo(23.976 / 25);
        assertThat(loaded.getDrift()).isEqualTo(DriftChoice.OFF);
    }

    @Test
    void aDownloadWithNoSayHasNullDriftColumns() {
        MediaFile heat = savedFile("Heat");
        SubtitleSidecar row = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
        entityManager.clear();

        SubtitleSidecar loaded = sidecars.findById(row.getId()).orElseThrow();

        assertThat(loaded.getDriftK()).isNull();
        assertThat(loaded.getDriftPlayedK()).isNull();
        assertThat(loaded.getDrift()).isNull();
    }

    @Test
    void theDriftCandidatesAreThePresentForcedOpenSubtitlesDownloadsWithEightCues() {
        MediaFile heat = savedFile("Heat");
        SubtitleSidecar eight = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 8);
        SubtitleSidecar twenty = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
        download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 7);
        download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FULL, 20);
        download(heat, SubtitleSidecar.Origin.FILE, SubtitleKind.FORCED, 20);
        SubtitleSidecar missing = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
        missing.setPresence(Presence.MISSING);
        sidecars.saveAndFlush(missing);

        assertThat(sidecars.findDriftCandidateIds(8)).containsExactly(eight.getId(), twenty.getId());
    }

    @Test
    void aDownloadWithOnlyADriftFlagIsARetimeCandidate() {
        MediaFile heat = savedFile("Heat");
        SubtitleSidecar flagged = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
        flagged.setDriftK(23.976 / 25);
        sidecars.saveAndFlush(flagged);
        SubtitleSidecar plain = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
        SubtitleSidecar stated = download(heat, SubtitleSidecar.Origin.OPENSUBTITLES, SubtitleKind.FORCED, 20);
        stated.setTimedFps(25.0);
        sidecars.saveAndFlush(stated);

        assertThat(sidecars.findRetimeCandidateIds()).containsExactly(flagged.getId(), stated.getId())
            .doesNotContain(plain.getId());
    }
}
