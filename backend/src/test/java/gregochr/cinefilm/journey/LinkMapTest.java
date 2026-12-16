package gregochr.cinefilm.journey;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * The JSON the player reads ({@code frontend/src/api/linkMap.js}), through the default mapper the application
 * serialises with. Every coordinate is made up, in the middle of an ocean.
 */
class LinkMapTest {

    @Test
    void theMapIsTracksOfPointsAndStretchesWithANullCourseKeptAsNullNotLeftOut() {
        LinkMap map = new LinkMap(List.of(new LinkMap.Track(
            List.of(new LinkMap.Point(0.5, -20.0, null, 0), new LinkMap.Point(0.505, -20.25, 90.0, 40)),
            List.of(new LinkMap.Stretch(10, 30, 72.5, 10)))));

        String json = JsonMapper.builder().build().writeValueAsString(map);

        // The reader needs the course either a number or null: an absent one would drop the point.
        assertThat(json).isEqualTo("{\"tracks\":[{\"points\":["
            + "{\"latitude\":0.5,\"longitude\":-20.0,\"courseDeg\":null,\"t\":0},"
            + "{\"latitude\":0.505,\"longitude\":-20.25,\"courseDeg\":90.0,\"t\":40}],"
            + "\"stretches\":[{\"from\":10,\"to\":30,\"need\":72.5,\"durationS\":10.0}]}]}");
    }

    @Test
    void aTrackWithNoStretchHasAnEmptyListAndNoTracksIsAnEmptyList() {
        JsonMapper mapper = JsonMapper.builder().build();

        assertThat(mapper.writeValueAsString(new LinkMap(List.of(new LinkMap.Track(
            List.of(new LinkMap.Point(0.5, -20.0, 1.5, 0)), List.of())))))
            .isEqualTo("{\"tracks\":[{\"points\":[{\"latitude\":0.5,\"longitude\":-20.0,\"courseDeg\":1.5,\"t\":0}],"
                + "\"stretches\":[]}]}");
        assertThat(mapper.writeValueAsString(new LinkMap(List.of()))).isEqualTo("{\"tracks\":[]}");
    }
}
