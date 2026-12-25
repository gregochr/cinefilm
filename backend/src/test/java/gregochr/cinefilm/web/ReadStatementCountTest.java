package gregochr.cinefilm.web;

import static gregochr.cinefilm.TestData.MIN;
import static gregochr.cinefilm.TestData.NOW;
import static gregochr.cinefilm.TestData.collection;
import static gregochr.cinefilm.TestData.credit;
import static gregochr.cinefilm.TestData.edition;
import static gregochr.cinefilm.TestData.film;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import gregochr.cinefilm.ApiTestBase;
import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.collection.FilmCollection;
import gregochr.cinefilm.film.CreditRole;
import gregochr.cinefilm.film.Edition;
import gregochr.cinefilm.film.Film;
import gregochr.cinefilm.person.Person;
import gregochr.cinefilm.playback.PlaybackState;
import gregochr.cinefilm.search.SearchIndexCache;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import java.time.Duration;
import java.util.List;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * How many statements the browse reads cost the owner. The numbers are what they were before users had their own
 * data; a change that adds a query to Home, the Library, a film page or search shows here.
 */
class ReadStatementCountTest extends ApiTestBase {

    @Autowired
    private EntityManager em;

    @Autowired
    private EntityManagerFactory factory;

    @Autowired
    private SearchIndexCache searchIndex;

    private Long filmId;

    @BeforeEach
    void data() {
        FilmCollection trilogy = collections.save(collection("Trilogy Collection"));
        Person star = people.save(new Person("A Star"));
        Film one = film(null, "One", 1995, NOW.minus(Duration.ofDays(3)));
        Edition first = edition(one, null, "Theatrical", 100 * MIN, 90 * MIN);
        one.setCollection(trilogy);
        Film two = film(null, "Two", 1997, NOW.minus(Duration.ofDays(2)));
        edition(two, null, "Theatrical", 100 * MIN, 90 * MIN);
        two.setCollection(trilogy);
        filmId = films.save(one).getId();
        films.save(two);
        credits.save(credit(one, star, CreditRole.CAST, "Someone", 0));
        PlaybackState state = new PlaybackState(AppUser.OWNER_ID, first.getId());
        state.setPositionMs(30 * MIN);
        state.setLastPlayedAt(NOW);
        states.save(state);
        em.flush();
        em.clear();
    }

    private long statements(String url, Object... vars) throws Exception {
        searchIndex.invalidate();
        em.clear();
        Statistics statistics = factory.unwrap(SessionFactory.class).getStatistics();
        statistics.setStatisticsEnabled(true);
        statistics.clear();
        mvc.perform(get(url, vars)).andExpect(status().isOk());
        long count = statistics.getPrepareStatementCount();
        statistics.setStatisticsEnabled(false);
        return count;
    }

    @Test
    void homeTheLibraryAFilmAndSearchCostWhatTheyDid() throws Exception {
        assertThat(List.of(statements("/api/home"), statements("/api/films"),
            statements("/api/films/{id}", filmId), statements("/api/search-index"))).containsExactly(7L, 7L, 13L, 8L);
    }
}
