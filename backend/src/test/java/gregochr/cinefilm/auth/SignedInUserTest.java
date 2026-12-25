package gregochr.cinefilm.auth;

import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.TestData;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.ObjectInputStream;
import java.io.ObjectOutputStream;
import org.junit.jupiter.api.Test;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;

/** The principal a session holds. */
class SignedInUserTest {

    private static final SignedInUser VIEWER = new SignedInUser(2, "viewer", Role.VIEWER, TestData.NOW);

    @Test
    void theAuthenticationCarriesTheUsersNameAndRole() {
        Authentication authentication = VIEWER.toAuthentication();

        assertThat(authentication.isAuthenticated()).isTrue();
        assertThat(authentication.getName()).isEqualTo("viewer");
        assertThat(authentication.getPrincipal()).isEqualTo(VIEWER);
        assertThat(authentication.getAuthorities()).extracting(GrantedAuthority::getAuthority)
            .containsExactly("ROLE_VIEWER");
    }

    @Test
    void theAuthenticationSurvivesSerialisationAsASessionMayNeed() throws IOException, ClassNotFoundException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ObjectOutputStream out = new ObjectOutputStream(bytes)) {
            out.writeObject(VIEWER.toAuthentication());
        }
        try (ObjectInputStream in = new ObjectInputStream(new ByteArrayInputStream(bytes.toByteArray()))) {
            assertThat(((Authentication) in.readObject()).getPrincipal()).isEqualTo(VIEWER);
        }
    }

    @Test
    void nothingIsReadFromNoAuthentication() {
        assertThat(SignedInUser.from(null)).isEmpty();
        assertThat(SignedInUser.from(VIEWER.toAuthentication())).contains(VIEWER);
    }
}
