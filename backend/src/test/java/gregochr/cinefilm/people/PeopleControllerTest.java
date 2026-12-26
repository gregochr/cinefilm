package gregochr.cinefilm.people;

import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.SignedIn;
import gregochr.cinefilm.TrustedIngress;
import gregochr.cinefilm.auth.SecurityConfig;
import gregochr.cinefilm.auth.SignInOutcome;
import gregochr.cinefilm.config.BadRequestException;
import gregochr.cinefilm.config.ConflictException;
import gregochr.cinefilm.config.NotFoundException;
import gregochr.cinefilm.people.PeopleDtos.Activities;
import gregochr.cinefilm.people.PeopleDtos.Activity;
import gregochr.cinefilm.people.PeopleDtos.NewPassword;
import gregochr.cinefilm.people.PeopleDtos.People;
import gregochr.cinefilm.people.PeopleDtos.Person;
import gregochr.cinefilm.people.PeopleDtos.SignIn;
import gregochr.cinefilm.people.PeopleDtos.SignIns;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

@WebMvcTest(PeopleController.class)
@Import(SecurityConfig.class)
@TrustedIngress
class PeopleControllerTest {

    private static final Instant MADE = Instant.parse("2024-03-30T02:00:00Z");
    private static final Person PERSON = new Person(7, "A viewer", MADE, false, null, true);
    private static final String PERSON_JSON = """
        {"id":7,"name":"A viewer","createdAt":"2024-03-30T02:00:00Z","disabled":false,"accessUntil":null,
         "signedIn":true}""";

    @Autowired
    private MockMvc mvc;

    @MockitoBean
    private PeopleService people;

    @MockitoBean
    private ActivityService activity;

    @Test
    void theListHasExactlyTheShapeThePageReads() throws Exception {
        when(people.list()).thenReturn(new People(List.of(PERSON)));

        mvc.perform(get("/api/admin/people").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(content().json("{\"people\":[" + PERSON_JSON + "]}", JsonCompareMode.STRICT));
    }

    @Test
    void creatingAnswers201WithThePasswordThatNothingMayStore() throws Exception {
        Instant until = Instant.parse("2024-06-01T00:00:00Z");
        when(people.create("A viewer", until)).thenReturn(new NewPassword(PERSON, "abcd-efgh-ijkm-npqr"));

        mvc.perform(post("/api/admin/people").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json")
                .content("{\"name\":\"A viewer\",\"accessUntil\":\"2024-06-01T00:00:00Z\"}"))
            .andExpect(status().isCreated())
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(content().json("{\"person\":" + PERSON_JSON + ",\"password\":\"abcd-efgh-ijkm-npqr\"}",
                JsonCompareMode.STRICT));
    }

    @Test
    void aResetAnswersTheNewPasswordThatNothingMayStore() throws Exception {
        when(people.resetPassword(7)).thenReturn(new NewPassword(PERSON, "abcd-efgh-ijkm-npqr"));

        mvc.perform(post("/api/admin/people/7/password").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isOk())
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(jsonPath("$.password").value("abcd-efgh-ijkm-npqr"));
    }

    @Test
    void disableAndEnableAnswerThePerson() throws Exception {
        when(people.disable(7)).thenReturn(PERSON);
        when(people.enable(7)).thenReturn(PERSON);

        mvc.perform(post("/api/admin/people/7/disable").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isOk())
            .andExpect(content().json(PERSON_JSON, JsonCompareMode.STRICT));
        mvc.perform(post("/api/admin/people/7/enable").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isOk())
            .andExpect(content().json(PERSON_JSON, JsonCompareMode.STRICT));
    }

    @Test
    void anEndOfAccessIsSetOrWithNullCleared() throws Exception {
        Instant until = Instant.parse("2024-06-01T00:00:00Z");
        when(people.setAccessUntil(7, until)).thenReturn(PERSON);
        when(people.setAccessUntil(7, null)).thenReturn(PERSON);

        mvc.perform(put("/api/admin/people/7/access-until").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"accessUntil\":\"2024-06-01T00:00:00Z\"}"))
            .andExpect(status().isOk());
        mvc.perform(put("/api/admin/people/7/access-until").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"accessUntil\":null}"))
            .andExpect(status().isOk());

