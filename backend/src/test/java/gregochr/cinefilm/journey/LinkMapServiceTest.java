package gregochr.cinefilm.journey;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/** Every coordinate is made up, in the middle of an ocean. */
@ExtendWith(MockitoExtension.class)
class LinkMapServiceTest {

    @Mock
    private JourneyRepository journeys;
    @Mock
    private TrackPointService trackPoints;

    private LinkMapService service;

    @BeforeEach
    void setUp() {
        service = new LinkMapService(journeys, trackPoints);
    }

    private static Journey journey(long id, long runStartedMs) {
        Journey journey = new Journey();
        journey.setId(id);
        journey.setRunStartedMs(runStartedMs);
        return journey;
    }

    private static List<TrackPoint> track(double latitude) {
        return List.of(new TrackPoint(latitude, -20.0, 0.0, 30.0, 0, PointState.GOOD),
            new TrackPoint(latitude + 0.01, -20.0, 0.0, 30.0, 20, PointState.GOOD));
    }

    @Test
    void everyJourneyBecomesATrackInTheRepositorysOrder() {
        when(journeys.findAllByOrderByRunStartedMsDescSegmentAsc()).thenReturn(List.of(journey(3, 2), journey(1, 1)));
        when(trackPoints.pointsOfAll(List.of(3L, 1L))).thenReturn(Map.of(3L, track(0.5), 1L, track(0.6)));

        LinkMap map = service.linkMap(null);

        assertThat(map.tracks()).hasSize(2);
        assertThat(map.tracks().get(0).points().get(0).latitude()).isEqualTo(0.5);
        assertThat(map.tracks().get(1).points().get(0).latitude()).isEqualTo(0.6);
    }

    @Test
    void aBadPointBecomesAStretchOnItsTrackAndOnlyThere() {
        when(journeys.findAllByOrderByRunStartedMsDescSegmentAsc()).thenReturn(List.of(journey(3, 2), journey(1, 1)));
        when(trackPoints.pointsOfAll(List.of(3L, 1L))).thenReturn(Map.of(3L, List.of(
            new TrackPoint(0.5, -20.0, 90.0, 30.0, 0, PointState.GOOD),
            new TrackPoint(0.505, -20.0, 90.0, 30.0, 10, PointState.BAD),
            new TrackPoint(0.51, -20.0, 90.0, 30.0, 20, PointState.GOOD)), 1L, track(0.6)));

        LinkMap map = service.linkMap(null);

        // 20 s between the bad point's neighbours: 20 x 1.25 + 60.
        assertThat(map.tracks().get(0).stretches()).containsExactly(new LinkMap.Stretch(10, 10, 85, 20));
        assertThat(map.tracks().get(0).points()).containsExactly(new LinkMap.Point(0.5, -20.0, 90.0, 0),
            new LinkMap.Point(0.505, -20.0, 90.0, 10), new LinkMap.Point(0.51, -20.0, 90.0, 20));
        assertThat(map.tracks().get(1).stretches()).isEmpty();
    }

    @Test
    void theExcludedJourneyIsNeverReadAndLeavesNoTrack() {
        when(journeys.findAllByOrderByRunStartedMsDescSegmentAsc()).thenReturn(List.of(journey(3, 2), journey(1, 1)));
        when(trackPoints.pointsOfAll(List.of(1L))).thenReturn(Map.of(1L, track(0.6)));

        LinkMap map = service.linkMap(3L);

        assertThat(map.tracks()).hasSize(1);
        assertThat(map.tracks().get(0).points().get(0).latitude()).isEqualTo(0.6);
        verify(trackPoints).pointsOfAll(List.of(1L));
        verifyNoMoreInteractions(trackPoints);
    }

    @Test
    void excludingOneSegmentOfARunLeavesOutEverySegmentOfThatRunAndOnlyThose() {
        // Journeys 3 and 2 are two segments of one logger run (a train unit changed); 1 is another run.
        when(journeys.findAllByOrderByRunStartedMsDescSegmentAsc())
            .thenReturn(List.of(journey(3, 2), journey(2, 2), journey(1, 1)));
        when(trackPoints.pointsOfAll(List.of(1L))).thenReturn(Map.of(1L, track(0.6)));

        LinkMap map = service.linkMap(2L);

        assertThat(map.tracks()).hasSize(1);
        assertThat(map.tracks().get(0).points().get(0).latitude()).isEqualTo(0.6);
        verify(trackPoints).pointsOfAll(List.of(1L));
        verifyNoMoreInteractions(trackPoints);
    }

    @Test
    void anExcludedIdThatIsNotStoredLeavesEveryTrackIn() {
        when(journeys.findAllByOrderByRunStartedMsDescSegmentAsc()).thenReturn(List.of(journey(1, 1)));
        when(trackPoints.pointsOfAll(List.of(1L))).thenReturn(Map.of(1L, track(0.6)));

        assertThat(service.linkMap(99L).tracks()).hasSize(1);
    }

    @Test
    void noStoredJourneyIsAnEmptyMapFromAnEmptyRead() {
        when(journeys.findAllByOrderByRunStartedMsDescSegmentAsc()).thenReturn(List.of());

        assertThat(service.linkMap(null).tracks()).isEmpty();
        verify(trackPoints).pointsOfAll(List.of());
        verifyNoMoreInteractions(trackPoints);
    }

    @Test
    void noJourneysIsAnEmptyMapAndAJourneyWithNoPositionIsLeftOut() {
        when(journeys.findAllByOrderByRunStartedMsDescSegmentAsc()).thenReturn(List.of(journey(1, 1)));
        when(trackPoints.pointsOfAll(List.of(1L))).thenReturn(Map.of(1L, List.of()));

        assertThat(service.linkMap(null).tracks()).isEmpty();
    }
}
