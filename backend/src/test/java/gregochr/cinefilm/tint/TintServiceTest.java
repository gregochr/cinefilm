package gregochr.cinefilm.tint;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import gregochr.cinefilm.film.FilmMatchFixed;
import gregochr.cinefilm.film.FilmRepository;
import gregochr.cinefilm.film.FilmRepository.BackdropRef;
import gregochr.cinefilm.library.ScanFinished;
import gregochr.cinefilm.plex.ArtworkResizer;
import gregochr.cinefilm.plex.ArtworkStore;
import gregochr.cinefilm.plex.PlexImportFinished;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.RejectedExecutionException;
import java.util.stream.LongStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.data.domain.Limit;

/** The tint runs: which films are asked about, what is saved, what ends a run, and that one run goes at a time. */
@ExtendWith(MockitoExtension.class)
class TintServiceTest {

    private static final Limit PAGE = Limit.of(50);
    private static final BackdropRef HEAT = new BackdropRef(1L, "/heat.jpg");
    private static final BackdropRef AMELIE = new BackdropRef(2L, "/amelie.png");
    private static final byte[] BYTES = {1};
    private static final byte[] OTHER = {2};

    @Mock
    private FilmRepository films;

    @Mock
    private BackdropFetcher fetcher;

    @Mock
    private ArtworkStore artwork;

    @Mock
    private ArtworkResizer decoder;

    @TempDir
    Path dir;

    private final List<Runnable> queued = new ArrayList<>();
    private final Logger serviceLog = (Logger) LoggerFactory.getLogger(TintService.class);
    private final ListAppender<ILoggingEvent> logged = new ListAppender<>();
    private TintService service;

    @BeforeEach
    void setUp() {
        service = service(true);
        logged.start();
        serviceLog.addAppender(logged);
    }

    @AfterEach
    void detachLog() {
        serviceLog.detachAppender(logged);
    }

    private TintService service(boolean enabled) {
        return new TintService(films, fetcher, artwork, decoder, queued::add, enabled);
    }

    private List<String> messages() {
        return logged.list.stream().map(ILoggingEvent::getFormattedMessage).toList();
    }

    private void due(BackdropRef... refs) {
        when(films.findDueForTint(0L, PAGE)).thenReturn(List.of(refs));
        if (refs.length > 0) {
            when(films.findDueForTint(refs[refs.length - 1].id(), PAGE)).thenReturn(List.of());
        }
    }

    private static BufferedImage red() {
        BufferedImage image = new BufferedImage(1, 1, BufferedImage.TYPE_INT_RGB);
        image.setRGB(0, 0, 0xff0000);
        return image;
    }

    private void fetches(BackdropRef ref, byte[] bytes) {
        when(fetcher.fetch(ref.backdropPath())).thenReturn(Optional.of(bytes));
        when(decoder.decode(bytes, ref.backdropPath())).thenReturn(Optional.of(red()));
    }

    @Test
    void theColourOfAFetchedBackdropIsSavedAgainstThePathItCameFrom() {
        due(HEAT);
        fetches(HEAT, BYTES);
        when(films.saveTint(1L, "/heat.jpg", "#301818")).thenReturn(1);

        service.run();

        verify(films).saveTint(1L, "/heat.jpg", "#301818");
        assertThat(messages()).containsExactly("Film tint finished: 1 saved, 0 changed meanwhile, 0 failed");
    }

    @Test
    void aBackdropThereWillNeverBeAnImageForIsSettledAsNeutral() {
        due(HEAT);
        when(fetcher.fetch("/heat.jpg")).thenReturn(Optional.empty());
        when(films.saveTint(1L, "/heat.jpg", "#141416")).thenReturn(1);

        service.run();

        verify(films).saveTint(1L, "/heat.jpg", "#141416");
        verifyNoInteractions(decoder);
    }

