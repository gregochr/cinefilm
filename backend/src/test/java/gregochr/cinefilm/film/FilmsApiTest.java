package gregochr.cinefilm.film;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.collection;
import static gregochr.cinefilm.TestData.credit;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.file;
import static gregochr.cinefilm.TestData.film;
import static gregochr.cinefilm.TestData.state;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.collection.FilmCollection;
import gregochr.cinefilm.person.Person;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class FilmsApiTest extends ApiTestBase {

    private Film heat;
    private Film thirdMan;
    private Film alien;
    private Film chinatown;
    private Edition heatEdition;
    private FilmCollection alienCollection;

    @BeforeEach
    void data() {
        Instant now = NOW;
        Person mann = people.save(new Person("Michael Mann"));
        Person pacino = people.save(new Person("Al Pacino"));
        Person deNiro = people.save(new Person("Robert De Niro"));
        Person reed = people.save(new Person("Carol Reed"));
        Person scott = people.save(new Person("Ridley Scott"));
        alienCollection = collections.save(collection("Alien"));

        heat = film(null, "Heat", 1995, now.minus(Duration.ofDays(3)), "Crime", "Thriller");
        heat.setOverview("Thieves and a cop.");
        heat.setPosterPath("/heat.jpg");
        heat.setBackdropPath("/heat-bg.jpg");
        heat.setBackdropTint("#181830");
        heat.setBackdropTintPath("/heat-bg.jpg");
        credit(heat, mann, CreditRole.DIRECTOR, null, 0);
        credit(heat, deNiro, CreditRole.CAST, "Neil McCauley", 2);
        credit(heat, pacino, CreditRole.CAST, "Vincent Hanna", 1);
        heatEdition = edition(heat, null, "Theatrical Cut", 170 * MIN, 160 * MIN);
        file(heatEdition, "/nowhere/heat.mp4");
        save(heat);
        saveState(state(heatEdition, 64 * MIN, false, now.minusSeconds(60), null));

        thirdMan = film(null, "The Third Man", 1949, now.minus(Duration.ofDays(300)), "Thriller");
        credit(thirdMan, reed, CreditRole.DIRECTOR, null, 0);
        Edition thirdManEdition = edition(thirdMan, null, "Theatrical Cut", 104 * MIN, null);
        save(thirdMan);
        saveState(state(thirdManEdition, 0, true, now.minus(Duration.ofDays(5)), now));

        alien = film(null, "Alien", 1979, now.minus(Duration.ofDays(200)), "Sci-fi", "Horror");
        alien.setCollection(alienCollection);
        credit(alien, scott, CreditRole.DIRECTOR, null, 0);
        edition(alien, null, "Theatrical Cut", 117 * MIN, null);
        save(alien);

        chinatown = film(null, "Chinatown", 1974, now.minus(Duration.ofDays(100)), "Crime", "Mystery");
        edition(chinatown, null, "Theatrical Cut", 130 * MIN, null);
        save(chinatown);
    }

    @Test
    void listsTheWholeLibraryNewestAddedFirstWithFacets() throws Exception {
        mvc.perform(get("/api/films"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.total").value(4))
            .andExpect(jsonPath("$.films[*].title", contains("Heat", "Chinatown", "Alien", "The Third Man")))
            .andExpect(jsonPath("$.facets.genres",
                contains("Crime", "Horror", "Mystery", "Sci-fi", "Thriller")))
            .andExpect(jsonPath("$.facets.decades", contains(1940, 1970, 1990)))
            .andExpect(jsonPath("$.facets.collections").doesNotExist());
    }

    @Test
    void aSecondFilmInTheLibraryMakesTheCollectionALinkOnDetail() throws Exception {
        Film aliens = film(null, "Aliens", 1986, NOW.minus(Duration.ofDays(150)), "Sci-fi");
        aliens.setCollection(alienCollection);
        edition(aliens, null, "Theatrical Cut", 137 * MIN, null);
        save(aliens);

        mvc.perform(get("/api/films").param("sort", "title"))
            .andExpect(jsonPath("$.films[?(@.title == 'Alien')].collectionId",
                contains(alienCollection.getId().intValue())))
            .andExpect(jsonPath("$.films[?(@.title == 'Aliens')].collectionId",
                contains(alienCollection.getId().intValue())))
            .andExpect(jsonPath("$.films[?(@.title == 'Heat')].collectionId", contains(nullValue())));
        mvc.perform(get("/api/films/{id}", alien.getId()))
            .andExpect(jsonPath("$.collection.id").value(alienCollection.getId()))
            .andExpect(jsonPath("$.collection.name").value("Alien"));
    }

    @Test
    void aSecondFilmThatIsNotBrowsableDoesNotMakeACollection() throws Exception {
        Film aliens = film(null, "Aliens", 1986, NOW.minus(Duration.ofDays(150)), "Sci-fi");
        aliens.setCollection(alienCollection);
        file(edition(aliens, null, "Theatrical Cut", 137 * MIN, null), "aliens.m4v").setPresence(Presence.MISSING);
        save(aliens);

        mvc.perform(get("/api/films/{id}", alien.getId()))
            .andExpect(jsonPath("$.collection").value(nullValue()));
        mvc.perform(get("/api/films").param("q", "alien"))
            .andExpect(jsonPath("$.films[0].collectionId").value(nullValue()));
    }

    @Test
    void filmCardHasTheContractFields() throws Exception {
        mvc.perform(get("/api/films").param("q", "heat"))
            .andExpect(jsonPath("$.films[0].id").value(heat.getId()))
            .andExpect(jsonPath("$.films[0].title").value("Heat"))
            .andExpect(jsonPath("$.films[0].year").value(1995))
            .andExpect(jsonPath("$.films[0].posterPath").value("/heat.jpg"))
            .andExpect(jsonPath("$.films[0].backdropPath").doesNotExist())
            .andExpect(jsonPath("$.films[0].watched").value(false))
            .andExpect(jsonPath("$.films[0].director").value("Michael Mann"))
            .andExpect(jsonPath("$.films[0].progress.positionMs").value(64 * MIN))
            .andExpect(jsonPath("$.films[0].progress.runtimeMs").value(170 * MIN))
            .andExpect(jsonPath("$.films[0].progress.editionId").value(heatEdition.getId()))
            .andExpect(jsonPath("$.films[0].collectionId").value(nullValue()))
            .andExpect(jsonPath("$.films[0].sortTitle").value("heat"));
    }

    @Test
    void onlyTheLibraryListLeavesOutTheBackdropWhileHomeAndDetailKeepIt() throws Exception {
        mvc.perform(get("/api/home"))
            .andExpect(jsonPath("$.hero.title").value("Heat"))
            .andExpect(jsonPath("$.hero.backdropPath").value("/heat-bg.jpg"))
            .andExpect(jsonPath("$.hero.tint").value("#181830"));
        mvc.perform(get("/api/films/{id}", heat.getId()))
            .andExpect(jsonPath("$.backdropPath").value("/heat-bg.jpg"))
            .andExpect(jsonPath("$.tint").value("#181830"));
        mvc.perform(get("/api/films").param("q", "heat"))
            .andExpect(jsonPath("$.films[0].tint").doesNotExist());
    }

    @Test
    void aTintMadeFromAnOlderBackdropIsNull() throws Exception {
        heat.setBackdropPath("/heat-new.jpg");
        save(heat);

        mvc.perform(get("/api/home")).andExpect(jsonPath("$.hero.tint").value(nullValue()));
        mvc.perform(get("/api/films/{id}", heat.getId())).andExpect(jsonPath("$.tint").value(nullValue()));
    }

    @Test
    void aConditionalListAfterMarkAsWatchedIsA200ShowingTheFilmWatchedWithANewEtag() throws Exception {
        String before = mvc.perform(get("/api/films").param("q", "heat"))
            .andExpect(jsonPath("$.films[0].watched").value(false))
            .andReturn().getResponse().getHeader("ETag");
        mvc.perform(get("/api/films").param("q", "heat").header("If-None-Match", before))
            .andExpect(status().isNotModified());

        mvc.perform(post("/api/editions/{id}/watched", heatEdition.getId()).content("{\"watched\":true}"))
            .andExpect(status().isOk());

        String after = mvc.perform(get("/api/films").param("q", "heat").header("If-None-Match", before))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.films[0].watched").value(true))
            .andReturn().getResponse().getHeader("ETag");
        assertThat(after).matches("W/\"[0-9a-f]{16}\"").isNotEqualTo(before);
    }

    @Test
    void aConditionalHomeAfterRemoveFromContinueWatchingIsA200WithoutTheFilmAndWithANewEtag() throws Exception {
        String before = mvc.perform(get("/api/home"))
            .andExpect(jsonPath("$.hero.title").value("Heat"))
            .andReturn().getResponse().getHeader("ETag");
        mvc.perform(get("/api/home").header("If-None-Match", before)).andExpect(status().isNotModified());

        mvc.perform(put("/api/editions/{id}/continue-watching", heatEdition.getId()).content("{\"hidden\":true}"))
            .andExpect(status().isOk());

        String after = mvc.perform(get("/api/home").header("If-None-Match", before))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.hero").value(nullValue()))
            .andReturn().getResponse().getHeader("ETag");
        assertThat(after).matches("W/\"[0-9a-f]{16}\"").isNotEqualTo(before);
    }

    @Test
    void filmCardCarriesTheInProgressFields() throws Exception {
        mvc.perform(get("/api/films").param("q", "heat"))
            .andExpect(jsonPath("$.films[0].inProgress").value(true))
            .andExpect(jsonPath("$.films[0].lastWatchedAt").value(NOW.minusSeconds(60).toString()))
            .andExpect(jsonPath("$.films[0].hiddenFromContinueWatching").value(false));
        mvc.perform(get("/api/films").param("q", "third"))
            .andExpect(jsonPath("$.films[0].inProgress").value(false))
            .andExpect(jsonPath("$.films[0].lastWatchedAt").value(NOW.minus(Duration.ofDays(5)).toString()));
        mvc.perform(get("/api/films").param("q", "chinatown"))
            .andExpect(jsonPath("$.films[0].inProgress").value(false))
            .andExpect(jsonPath("$.films[0].lastWatchedAt").value(nullValue()))
            .andExpect(jsonPath("$.films[0].hiddenFromContinueWatching").value(false));
    }

    @Test
    void showInProgressAndSortLastWatchedFollowTheMinimumAndIncludeRemovedFilms() throws Exception {
        Film tiny = film(null, "Tiny", 2001, NOW.minus(Duration.ofDays(50)));
        Edition tinyEdition = edition(tiny, null, "Theatrical Cut", 100 * MIN, null);
        save(tiny);
        saveState(state(tinyEdition, 2 * MIN, false, NOW.minusSeconds(10), null));
        Film removed = film(null, "Removed", 2002, NOW.minus(Duration.ofDays(60)));
        Edition removedEdition = edition(removed, null, "Theatrical Cut", 100 * MIN, null);
        save(removed);
        var removedState = state(removedEdition, 30 * MIN, false, NOW.minusSeconds(120), null);
        removedState.setHiddenFromContinueWatching(true);
        saveState(removedState);

        mvc.perform(get("/api/films").param("show", "in-progress").param("sort", "last-watched"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.films[*].title", contains("Heat", "Removed")))
            .andExpect(jsonPath("$.films[1].hiddenFromContinueWatching").value(true))
            .andExpect(jsonPath("$.films[1].inProgress").value(true));
        mvc.perform(get("/api/films").param("q", "tiny"))
            .andExpect(jsonPath("$.films[0].inProgress").value(false))
            .andExpect(jsonPath("$.films[0].progress.positionMs").value(2 * MIN));
        mvc.perform(get("/api/films").param("sort", "last-watched"))
            .andExpect(jsonPath("$.films[*].title",
                contains("Tiny", "Heat", "Removed", "The Third Man", "Alien", "Chinatown")));
    }

    @Test
    void cardWithoutProgressHasNullProgressAndNullDirectorWhenUncredited() throws Exception {
        mvc.perform(get("/api/films").param("q", "chinatown"))
            .andExpect(jsonPath("$.films[0].progress").value(nullValue()))
            .andExpect(jsonPath("$.films[0].director").value(nullValue()))
            .andExpect(jsonPath("$.films[0].posterPath").value(nullValue()));
    }

    @Test
    void searchMatchesTitleActorAndDirector() throws Exception {
        mvc.perform(get("/api/films").param("q", "de niro"))
            .andExpect(jsonPath("$.total").value(1))
            .andExpect(jsonPath("$.films[0].title").value("Heat"));
        mvc.perform(get("/api/films").param("q", "SCOTT"))
            .andExpect(jsonPath("$.films[0].title").value("Alien"));
        mvc.perform(get("/api/films").param("q", "third"))
            .andExpect(jsonPath("$.films[0].title").value("The Third Man"));
        mvc.perform(get("/api/films").param("q", "zzz"))
            .andExpect(jsonPath("$.total").value(0))
            .andExpect(jsonPath("$.films", hasSize(0)))
            .andExpect(jsonPath("$.facets.genres", hasSize(5)));
    }

    @Test
    void sortsByTitleIgnoringTheYearAndAdded() throws Exception {
        mvc.perform(get("/api/films").param("sort", "title"))
            .andExpect(jsonPath("$.films[*].title", contains("Alien", "Chinatown", "Heat", "The Third Man")));
        mvc.perform(get("/api/films").param("sort", "year"))
            .andExpect(jsonPath("$.films[*].year", contains(1949, 1974, 1979, 1995)));
        mvc.perform(get("/api/films").param("sort", "added"))
            .andExpect(jsonPath("$.films[0].title").value("Heat"));
    }

    @Test
    void filtersByGenreDecadeAndShow() throws Exception {
        mvc.perform(get("/api/films").param("genre", "Crime"))
            .andExpect(jsonPath("$.films[*].title", containsInAnyOrder("Heat", "Chinatown")));
        mvc.perform(get("/api/films").param("decade", "1970"))
            .andExpect(jsonPath("$.films[*].title", containsInAnyOrder("Chinatown", "Alien")));
        // The collection filter is gone: the Collections tab replaces it, and a stray param is ignored.
        mvc.perform(get("/api/films").param("collection", String.valueOf(alienCollection.getId())))
            .andExpect(jsonPath("$.total").value(4));
        mvc.perform(get("/api/films").param("show", "watched"))
            .andExpect(jsonPath("$.films[*].title", contains("The Third Man")));
        // Heat is in progress, so it is neither unwatched nor watched.
        mvc.perform(get("/api/films").param("show", "unwatched"))
            .andExpect(jsonPath("$.films[*].title", containsInAnyOrder("Chinatown", "Alien")));
        mvc.perform(get("/api/films").param("genre", "Thriller").param("show", "in-progress"))
            .andExpect(jsonPath("$.films[*].title", contains("Heat")));
    }

    @Test
    void invalidQueryValuesAreBadRequests() throws Exception {
        mvc.perform(get("/api/films").param("sort", "popularity")).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("sort must be title, year, added, imdb, rt or last-watched"));
        mvc.perform(get("/api/films").param("show", "seen")).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("show must be all, in-progress, unwatched or watched"));
        mvc.perform(get("/api/films").param("decade", "seventies")).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }

    @Test
    void detailHasEveryContractField() throws Exception {
        mvc.perform(get("/api/films/{id}", heat.getId()))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(heat.getId()))
            .andExpect(jsonPath("$.title").value("Heat"))
            .andExpect(jsonPath("$.year").value(1995))
            .andExpect(jsonPath("$.overview").value("Thieves and a cop."))
            .andExpect(jsonPath("$.genres", contains("Crime", "Thriller")))
            .andExpect(jsonPath("$.collection").value(nullValue()))
            .andExpect(jsonPath("$.watched").value(false))
            .andExpect(jsonPath("$.progress.positionMs").value(64 * MIN))
            .andExpect(jsonPath("$.director").value("Michael Mann"))
            .andExpect(jsonPath("$.directors[0].name").value("Michael Mann"))
            .andExpect(jsonPath("$.directors[0].id").exists())
            .andExpect(jsonPath("$.directors[0].profilePath").value(nullValue()))
            .andExpect(jsonPath("$.cast[*].person.name", contains("Al Pacino", "Robert De Niro")))
            .andExpect(jsonPath("$.cast[1].character").value("Neil McCauley"))
            .andExpect(jsonPath("$.editions", hasSize(1)))
            .andExpect(jsonPath("$.editions[0].id").value(heatEdition.getId()))
            .andExpect(jsonPath("$.editions[0].name").value("Theatrical Cut"))
            .andExpect(jsonPath("$.editions[0].year").value(1995))
            .andExpect(jsonPath("$.editions[0].runtimeMs").value(170 * MIN))
            .andExpect(jsonPath("$.editions[0].note").value(nullValue()))
            .andExpect(jsonPath("$.editions[0].creditsMarkerMs").value(160 * MIN))
            .andExpect(jsonPath("$.editions[0].positionMs").value(64 * MIN))
            .andExpect(jsonPath("$.editions[0].watched").value(false))
            .andExpect(jsonPath("$.editions[0].file.videoCodec").value("HEVC"))
            .andExpect(jsonPath("$.editions[0].file.width").value(1920))
            .andExpect(jsonPath("$.editions[0].file.height").value(1080))
            .andExpect(jsonPath("$.editions[0].file.audioSummary").value("5.1"))
            .andExpect(jsonPath("$.editions[0].file.addedAt").value("2024-03-28T23:30:00Z"))
            .andExpect(jsonPath("$.editions[0].audioStreams", hasSize(2)))
            .andExpect(jsonPath("$.editions[0].audioStreams[0].id").exists())
            .andExpect(jsonPath("$.editions[0].audioStreams[0].index").value(0))
            .andExpect(jsonPath("$.editions[0].audioStreams[0].language").value("English"))
            .andExpect(jsonPath("$.editions[0].audioStreams[0].channels").value("5.1"))
            .andExpect(jsonPath("$.editions[0].audioStreams[0].codec").value("DTS"))
            .andExpect(jsonPath("$.editions[0].audioStreams[0].isDefault").value(true))
            .andExpect(jsonPath("$.editions[0].audioStreams[0].safariPlayable").value(true))
            .andExpect(jsonPath("$.editions[0].audioStreams[1].title").value("Commentary — Someone"))
            .andExpect(jsonPath("$.editions[0].subtitleStreams[0].language").value("English"))
            .andExpect(jsonPath("$.editions[0].subtitleStreams[0].forced").value(false))
            .andExpect(jsonPath("$.editions[0].subtitleStreams[0].format").value("SRT"))
            .andExpect(jsonPath("$.editions[0].qualities[*].id",
                contains("auto", "original", "480p", "360p", "352p")))
            .andExpect(jsonPath("$.editions[0].qualities[*].available",
                contains(true, true, true, true, true)))
            .andExpect(jsonPath("$.editions[0].qualities[1].bitrate").value(9_000_000))
            .andExpect(jsonPath("$.editions[0].qualities[3].premade").value(false))
            .andExpect(jsonPath("$.editions[0].qualities[4].bitrate").value(250_000))
            .andExpect(jsonPath("$.editions[0].qualities[4].premade").value(false))
            .andExpect(jsonPath("$.preferences.editionId").value(heatEdition.getId()))
            .andExpect(jsonPath("$.preferences.quality").value("auto"))
            .andExpect(jsonPath("$.preferences.audioStreamId").exists())
            .andExpect(jsonPath("$.preferences.subtitle").value(org.hamcrest.Matchers.nullValue()));
    }

    @Test
    void detailOfALoneCollectionFilmHasNoCollectionAndShowsEditionWithoutFile() throws Exception {
        mvc.perform(get("/api/films/{id}", alien.getId()))
            .andExpect(jsonPath("$.collection").value(nullValue()))
            .andExpect(jsonPath("$.editions[0].file").value(nullValue()))
            .andExpect(jsonPath("$.editions[0].audioStreams", hasSize(0)))
            .andExpect(jsonPath("$.editions[0].qualities[1].bitrate").value(nullValue()))
            .andExpect(jsonPath("$.preferences.audioStreamId").value(nullValue()));
    }

    @Test
    void detailOfAWatchedFilmIsWatched() throws Exception {
        mvc.perform(get("/api/films/{id}", thirdMan.getId()))
            .andExpect(jsonPath("$.watched").value(true))
            .andExpect(jsonPath("$.progress").value(nullValue()))
            .andExpect(jsonPath("$.editions[0].watched").value(true));
    }

    @Test
    void unknownFilmIs404() throws Exception {
        mvc.perform(get("/api/films/{id}", 999_999))
            .andExpect(status().isNotFound())
            .andExpect(jsonPath("$.error").value("No such film"));
        mvc.perform(get("/api/films/abc")).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.error").value("Invalid request"));
    }
}
