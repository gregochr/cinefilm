package gregochr.cinefilm.journey;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

class LinkMapTest {

    @Test
    void theMapIsItsTracksAndTheirPointsAndStretchesAndNothingElse() {
        LinkMap.Track track = new LinkMap.Track(List.of(new LinkMap.Point(0.5, -20.0, null, 0)),
            List.of(new LinkMap.Stretch(10, 20, 72.5)));

        LinkMap map = new LinkMap(List.of(track));

        assertThat(map.tracks()).containsExactly(track);
        assertThat(map.tracks().get(0).points().get(0).courseDeg()).isNull();
        assertThat(map.tracks().get(0).stretches().get(0).need()).isEqualTo(72.5);
    }
}
