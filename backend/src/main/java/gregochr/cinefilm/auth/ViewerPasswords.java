package gregochr.cinefilm.auth;

import java.security.SecureRandom;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * A viewer's password: the server makes it, nobody chooses it. {@value #LENGTH} characters, each one of 32 (lower-case
 * letters and digits without {@code l}, {@code o}, {@code 0} and {@code 1}), so 80 bits, shown in four groups with
 * dashes. The dashes, spaces and capitals are how it is shown and typed, not part of it: {@link #canonical(String)}
 * takes them out before the password is hashed or checked, which loses none of the bits.
 */
public final class ViewerPasswords {

    static final String ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
    static final int LENGTH = 16;
    private static final int GROUP = 4;

    private static final SecureRandom RANDOM = new SecureRandom();
    // Every dash (a phone may turn a typed hyphen into another) and every kind of space.
    private static final Pattern SEPARATORS = Pattern.compile("[\\p{Pd}\\p{Z}\\s]");
    private static final Pattern GENERATED = Pattern.compile("[" + ALPHABET + "]{" + LENGTH + "}");

    private ViewerPasswords() {
    }

    /** A new password as it is shown: {@code xxxx-xxxx-xxxx-xxxx}. */
    public static String generate() {
        StringBuilder password = new StringBuilder();
        for (int i = 0; i < LENGTH; i++) {
            if (i > 0 && i % GROUP == 0) {
                password.append('-');
            }
            password.append(ALPHABET.charAt(RANDOM.nextInt(ALPHABET.length())));
        }
        return password.toString();
    }

    /**
     * What is hashed and checked. Text that is a generated password once dashes, spaces and capitals are set aside is
     * that password; anything else is left exactly as typed.
     */
    public static String canonical(String typed) {
        String bare = SEPARATORS.matcher(typed).replaceAll("").toLowerCase(Locale.ROOT);
        return GENERATED.matcher(bare).matches() ? bare : typed;
    }
}
