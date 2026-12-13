package gregochr.cinefilm.subtitle.drift;

import java.util.List;
import java.util.Optional;
import org.springframework.stereotype.Service;

/** Reads the stored speech maps, for the drift check. */
@Service
public class SpeechMaps {

    /** The model the maps are made with. */
    public static final String MODEL = "tiny";

    private final SpeechMapRepository maps;

    /** Creates the reader. */
    public SpeechMaps(SpeechMapRepository maps) {
        this.maps = maps;
    }

    /**
     * The stretches of a media file's current map: one made from a file of the size the file has now.
     *
     * @param mediaFileId the media file
     * @return the stretches in time order, empty when the file has none (an empty list is a map of a file with no
     *     speech); absent when the file has no current map
     */
    public Optional<List<SpeechStretch>> current(Long mediaFileId) {
        return currentMap(mediaFileId).map(SpeechMaps::stretches);
    }

    /**
     * A media file's current map row, for a caller that keys a result to the map (its id and source size) before it
     * reads the stretches.
     *
     * @param mediaFileId the media file
     * @return the row, absent when the file has no current map
     */
    public Optional<SpeechMap> currentMap(Long mediaFileId) {
        return maps.findCurrent(mediaFileId, MODEL);
    }

    /**
     * The stretches of a map row.
     *
     * @param map the row
     * @return the stretches in time order
     */
    public static List<SpeechStretch> stretches(SpeechMap map) {
        return SpeechMapCodec.stretches(map.getStretches());
    }
}
