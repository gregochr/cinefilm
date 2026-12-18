package gregochr.cinefilm.credits.learn;

import gregochr.cinefilm.credits.CreditsRules;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/** The {@code --flag value} parsing the credits tools share. */
final class Flags {

    private static final String SET = "--set";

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
     * The tuning values given with {@code --set NAME=VALUE}, applied to {@link CreditsRules#DEFAULTS}.
     *
     * @param args the whole command line
     * @return the rules in force
     * @throws IllegalArgumentException when a {@code --set} has no value, is not {@code NAME=VALUE}, repeats a name,
     *     names an unknown value or gives a bad number
     */
    static CreditsRules rules(String[] args) {
        CreditsRules rules = CreditsRules.DEFAULTS;
        Set<String> seen = new TreeSet<>();
        for (int i = 0; i < args.length; i++) {
            if (!args[i].equals(SET)) {
                continue;
            }
            if (i + 1 >= args.length) {
                throw new IllegalArgumentException("flag --set needs a value");
            }
            String pair = args[++i];
            int equals = pair.indexOf('=');
            if (equals <= 0) {
                throw new IllegalArgumentException("--set needs NAME=VALUE, not '" + pair + "'");
            }
            String name = pair.substring(0, equals);
            if (!seen.add(name)) {
                throw new IllegalArgumentException("--set " + name + " given twice");
            }
            rules = rules.with(name, pair.substring(equals + 1));
        }
        return rules;
    }

    /**
     * The arguments without the {@code --set NAME=VALUE} pairs, for {@link #parse}.
     *
     * @param args the whole command line
     * @return the rest, in order
     */
    static String[] withoutSets(String[] args) {
        List<String> rest = new ArrayList<>();
        for (int i = 0; i < args.length; i++) {
            if (args[i].equals(SET)) {
                i++;
            } else {
                rest.add(args[i]);
            }
        }
        return rest.toArray(new String[0]);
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
