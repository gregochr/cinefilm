package gregochr.cinefilm.playback;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.collection;
import static gregochr.cinefilm.TestData.credit;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.SignedIn;
import gregochr.cinefilm.collection.FilmCollection;
import gregochr.cinefilm.film.CreditRole;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.person.Person;
import gregochr.cinefilm.search.SearchIndexCache;
import java.time.Duration;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

/** The owner and a viewer over the same library: every route that shows or writes progress or choices. */
class TwoUsersApiTest extends ApiTestBase {

    @Autowired
    private SearchIndexCache searchIndex;

    private Long filmId;
    private Long editionId;
    private Long otherEditionId;
    private Long personId;
    private Long collectionId;
    private Long viewerId;
    private RequestPostProcessor viewer;

    @BeforeEach
    void data() {
        FilmCollection trilogy = collections.save(collection("Trilogy Collection"));
        Person star = people.save(new Person("A Star"));
        Film one = film(null, "Heat", 1995, NOW.minus(Duration.ofDays(3)));
        Edition first = edition(one, null, "Theatrical", 100 * MIN, 90 * MIN);
        file(first, "films/heat.mp4");
        Edition second = edition(one, null, "Extended", 110 * MIN, 100 * MIN);
        one.setCollection(trilogy);
        Film two = film(null, "Ran", 1985, NOW.minus(Duration.ofDays(2)));
        edition(two, null, "Theatrical", 100 * MIN, null);
        two.setCollection(trilogy);
        one = films.save(one);
        films.save(two);
        credits.save(credit(one, star, CreditRole.CAST, "Someone", 0));
        filmId = one.getId();
        editionId = first.getId();
        otherEditionId = second.getId();
        personId = star.getId();
        collectionId = trilogy.getId();
        viewerId = createViewer();
        viewer = SignedIn.viewer(viewerId);
        forgetSearchIndexes();
    }

    // A rolled-back test never commits, so the after-commit invalidation never comes: ask for it.
    private void forgetSearchIndexes() {
        searchIndex.invalidate();
    }

    private ResultActions asViewer(MockHttpServletRequestBuilder request) throws Exception {
        return mvc.perform(request.with(viewer).header("X-CineFilm", "1").contentType("application/json"));
    }

    private ResultActions viewerReads(String url, Object... vars) throws Exception {
        return asViewer(MockMvcRequestBuilders.get(url, vars)).andExpect(status().isOk());
    }

    private ResultActions ownerReads(String url, Object... vars) throws Exception {
        return mvc.perform(get(url, vars)).andExpect(status().isOk());
    }

    private void progress(long ownerMinutes, long viewerMinutes) throws Exception {
        mvc.perform(put("/api/editions/{id}/progress", editionId)
            .content("{\"positionMs\":" + ownerMinutes * MIN + "}")).andExpect(status().isOk());
        // A user named in the body counts for nothing: the session says who is asking.
        asViewer(MockMvcRequestBuilders.put("/api/editions/{id}/progress", editionId)
            .content("{\"positionMs\":" + viewerMinutes * MIN + ",\"userId\":1}")).andExpect(status().isOk());
        forgetSearchIndexes();
    }

    @Test
    void eachSeesOnlyTheirOwnProgressOnEveryPage() throws Exception {
        progress(10, 20);
        for (String url : new String[] {"/api/home", "/api/films", "/api/search-index"}) {
            ownerReads(url);
            viewerReads(url);
        }

        ownerReads("/api/home").andExpect(jsonPath("$.hero.progress.positionMs").value(10 * MIN));
        viewerReads("/api/home").andExpect(jsonPath("$.hero.progress.positionMs").value(20 * MIN));
        ownerReads("/api/films?q=Heat").andExpect(jsonPath("$.films[0].progress.positionMs").value(10 * MIN));
        viewerReads("/api/films?q=Heat").andExpect(jsonPath("$.films[0].progress.positionMs").value(20 * MIN));
        ownerReads("/api/films/{id}", filmId)
            .andExpect(jsonPath("$.editions[0].positionMs").value(10 * MIN));
        viewerReads("/api/films/{id}", filmId)
            .andExpect(jsonPath("$.editions[0].positionMs").value(20 * MIN));
        ownerReads("/api/people/{id}", personId)
            .andExpect(jsonPath("$.films[0].film.progress.positionMs").value(10 * MIN));
        viewerReads("/api/people/{id}", personId)
            .andExpect(jsonPath("$.films[0].film.progress.positionMs").value(20 * MIN));
        ownerReads("/api/collections/{id}", collectionId)
            .andExpect(jsonPath("$.parts[?(@.film.title == 'Heat')].film.progress.positionMs").value(10 * (int) MIN));
        viewerReads("/api/collections/{id}", collectionId)
            .andExpect(jsonPath("$.parts[?(@.film.title == 'Heat')].film.progress.positionMs").value(20 * (int) MIN));
        // The search index is memoised: asked for in turn, neither is ever given the other's.
        for (int round = 0; round < 2; round++) {
            ownerReads("/api/search-index").andExpect(jsonPath("$.films[0].left").value(90 * (int) MIN));
            viewerReads("/api/search-index").andExpect(jsonPath("$.films[0].left").value(80 * (int) MIN));
        }
        // The owner's settings count the owner's films in progress only.
        ownerReads("/api/admin/settings").andExpect(jsonPath("$.inProgressCount").value(1));
    }

