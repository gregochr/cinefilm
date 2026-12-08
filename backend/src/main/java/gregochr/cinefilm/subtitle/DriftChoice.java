package gregochr.cinefilm.subtitle;

/**
 * The owner's say on a download's drift flag (docs/engineering/subtitle-drift-check-plan.md); no say is null.
 */
public enum DriftChoice {
    /** Undo: the flag is ignored, the file plays at its stated k, and no later run sets the flag again. */
    OFF
}
