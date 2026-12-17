package gregochr.cinefilm.credits.learn;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** The {@code --flag value} parsing the credits tools share. */
final class Flags {

    private Flags() {
    }

    /**
     * Parses {@code --flag value} pairs and bare {@code --switch} words.
     *
     * @param args the arguments
     * @param flags the flags that take a value
     * @param switches the flags that stand alone; each is given the value {@code "true"} when present
     * @param required the flags that must be present
     * @return each flag given, with its value
     * @throws IllegalArgumentException with a one-line message when a flag is missing, repeated, unknown or has no
     *     value
     */
    static Map<String, String> parse(String[] args, List<String> flags, List<String> switches,
                                     List<String> required) {
        Map<String, String> given = new HashMap<>();
        for (int i = 0; i < args.length; i++) {
            String name = args[i];
            String flag = name.startsWith("--") ? name.substring(2) : name;
            boolean isSwitch = switches.contains(flag);
            if (flag.equals(name) || !(isSwitch || flags.contains(flag))) {
                throw new IllegalArgumentException("unknown argument " + name);
            }
            if (!isSwitch && i + 1 >= args.length) {
                throw new IllegalArgumentException("flag " + name + " needs a value");
            }
            if (given.put(flag, isSwitch ? "true" : args[++i]) != null) {
                throw new IllegalArgumentException("flag " + name + " given twice");
            }
        }
        for (String name : required) {
            if (!given.containsKey(name)) {
                throw new IllegalArgumentException("missing required flag --" + name);
            }
        }
        return given;
    }

    /**
     * Media file ids separated by commas.
     *
     * @param text the {@code --only} value
     * @return the ids, in the order given
     * @throws IllegalArgumentException when a part is not a number
     */
    static List<Long> ids(String text) {
        List<Long> ids = new ArrayList<>();
        for (String part : text.split(",", -1)) {
            try {
                ids.add(Long.parseLong(part.trim()));
            } catch (NumberFormatException e) {
                throw new IllegalArgumentException("--only needs media file ids separated by commas", e);
            }
        }
        return ids;
    }
}
