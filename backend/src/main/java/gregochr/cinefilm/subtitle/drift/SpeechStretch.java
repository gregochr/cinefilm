package gregochr.cinefilm.subtitle.drift;

/**
 * One stretch of a film's speech map. The field names of the kit's map JSON are {@code start_ms}, {@code end_ms},
 * {@code vad_p}, {@code p_en} and {@code no_speech_p}.
 *
 * @param startMs where the stretch starts, in ms of film time ({@code start_ms})
 * @param endMs where it ends ({@code end_ms})
 * @param vadP Silero's speech probability, null when unknown ({@code vad_p})
 * @param pEn the probability the speech is English, null when the stretch was not classified ({@code p_en})
 * @param noSpeechP the no-speech probability of the classifier, null when unknown ({@code no_speech_p})
 */
public record SpeechStretch(long startMs, long endMs, Double vadP, Double pEn, Double noSpeechP) {
}
