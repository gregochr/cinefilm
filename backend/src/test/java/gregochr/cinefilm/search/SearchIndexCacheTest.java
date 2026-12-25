package gregochr.cinefilm.search;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.auth.AppUser;
import gregochr.cinefilm.library.ScanFinished;
import gregochr.cinefilm.plex.PlexImportFinished;
import gregochr.cinefilm.search.SearchIndexDtos.CollectionEntry;
import gregochr.cinefilm.search.SearchIndexDtos.FilmEntry;
import gregochr.cinefilm.search.SearchIndexDtos.PersonEntry;
import gregochr.cinefilm.search.SearchIndexDtos.SearchIndex;
import gregochr.cinefilm.web.JsonEtag;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import tools.jackson.databind.json.JsonMapper;

@ExtendWith(MockitoExtension.class)
class SearchIndexCacheTest {

    private static final SearchIndex WARRIOR = new SearchIndex(
        List.of(new FilmEntry(1L, "Warrior", 2011, List.of("Gavin O'Connor"), "/abc.jpg", 7_380_000L,
            "2026-11-01T20:00:00Z", "warrior")),
        List.of(new CollectionEntry(4L, "Star Wars Collection", 2, 9, List.of("/a.jpg", "/b.jpg"))),
        List.of(new PersonEntry(9L, "Tom Hanks", 9, 0)));

    private static final SearchIndex EMPTY = new SearchIndex(List.of(), List.of(), List.of());

    @Mock
    private SearchIndexService service;

    private SearchIndexCache cache;

    @BeforeEach
    void setUp() {
        cache = new SearchIndexCache(service, JsonMapper.builder().build());
    }

    private String json(SearchIndexCache.Snapshot snapshot) {
        return new String(snapshot.body(), StandardCharsets.UTF_8);
    }

    @Test
    void theBodyIsTheCompactJsonWithShortKeysAndNoNulls() {
        when(service.build(AppUser.OWNER_ID)).thenReturn(WARRIOR);

        assertThat(json(cache.get(AppUser.OWNER_ID))).isEqualTo("{\"films\":[{\"id\":1,\"t\":\"Warrior\",\"y\":2011,"
            + "\"d\":[\"Gavin O'Connor\"],\"p\":\"/abc.jpg\",\"left\":7380000,\"at\":\"2026-11-01T20:00:00Z\","
            + "\"s\":\"warrior\"}],\"collections\":[{\"id\":4,\"n\":\"Star Wars Collection\",\"o\":2,\"of\":9,"
            + "\"p\":[\"/a.jpg\",\"/b.jpg\"]}],\"people\":[{\"id\":9,\"n\":\"Tom Hanks\",\"a\":9,\"d\":0}]}");
    }

    @Test
    void aFilmWithoutProgressOmitsLeftAtAndPosterRatherThanWritingNulls() {
        when(service.build(AppUser.OWNER_ID)).thenReturn(new SearchIndex(
            List.of(new FilmEntry(2L, "Heat", 1995, List.of(), null, null, null, "heat")), List.of(), List.of()));

        assertThat(json(cache.get(AppUser.OWNER_ID))).isEqualTo(
            "{\"films\":[{\"id\":2,\"t\":\"Heat\",\"y\":1995,\"d\":[],\"s\":\"heat\"}],\"collections\":[],"
                + "\"people\":[]}");
    }

    @Test
    void theEtagIsTheQuotedFirstSixteenHexCharactersOfTheSha256OfTheBody() {
        when(service.build(AppUser.OWNER_ID)).thenReturn(EMPTY);

        SearchIndexCache.Snapshot snapshot = cache.get(AppUser.OWNER_ID);

        // sha256('{"films":[],"collections":[],"people":[]}')
        assertThat(snapshot.etag()).matches("W/\"[0-9a-f]{16}\"");
        assertThat(snapshot.etag()).isEqualTo(JsonEtag.etag(snapshot.body()));
    }

    @Test
    void twoBuildsOfTheSameDataGiveTheSameEtagAndDifferentDataDoesNot() {
        when(service.build(AppUser.OWNER_ID)).thenReturn(WARRIOR, WARRIOR, EMPTY);

        String first = cache.get(AppUser.OWNER_ID).etag();
        cache.invalidate();
        String second = cache.get(AppUser.OWNER_ID).etag();
        cache.invalidate();
        String third = cache.get(AppUser.OWNER_ID).etag();

        assertThat(second).isEqualTo(first);
        assertThat(third).isNotEqualTo(first);
    }

    @Test
    void theIndexIsBuiltOnceUntilSomethingInvalidatesIt() {
        when(service.build(AppUser.OWNER_ID)).thenReturn(WARRIOR);

        SearchIndexCache.Snapshot first = cache.get(AppUser.OWNER_ID);
        SearchIndexCache.Snapshot second = cache.get(AppUser.OWNER_ID);

        assertThat(second).isSameAs(first);
        verify(service, times(1)).build(AppUser.OWNER_ID);
    }