        verify(people).setAccessUntil(7, until);
        verify(people).setAccessUntil(7, null);
    }

    @Test
    void deletingAnswers204() throws Exception {
        mvc.perform(delete("/api/admin/people/7").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isNoContent());

        verify(people).delete(7);
    }

    @Test
    void theServicesRefusalsKeepTheirStatusAndWords() throws Exception {
        when(people.create("owner", null)).thenThrow(new BadRequestException("That name is reserved"));
        when(people.create("A viewer", null)).thenThrow(new ConflictException("That name is taken"));
        doThrow(new NotFoundException("No such person")).when(people).delete(1);

        mvc.perform(post("/api/admin/people").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"name\":\"owner\"}"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("That name is reserved"));
        mvc.perform(post("/api/admin/people").with(SignedIn.owner()).header("X-CineFilm", "1")
                .contentType("application/json").content("{\"name\":\"A viewer\"}"))
            .andExpect(status().isConflict())
            .andExpect(jsonPath("$.error").value("That name is taken"));
        mvc.perform(delete("/api/admin/people/1").with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such person"));
    }

    @ParameterizedTest
    @CsvSource({"POST,/api/admin/people,not json", "PUT,/api/admin/people/7/access-until,{\"accessUntil\":\"June\"}",
        "POST,/api/admin/people/seven/disable,{}"})
    void aMalformedRequestIs400(String method, String path, String body) throws Exception {
        mvc.perform(MockMvcRequestBuilders.request(HttpMethod.valueOf(method), path).with(SignedIn.owner())
                .header("X-CineFilm", "1").contentType("application/json").content(body))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));

        verifyNoInteractions(people);
    }

    @Test
    void theLogsHaveTheShapeThePageReadsAndPassThePageOn() throws Exception {
        SignIns page = new SignIns(List.of(new SignIn(MADE, SignInOutcome.LOCKED_OUT, "203.0.113.9", null)), 41);
        when(people.signIns(7, 2, 5)).thenReturn(page);
        when(people.unknownSignIns(null, null)).thenReturn(page);
        String json = """
            {"events":[{"at":"2024-03-30T02:00:00Z","outcome":"LOCKED_OUT","address":"203.0.113.9","userAgent":null}],
             "total":41}""";

        mvc.perform(get("/api/admin/people/7/sign-ins?page=2&size=5").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(content().json(json, JsonCompareMode.STRICT));
        mvc.perform(get("/api/admin/people/sign-ins").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(content().json(json, JsonCompareMode.STRICT));
    }

    @Test
    void theActivityHasTheShapeThePageReads() throws Exception {
        when(activity.of(7)).thenReturn(new Activities(List.of(new Activity(3, "A film", null, "/p.jpg", "Cut",
            true, MADE, 1000, null, false, true)), 51));

        mvc.perform(get("/api/admin/people/7/activity").with(SignedIn.owner()))
            .andExpect(status().isOk())
            .andExpect(content().json("""
                {"films":[{"filmId":3,"title":"A film","year":null,"posterPath":"/p.jpg","editionName":"Cut",
                 "browsable":true,"at":"2024-03-30T02:00:00Z","positionMs":1000,"runtimeMs":null,"watched":false,
                 "played":true}],"total":51}""", JsonCompareMode.STRICT));
    }

    @Test
    void clearingPassesTheInstantOnToTheMicrosecondAndRemovesNobody() throws Exception {
        mvc.perform(delete("/api/admin/people/sign-ins?through=2024-03-30T02:00:00.123456Z")
                .with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isNoContent());

        verify(people).clearUnknownSignIns(Instant.parse("2024-03-30T02:00:00.123456Z"));
        verifyNoMoreInteractions(people);
    }

    @Test
    void clearingWithAMalformedInstantIs400() throws Exception {
        mvc.perform(delete("/api/admin/people/sign-ins?through=yesterday").with(SignedIn.owner())
                .header("X-CineFilm", "1"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));

        verifyNoInteractions(people);
    }

    @ParameterizedTest
    @CsvSource({"/api/admin/people/sign-ins", "/api/admin/people/sign-ins?through="})
    void clearingWithNoInstantReachesTheServicesRefusal(String path) throws Exception {
        doThrow(new BadRequestException("Invalid request")).when(people).clearUnknownSignIns(null);

        mvc.perform(delete(path).with(SignedIn.owner()).header("X-CineFilm", "1"))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void aPageThatIsNotANumberIs400() throws Exception {
        mvc.perform(get("/api/admin/people/sign-ins?page=two").with(SignedIn.owner()))
            .andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @ParameterizedTest
    @CsvSource({"GET,/api/admin/people/7/sign-ins", "GET,/api/admin/people/sign-ins", "GET,/api/admin/people",
        "POST,/api/admin/people", "POST,/api/admin/people/7/password",
        "POST,/api/admin/people/7/disable", "POST,/api/admin/people/7/enable",
        "PUT,/api/admin/people/7/access-until", "DELETE,/api/admin/people/7",
        "GET,/api/admin/people/7/activity", "DELETE,/api/admin/people/sign-ins"})
    void everyRouteRefusesASignedOutCallerAndAViewer(String method, String path) throws Exception {
        mvc.perform(MockMvcRequestBuilders.request(HttpMethod.valueOf(method), path).header("X-CineFilm", "1"))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error").value("Authentication required"));
        mvc.perform(MockMvcRequestBuilders.request(HttpMethod.valueOf(method), path).with(SignedIn.viewer())
                .header("X-CineFilm", "1"))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Not allowed"));

        verifyNoInteractions(people, activity);
    }

    @ParameterizedTest
    @CsvSource({"DELETE,/api/admin/people/sign-ins", "POST,/api/admin/people", "POST,/api/admin/people/7/password",
        "POST,/api/admin/people/7/disable",
        "POST,/api/admin/people/7/enable", "PUT,/api/admin/people/7/access-until", "DELETE,/api/admin/people/7"})
    void everyChangeNeedsTheCineFilmHeader(String method, String path) throws Exception {
        mvc.perform(MockMvcRequestBuilders.request(HttpMethod.valueOf(method), path).with(SignedIn.owner()))
            .andExpect(status().isForbidden())
            .andExpect(jsonPath("$.error").value("Missing X-CineFilm header"));

        verifyNoInteractions(people);
    }
}
