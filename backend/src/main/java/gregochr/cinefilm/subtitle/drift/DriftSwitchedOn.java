package gregochr.cinefilm.subtitle.drift;

import gregochr.cinefilm.subtitle.DriftMode;
import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.type.AnnotatedTypeMetadata;

/**
 * True when {@code cinefilm.subtitles.drift} reads as {@code report} or {@code auto}, by the same reading as
 * {@link DriftMode#parse}: any case, spaces ignored, and an unset or unknown value is off.
 */
public class DriftSwitchedOn implements Condition {

    @Override
    public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
        return DriftMode.parse(context.getEnvironment().getProperty("cinefilm.subtitles.drift")) != DriftMode.OFF;
    }
}