    @Test
    void aScanFinishingDropsTheMemo() {
        when(service.build(AppUser.OWNER_ID)).thenReturn(EMPTY, WARRIOR);
        String before = cache.get(AppUser.OWNER_ID).etag();

        cache.onScanFinished(new ScanFinished("admin"));

        assertThat(cache.get(AppUser.OWNER_ID).etag()).isNotEqualTo(before);
        verify(service, times(2)).build(AppUser.OWNER_ID);
    }

    @Test
    void aPlexImportFinishingDropsTheMemo() {
        when(service.build(AppUser.OWNER_ID)).thenReturn(EMPTY, WARRIOR);
        String before = cache.get(AppUser.OWNER_ID).etag();

        cache.onPlexImportFinished(new PlexImportFinished());

        assertThat(cache.get(AppUser.OWNER_ID).etag()).isNotEqualTo(before);
        verify(service, times(2)).build(AppUser.OWNER_ID);
    }

    @Test
    void aLibraryChangeDropsTheMemo() {
        when(service.build(AppUser.OWNER_ID)).thenReturn(EMPTY, WARRIOR);
        String before = cache.get(AppUser.OWNER_ID).etag();

        cache.onLibraryChanged(new LibraryChanged());

        assertThat(cache.get(AppUser.OWNER_ID).etag()).isNotEqualTo(before);
        verify(service, times(2)).build(AppUser.OWNER_ID);
    }

    @Test
    void anInvalidationDuringABuildServesTheBytesButDoesNotKeepThem() {
        when(service.build(AppUser.OWNER_ID)).thenAnswer(call -> {
            cache.invalidate();
            return EMPTY;
        }).thenReturn(WARRIOR);

        SearchIndexCache.Snapshot stale = cache.get(AppUser.OWNER_ID);
        SearchIndexCache.Snapshot fresh = cache.get(AppUser.OWNER_ID);

        assertThat(json(stale)).startsWith("{\"films\":[],");
        assertThat(json(fresh)).contains("Warrior");
        assertThat(cache.get(AppUser.OWNER_ID)).as("the second build was kept").isSameAs(fresh);
        verify(service, times(2)).build(AppUser.OWNER_ID);
    }

    @Test
    void eachUserHasTheirOwnIndexAndAnInvalidationDropsEveryones() {
        when(service.build(1L)).thenReturn(WARRIOR, EMPTY);
        when(service.build(2L)).thenReturn(EMPTY, WARRIOR);

        SearchIndexCache.Snapshot owners = cache.get(1L);
        assertThat(json(cache.get(2L))).startsWith("{\"films\":[],");
        assertThat(cache.get(1L)).as("the owner's is still the owner's").isSameAs(owners);

        cache.invalidate();

        assertThat(json(cache.get(1L))).startsWith("{\"films\":[],");
        assertThat(json(cache.get(2L))).contains("Warrior");
    }

    @Test
    void theLeastRecentlyAskedForIndexIsDroppedPastTheCap() {
        for (long user = 1; user <= SearchIndexCache.MAX_HELD + 1; user++) {
            when(service.build(user)).thenReturn(EMPTY);
        }
        for (long user = 1; user <= SearchIndexCache.MAX_HELD; user++) {
            cache.get(user);
        }
        SearchIndexCache.Snapshot first = cache.get(1L);

        cache.get(SearchIndexCache.MAX_HELD + 1);

        assertThat(cache.get(1L)).as("asked for lately, so kept").isSameAs(first);
        cache.get(2L);
        verify(service, times(1)).build(1L);
        verify(service, times(2)).build(2L);
    }

    @Test
    void snapshotsAreEqualWhenTheirBytesAndEtagAre() {
        byte[] bytes = {1, 2, 3};
        SearchIndexCache.Snapshot snapshot = new SearchIndexCache.Snapshot(bytes, "W/\"a\"");

        assertThat(snapshot).isEqualTo(snapshot);
        assertThat(snapshot).isEqualTo(new SearchIndexCache.Snapshot(new byte[] {1, 2, 3}, "W/\"a\""));
        assertThat(snapshot.hashCode())
            .isEqualTo(new SearchIndexCache.Snapshot(new byte[] {1, 2, 3}, "W/\"a\"").hashCode());
        assertThat(snapshot).isNotEqualTo(new SearchIndexCache.Snapshot(new byte[] {1, 2, 4}, "W/\"a\""));
        assertThat(snapshot).isNotEqualTo(new SearchIndexCache.Snapshot(new byte[] {1, 2, 3}, "W/\"b\""));
        assertThat(snapshot).isNotEqualTo("not a snapshot");
        assertThat(snapshot).isNotEqualTo(null);
    }

    @Test
    void aSnapshotPrintsItsSizeAndEtagNotItsContents() {
        assertThat(new SearchIndexCache.Snapshot(new byte[] {1, 2, 3}, "W/\"a\""))
            .hasToString("Snapshot[body=3 bytes, etag=W/\"a\"]");
    }
}
