package gregochr.cinefilm.subtitle;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

class DriftModeTest {

    @Test
    void reportAndAutoAreReadInAnyCaseWithSpacesAroundThem() {
        assertThat(DriftMode.parse("report")).isEqualTo(DriftMode.REPORT);
        assertThat(DriftMode.parse(" Report ")).isEqualTo(DriftMode.REPORT);
        assertThat(DriftMode.parse("AUTO")).isEqualTo(DriftMode.AUTO);
    }

    @Test
    void offNullBlankAndAnythingElseAreOff() {
        assertThat(DriftMode.parse("off")).isEqualTo(DriftMode.OFF);
        assertThat(DriftMode.parse(null)).isEqualTo(DriftMode.OFF);
        assertThat(DriftMode.parse("")).isEqualTo(DriftMode.OFF);
        assertThat(DriftMode.parse("on")).isEqualTo(DriftMode.OFF);
    }

    @Test
    void applicationPropertiesShipReport() {
        new ApplicationContextRunner().withInitializer(new ConfigDataApplicationContextInitializer())
            .run(context -> assertThat(DriftMode.parse(
                context.getEnvironment().getProperty("cinefilm.subtitles.drift"))).isEqualTo(DriftMode.REPORT));
    }
}
