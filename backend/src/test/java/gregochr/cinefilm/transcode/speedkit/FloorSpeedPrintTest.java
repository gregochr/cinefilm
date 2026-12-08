package gregochr.cinefilm.transcode.speedkit;

import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

/**
 * Runs the floor-speed kit's command printer (docs/engineering/floor-rung-plan.md section 3). It does nothing, and is
 * skipped, unless {@code -Dfloorspeed.in=<dir of film CSVs>} is given; {@code -Dfloorspeed.out=<dir>} says where the
 * files go (default: {@code floor-speed-out} beside the input directory). Run it with
 * {@code ./mvnw test -Dtest=FloorSpeedPrintTest -Dfloorspeed.in=/Users/me/floor-speed/in
 * -Dfloorspeed.out=/Users/me/floor-speed/out} (spell the home directory out; Maven does not expand {@code ~}).
 * The printer itself is tested by {@link FloorSpeedPlansTest}.
 */
class FloorSpeedPrintTest {

    @Test
    void printsThePlansForTheFilmsInTheInputDirectory() throws IOException {
        String in = System.getProperty("floorspeed.in");
        assumeTrue(in != null && !in.isBlank(), "-Dfloorspeed.in is not set: the kit's printer is not run");
        Path input = Path.of(in);
        Path out = Path.of(System.getProperty("floorspeed.out", input.resolveSibling("floor-speed-out").toString()));
        FloorSpeedPlans.write(out, FloorSpeedPlans.readFilms(input));
    }
}