    @Test
    void anImageThatCannotBeDecodedIsSettledAsNeutral() {
        due(HEAT);
        when(fetcher.fetch("/heat.jpg")).thenReturn(Optional.of(BYTES));
        when(decoder.decode(BYTES, "/heat.jpg")).thenReturn(Optional.empty());
        when(films.saveTint(1L, "/heat.jpg", "#141416")).thenReturn(1);

        service.run();

        verify(films).saveTint(1L, "/heat.jpg", "#141416");
    }

    @Test
    void aStoredBackdropIsReadFromTheArtworkStoreNotFetched() throws IOException {
        BackdropRef stored = new BackdropRef(3L, "/api/art/abc.jpg");
        due(stored);
        Path file = Files.write(dir.resolve("abc.jpg"), OTHER);
        when(artwork.file("abc.jpg")).thenReturn(Optional.of(file));
        when(decoder.decode(OTHER, "/api/art/abc.jpg")).thenReturn(Optional.of(red()));
        when(films.saveTint(3L, "/api/art/abc.jpg", "#301818")).thenReturn(1);

        service.run();

        verify(films).saveTint(3L, "/api/art/abc.jpg", "#301818");
        verifyNoInteractions(fetcher);
    }

    @Test
    void aMissingStoredFileIsLeftUnsettledAndItsTintSavedOnceTheFileIsBack() throws IOException {
        BackdropRef gone = new BackdropRef(1L, "/api/art/gone.jpg");
        when(films.findDueForTint(0L, PAGE)).thenReturn(List.of(gone, AMELIE), List.of(gone));
        when(films.findDueForTint(2L, PAGE)).thenReturn(List.of());
        when(films.findDueForTint(1L, PAGE)).thenReturn(List.of());
        fetches(AMELIE, BYTES);
        when(films.saveTint(2L, "/amelie.png", "#301818")).thenReturn(1);
        Path file = Files.write(dir.resolve("gone.jpg"), OTHER);
        when(artwork.file("gone.jpg")).thenReturn(Optional.empty(), Optional.of(file));
        when(decoder.decode(OTHER, "/api/art/gone.jpg")).thenReturn(Optional.of(red()));
        when(films.saveTint(1L, "/api/art/gone.jpg", "#301818")).thenReturn(1);

        service.run();

        assertThat(messages()).containsExactly("Could not work out the tint of film 1",
            "Film tint finished: 1 saved, 0 changed meanwhile, 1 failed");
        verify(films).findDueForTint(0L, PAGE);
        verify(films).findDueForTint(2L, PAGE);
        verify(films).saveTint(2L, "/amelie.png", "#301818");
        verifyNoMoreInteractions(films);

        service.run();

        verify(films).saveTint(1L, "/api/art/gone.jpg", "#301818");
    }

    @Test
    void aStoredFileThatCannotBeReadIsLeftUnsettled() {
        due(new BackdropRef(3L, "/api/art/dir.jpg"));
        // A folder where the file should be: reading it is an I/O error.
        when(artwork.file("dir.jpg")).thenReturn(Optional.of(dir));

        service.run();

        verify(films).findDueForTint(0L, PAGE);
        verify(films).findDueForTint(3L, PAGE);
        verifyNoMoreInteractions(films);
        assertThat(messages()).containsExactly("Could not work out the tint of film 3",
            "Film tint finished: 0 saved, 0 changed meanwhile, 1 failed");
    }

    @Test
    void anOutageEndsTheRunAndSettlesNothing() {
        when(films.findDueForTint(0L, PAGE)).thenReturn(List.of(HEAT, AMELIE));
        when(fetcher.fetch("/heat.jpg")).thenThrow(new BackdropUnavailableException());

        service.run();

        verify(films).findDueForTint(0L, PAGE);
        verifyNoMoreInteractions(films);
        verify(fetcher).fetch("/heat.jpg");
        verifyNoMoreInteractions(fetcher);
        assertThat(messages()).containsExactly("Film tint stopped at film 1",
            "Film tint finished: 0 saved, 0 changed meanwhile, 0 failed");
    }

