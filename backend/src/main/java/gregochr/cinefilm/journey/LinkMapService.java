package gregochr.cinefilm.journey;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Builds the link map from every stored journey, on each request: nothing is cached, so a deleted journey is gone
 * from the next answer. The player keeps the answer in memory only (SECURITY.md rule 7).
 */
@Service
public class LinkMapService {

    private final JourneyRepository journeys;
    private final TrackPointService trackPoints;

    /** Creates the service over the journeys and the track points of each. */
    public LinkMapService(JourneyRepository journeys, TrackPointService trackPoints) {
        this.journeys = journeys;
        this.trackPoints = trackPoints;
    }

    /**
     * The map of every journey's track, the newest run first, leaving out every journey of the logger run (the same
     * {@code runStartedMs}: one file is cut into several journeys when the train unit changes) of the journey with
     * the id {@code excludeJourney}, so a replay is never matched against its own run. Null leaves none out; an id
     * that is not stored leaves none out either.
     */
    @Transactional(readOnly = true)
    public LinkMap linkMap(Long excludeJourney) {
        List<Journey> stored = journeys.findAllByOrderByRunStartedMsDescSegmentAsc();
        Long excludedRun = stored.stream().filter(journey -> journey.getId().equals(excludeJourney))
            .map(Journey::getRunStartedMs).findFirst().orElse(null);
        List<Long> kept = stored.stream().filter(journey -> !Objects.equals(journey.getRunStartedMs(), excludedRun))
            .map(Journey::getId).toList();
        Map<Long, List<TrackPoint>> points = trackPoints.pointsOfAll(kept);
        return new LinkMap(LinkStretches.build(kept.stream().map(points::get).toList()));
    }
}
