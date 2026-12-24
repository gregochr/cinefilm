package gregochr.cinefilm;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;

import org.springframework.test.web.servlet.request.RequestPostProcessor;

/** Signs a MockMvc request in. Every test that needs a signed-in caller goes through here. */
public final class SignedIn {

    private SignedIn() {
    }

    /** A request by the signed-in owner. */
    public static RequestPostProcessor owner() {
        return user("owner").roles("OWNER");
    }
}