    @Test
    void aFilmWhoseBackdropChangedMeanwhileIsCountedAndTheRunCarriesOn() {
        due(HEAT, AMELIE);
        fetches(HEAT, BYTES);
        fetches(AMELIE, OTHER);
        when(films.saveTint(1L, "/heat.jpg", "#301818")).thenReturn(0);
        when(films.saveTint(2L, "/amelie.png", "#301818")).thenReturn(1);

        service.run();

        assertThat(messages()).containsExactly("Film tint finished: 1 saved, 1 changed meanwhile, 0 failed");
    }

    @Test
    void moreFailingFilmsThanOnePageDoNotBlockThoseAfterThem() {
        List<BackdropRef> first = LongStream.rangeClosed(1, 50)
            .mapToObj(id -> new BackdropRef(id, "/broken.jpg")).toList();
        when(films.findDueForTint(0L, PAGE)).thenReturn(first);
        when(films.findDueForTint(50L, PAGE)).thenReturn(List.of(new BackdropRef(51L, "/heat.jpg")));
        when(films.findDueForTint(51L, PAGE)).thenReturn(List.of());
        when(fetcher.fetch("/broken.jpg")).thenThrow(new IllegalStateException("403"));
        fetches(HEAT, BYTES);
        when(films.saveTint(51L, "/heat.jpg", "#301818")).thenReturn(1);

        service.run();

        verify(films).saveTint(51L, "/heat.jpg", "#301818");
        assertThat(messages()).contains("Film tint finished: 1 saved, 0 changed meanwhile, 50 failed");
    }

    @Test
    void aFailureListingTheFilmsIsLoggedWithoutItsMessage() {
        when(films.findDueForTint(0L, PAGE)).thenThrow(new IllegalStateException("secret sql"));

        service.run();

        assertThat(messages()).containsExactly("Film tint failed: IllegalStateException");
    }

    @Test
    void startUpAScanAPlexImportAndAFixMatchEachStartARun() {
        due();

        service.onStartup();
        queued.remove(0).run();
        service.onScanFinished(new ScanFinished("nightly"));
        queued.remove(0).run();
        service.onPlexImportFinished(new PlexImportFinished());
        queued.remove(0).run();
        service.onFilmMatchFixed(new FilmMatchFixed());
        queued.remove(0).run();

        verify(films, times(4)).findDueForTint(0L, PAGE);
        assertThat(service.isRunning()).isFalse();
    }

    @Test
    void aRequestDuringARunCausesExactlyOneMoreRun() {
        TintService inline = new TintService(films, fetcher, artwork, decoder, Runnable::run, true);
        List<Boolean> started = new ArrayList<>();
        when(films.findDueForTint(0L, PAGE)).thenAnswer(call -> {
            if (started.isEmpty()) {
                started.add(inline.startDue());
                started.add(inline.startDue());
            }
            return List.of();
        });

        assertThat(inline.startDue()).isTrue();

        assertThat(started).containsExactly(false, false);
        verify(films, times(2)).findDueForTint(0L, PAGE);
        assertThat(inline.isRunning()).isFalse();
    }

    @Test
    void whenTintsAreOffNothingStarts() {
        TintService off = service(false);

        off.onStartup();

        assertThat(off.startDue()).isFalse();
        assertThat(queued).isEmpty();
        verifyNoInteractions(films);
    }

    @Test
    void anExecutorThatRefusesTheRunDoesNotLeaveTheServiceStuckRunning() {
        TintService refusing = new TintService(films, fetcher, artwork, decoder, command -> {
            throw new RejectedExecutionException("full");
        }, true);

        assertThatThrownBy(refusing::startDue).isInstanceOf(RejectedExecutionException.class);
        assertThat(refusing.isRunning()).isFalse();
    }

    @Test
    void theApplicationReadyEventIsWhatStartUpListensTo() throws NoSuchMethodException {
        var listener = TintService.class.getMethod("onStartup")
            .getAnnotation(org.springframework.context.event.EventListener.class);

        assertThat(listener.value()).containsExactly(ApplicationReadyEvent.class);
    }
}
