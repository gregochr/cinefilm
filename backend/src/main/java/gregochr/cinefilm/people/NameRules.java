package gregochr.cinefilm.people;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.config.BadRequestException;
import java.text.Normalizer;
import java.util.regex.Pattern;

/**
 * What a viewer's name may be: after trimming, 1 to {@value #MAX_LENGTH} characters of letters, digits, spaces,
 * apostrophes, full stops, hyphens and underscores, with at least one letter or digit, and not the owner's in any
 * case. That it is nobody else's, whatever the case, is the database's to say ({@link AppUser#keyOf(String)}).
 */
final class NameRules {

    static final int MAX_LENGTH = 40;

    private static final Pattern ALLOWED = Pattern.compile("[\\p{L}\\p{M}\\p{N} '\u2019._-]+");
    private static final Pattern LETTER_OR_DIGIT = Pattern.compile("[\\p{L}\\p{N}]");

    private NameRules() {
    }

    /** The name as it is stored: composed (NFC) and trimmed. A name that breaks a rule is a 400 saying which. */
    static String clean(String name) {
        String clean = name == null ? "" : Normalizer.normalize(name, Normalizer.Form.NFC).strip();
        if (clean.isEmpty()) {
            throw new BadRequestException("A name is required");
        }
        if (clean.length() > MAX_LENGTH) {
            throw new BadRequestException("A name is at most 40 characters");
        }
        if (!ALLOWED.matcher(clean).matches() || !LETTER_OR_DIGIT.matcher(clean).find()) {
            throw new BadRequestException("A name may use letters, numbers, spaces and . ' - _");
        }
        if (AppUser.OWNER_NAME.equals(AppUser.keyOf(clean))) {
            throw new BadRequestException("That name is reserved");
        }
        return clean;
    }
}
