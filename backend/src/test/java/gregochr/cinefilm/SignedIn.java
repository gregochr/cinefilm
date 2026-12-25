package gregochr.cinefilm;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.auth.Role;
import gregochr.cinefilm.auth.SignedInUser;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

/** Signs a MockMvc request in. Every test that needs a signed-in caller goes through here. */
public final class SignedIn {

    private SignedIn() {
    }

    /** A request by the signed-in owner. */
    public static RequestPostProcessor owner() {
        return as(AppUser.OWNER_ID, AppUser.OWNER_NAME, Role.OWNER);
    }

    /** A request by a signed-in viewer. */
    public static RequestPostProcessor viewer() {
        return viewer(2);
    }

    /** A request by the signed-in viewer with this id. */
    public static RequestPostProcessor viewer(long id) {
        return as(id, "viewer", Role.VIEWER);
    }

    private static RequestPostProcessor as(long id, String name, Role role) {
        return authentication(new SignedInUser(id, name, role, TestData.NOW).toAuthentication());
    }
}