    @Test
    void aViewerWhoHasPlayedNothingSeesNothingOfTheOwners() throws Exception {
        mvc.perform(put("/api/editions/{id}/progress", editionId).content("{\"positionMs\":600000}"))
            .andExpect(status().isOk());
        mvc.perform(post("/api/editions/{id}/watched", otherEditionId).content("{\"watched\":true}"))
            .andExpect(status().isOk());
        forgetSearchIndexes();

        viewerReads("/api/home").andExpect(jsonPath("$.continueWatchingTotal").value(0));
        viewerReads("/api/films?show=watched").andExpect(jsonPath("$.films", hasSize(0)));
        viewerReads("/api/films/{id}", filmId)
            .andExpect(jsonPath("$.watched").value(false))
            .andExpect(jsonPath("$.editions[0].positionMs").value(0))
            .andExpect(jsonPath("$.editions[1].watched").value(false));
        viewerReads("/api/search-index")
            .andExpect(jsonPath("$.films[0].left").doesNotExist())
            .andExpect(jsonPath("$.films[0].at").doesNotExist());
    }

    @Test
    void aViewersWatchedRemoveAndUndoLeaveTheOwnersAlone() throws Exception {
        progress(10, 20);

        String previous = asViewer(MockMvcRequestBuilders.post("/api/editions/{id}/watched", editionId)
            .content("{\"watched\":true}")).andExpect(status().isOk())
            .andExpect(jsonPath("$.previous.positionMs").value(20 * MIN))
            .andReturn().getResponse().getContentAsString();
        asViewer(MockMvcRequestBuilders.put("/api/editions/{id}/continue-watching", editionId)
            .content("{\"hidden\":true}")).andExpect(jsonPath("$.hidden").value(true));

        ownerReads("/api/films/{id}", filmId)
            .andExpect(jsonPath("$.editions[0].positionMs").value(10 * MIN))
            .andExpect(jsonPath("$.editions[0].watched").value(false));
        ownerReads("/api/home").andExpect(jsonPath("$.continueWatchingTotal").value(1));

        asViewer(MockMvcRequestBuilders.put("/api/editions/{id}/playback-state", editionId)
            .content(previous.substring(previous.indexOf("\"previous\":") + 11, previous.length() - 1)))
            .andExpect(jsonPath("$.positionMs").value(20 * MIN));
        ownerReads("/api/films/{id}", filmId).andExpect(jsonPath("$.editions[0].positionMs").value(10 * MIN));
        viewerReads("/api/films/{id}", filmId)
            .andExpect(jsonPath("$.editions[0].positionMs").value(20 * MIN))
            .andExpect(jsonPath("$.editions[0].watched").value(false));
    }

    @Test
    void theOwnersRemoveDoesNotHideAViewersFilm() throws Exception {
        progress(10, 20);

        mvc.perform(put("/api/editions/{id}/continue-watching", editionId).content("{\"hidden\":true}"))
            .andExpect(status().isOk());

        ownerReads("/api/home").andExpect(jsonPath("$.continueWatchingTotal").value(0));
        viewerReads("/api/home").andExpect(jsonPath("$.continueWatchingTotal").value(1));
    }

    @Test
    void choicesAreEachTheirOwnAndOnlyTheOwnerSetsTheSharedDefault() throws Exception {
        asViewer(MockMvcRequestBuilders.put("/api/films/{id}/preferences", filmId)
            .content("{\"editionId\":" + otherEditionId + ",\"quality\":\"480p\",\"subtitle\":\"off\"}"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.editionId").value(otherEditionId));

        assertThat(preferences.findById(filmId)).isEmpty();
        ownerReads("/api/films/{id}", filmId)
            .andExpect(jsonPath("$.preferences.editionId").value(editionId))
            .andExpect(jsonPath("$.preferences.quality").value("auto"))
            .andExpect(jsonPath("$.preferences.subtitle").doesNotExist());

        mvc.perform(put("/api/films/{id}/preferences", filmId)
            .content("{\"editionId\":" + editionId + ",\"quality\":\"720p\"}")).andExpect(status().isOk());

        assertThat(preferences.findById(filmId)).map(p -> p.getDefaultEditionId()).contains(editionId);
        viewerReads("/api/films/{id}", filmId)
            .andExpect(jsonPath("$.preferences.editionId").value(otherEditionId))
            .andExpect(jsonPath("$.preferences.quality").value("480p"))
            .andExpect(jsonPath("$.preferences.subtitle").value("off"));
        ownerReads("/api/films/{id}", filmId).andExpect(jsonPath("$.preferences.quality").value("720p"));
    }

    @Test
    void nothingAViewerReadsCarriesAFilesPath() throws Exception {
        progress(10, 20);

        for (String url : new String[] {"/api/home", "/api/films", "/api/films/" + filmId,
            "/api/people/" + personId, "/api/collections", "/api/collections/" + collectionId,
            "/api/search-index"}) {
            assertThat(viewerReads(url).andReturn().getResponse().getContentAsString()).as(url)
                .doesNotContain("heat.mp4");
        }
    }
}
