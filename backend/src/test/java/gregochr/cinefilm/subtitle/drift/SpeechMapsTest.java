package gregochr.cinefilm.subtitle.drift;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/** The reader of stored maps asks only for the current one and turns it into stretches. */
@ExtendWith(MockitoExtension.class)
class SpeechMapsTest {

    @Mock
    private SpeechMapRepository repository;

    @Test
    void aCurrentMapGivesItsStretches() {
        SpeechMap map = new SpeechMap();
        map.setStretches("[{\"start_ms\":1,\"end_ms\":2,\"vad_p\":0.5,\"p_en\":0.1,\"no_speech_p\":0.2}]");
        when(repository.findCurrent(7L, "tiny")).thenReturn(Optional.of(map));

        Optional<List<SpeechStretch>> stretches = new SpeechMaps(repository).current(7L);

        assertThat(stretches).contains(List.of(new SpeechStretch(1, 2, 0.5, 0.1, 0.2)));
        verify(repository).findCurrent(7L, "tiny");
        verifyNoMoreInteractions(repository);
    }

    @Test
    void noCurrentMapIsAbsentNotEmpty() {
        when(repository.findCurrent(7L, "tiny")).thenReturn(Optional.empty());

        assertThat(new SpeechMaps(repository).current(7L)).isEmpty();
    }

    @Test
    void theCurrentMapRowIsGivenWithItsIdAndSizeWithoutReadingItsStretches() {
        SpeechMap map = new SpeechMap();
        map.setId(3L);
        map.setSourceSize(4_000L);
        map.setStretches("not json");
        when(repository.findCurrent(7L, "tiny")).thenReturn(Optional.of(map));

        assertThat(new SpeechMaps(repository).currentMap(7L)).containsSame(map);
        assertThat(new SpeechMaps(repository).currentMap(8L)).isEmpty();
    }

    @Test
    void theStretchesOfARowAreItsStoredStretches() {
        SpeechMap map = new SpeechMap();
        map.setStretches("[{\"start_ms\":1,\"end_ms\":2,\"vad_p\":0.5,\"p_en\":0.1,\"no_speech_p\":0.2}]");

        assertThat(SpeechMaps.stretches(map)).containsExactly(new SpeechStretch(1, 2, 0.5, 0.1, 0.2));
    }

    @Test
    void aMapWithNoSpeechIsAnEmptyList() {
        SpeechMap map = new SpeechMap();
        map.setStretches("[]");
        when(repository.findCurrent(7L, "tiny")).thenReturn(Optional.of(map));

        assertThat(new SpeechMaps(repository).current(7L)).contains(List.of());
    }
}
