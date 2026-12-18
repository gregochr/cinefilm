package gregochr.cinefilm.credits;

import static gregochr.cinefilm.credits.CreditsRules.DEFAULTS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import gregochr.cinefilm.credits.CreditsFrameReader.Job;
import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The analysis steps with a faked reader job: what each step saw, and that no frame is read when none is needed. */
class CreditsAnalysisTest {

    private static final long CREDITS_AT = 450_000;
    private static final long FILM_LENGTH = 600_000;

    private static final int PEAK_UNDER_DEFAULTS = 235;

    private final Job job = mock(Job.class);

    private static List<GreyFrame> activeFrames() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            frames.add(SyntheticFrames.picture());
        }
        return frames;
    }

    private static List<TimedFrame> coarseFrames(boolean withCredits) {
        List<TimedFrame> frames = new ArrayList<>();
        for (long at = 360_000; at < FILM_LENGTH; at += 5_000) {
            frames.add(new TimedFrame(at, withCredits && at >= CREDITS_AT
                ? SyntheticFrames.crawl((int) ((at - CREDITS_AT) / 500), 3) : SyntheticFrames.picture()));
        }
        return frames;
    }

    private static List<DenseFrame> denseFrames() {
        List<DenseFrame> frames = new ArrayList<>();
        for (long at = 360_000; at < 540_000; at += 500) {
            frames.add(new DenseFrame(at, at < CREDITS_AT ? SyntheticFrames.picture()
                : SyntheticFrames.crawl((int) ((at - CREDITS_AT) / 500), 3)));
        }
        return frames;
    }

    @Test
    void aFilmWithCreditsShowsEveryStepAndTheRefinedResult() {
        when(job.activeAreaFrames()).thenReturn(activeFrames());
        when(job.coarseFrames()).thenReturn(coarseFrames(true));
        when(job.denseFrames(CREDITS_AT)).thenReturn(denseFrames());

        CreditsAnalysis.Seen seen = CreditsAnalysis.run(job, FILM_LENGTH, null, DEFAULTS);

        assertThat(seen.area()).isEqualTo(new ActiveArea(0, 0, 160, 90));
        assertThat(seen.peak()).isPositive();
        assertThat(seen.samples()).hasSize(48);
        assertThat(seen.sampleFeatures()).hasSize(48);
        assertThat(seen.samples().get(47).frameClass()).isEqualTo(FrameClass.TEXT_ON_DARK);
        assertThat(seen.sampleFeatures().get(47).frameClass(DEFAULTS)).isEqualTo(FrameClass.TEXT_ON_DARK);
        assertThat(seen.candidate().outcome()).isEqualTo(new CoarseOutcome.Candidate(CREDITS_AT));
        assertThat(seen.refine().startMs()).isEqualTo(CREDITS_AT);
        assertThat(seen.result()).isEqualTo(seen.refine().result());
        assertThat(seen.result().verdict()).isEqualTo(CreditsVerdict.FOUND);
        assertThat(seen.result().offsetMs()).isEqualTo(CREDITS_AT);
    }

    @Test
    void aFilmWithNoCreditsStopsAfterTheCoarseStepAndReadsNoDenseFrames() {
        when(job.activeAreaFrames()).thenReturn(activeFrames());
        when(job.coarseFrames()).thenReturn(coarseFrames(false));

        CreditsAnalysis.Seen seen = CreditsAnalysis.run(job, FILM_LENGTH, null, DEFAULTS);

        assertThat(seen.refine()).isNull();
        assertThat(seen.candidate().outcome()).isInstanceOf(CoarseOutcome.Rejected.class);
        assertThat(seen.result().verdict()).isEqualTo(CreditsVerdict.NOT_FOUND);
        verify(job).activeAreaFrames();
        verify(job).coarseFrames();
        verifyNoMoreInteractions(job);
    }

    @Test
    void theGivenRulesReachThePeakAndTheSampleClasses() {
        when(job.activeAreaFrames()).thenReturn(activeFrames());
        when(job.coarseFrames()).thenReturn(coarseFrames(true));

        CreditsAnalysis.Seen floor = CreditsAnalysis.run(job, FILM_LENGTH, null, DEFAULTS.with("PEAK_FLOOR", "255"));
        CreditsAnalysis.Seen noText = CreditsAnalysis.run(job, FILM_LENGTH, null,
            DEFAULTS.with("TEXT_DARK_SHARE", "1.01"));

        assertThat(CreditsAnalysis.run(job, FILM_LENGTH, null, DEFAULTS).peak()).isEqualTo(PEAK_UNDER_DEFAULTS);
        assertThat(floor.peak()).isEqualTo(255);
        assertThat(noText.samples().get(47).frameClass()).isNotEqualTo(FrameClass.TEXT_ON_DARK);
        assertThat(noText.result().verdict()).isEqualTo(CreditsVerdict.NOT_FOUND);
    }

    @Test
    void theGivenRulesReachTheRefineStep() {
        when(job.activeAreaFrames()).thenReturn(activeFrames());
        when(job.coarseFrames()).thenReturn(coarseFrames(true));
        when(job.denseFrames(CREDITS_AT)).thenReturn(denseFrames());

        CreditsAnalysis.Seen stuck = CreditsAnalysis.run(job, FILM_LENGTH, null,
            DEFAULTS.with("MOTION_MIN_FRAMES", "100000"));

        assertThat(stuck.result().verdict()).isEqualTo(CreditsVerdict.UNSURE);
        assertThat(stuck.result().reasons()).containsExactly("Text on a dark screen, but it never moves");
        assertThat(CreditsAnalysis.run(job, FILM_LENGTH, null, DEFAULTS).result().verdict())
            .isEqualTo(CreditsVerdict.FOUND);
    }

    @Test
    void aNewShapeChangesTheVerdictThroughRun() {
        List<GreyFrame> cards = new SyntheticFrames.DenseBuilder()
            .fadingCards(3, 12).add(SyntheticFrames.card(2), 300).frames();
        List<DenseFrame> dense = new ArrayList<>();
        for (int i = 0; i < 100; i++) {
            dense.add(new DenseFrame(360_000 + 500L * i, SyntheticFrames.picture()));
        }
        for (int i = 0; i < cards.size(); i++) {
            dense.add(new DenseFrame(CREDITS_AT + 500L * i, cards.get(i)));
        }
        List<TimedFrame> coarse = new ArrayList<>();
        for (long at = 360_000; at < FILM_LENGTH; at += 5_000) {
            coarse.add(new TimedFrame(at, at >= CREDITS_AT ? SyntheticFrames.card(0) : SyntheticFrames.picture()));
        }
        when(job.activeAreaFrames()).thenReturn(activeFrames());
        when(job.coarseFrames()).thenReturn(coarse);
        when(job.denseFrames(CREDITS_AT)).thenReturn(dense);

        CreditsResult plain = CreditsAnalysis.run(job, FILM_LENGTH, null, DEFAULTS).result();
        CreditsResult fade = CreditsAnalysis.run(job, FILM_LENGTH, null, DEFAULTS.with("CARD_FADE_PAIRS", "3"))
            .result();

        assertThat(plain.verdict()).isEqualTo(CreditsVerdict.UNSURE);
        assertThat(plain.reasons()).containsExactly("Text on a dark screen, but it never moves");
        assertThat(fade.verdict()).isEqualTo(CreditsVerdict.FOUND);
        assertThat(fade.offsetMs()).isEqualTo(CREDITS_AT + 6_500);
        assertThat(fade.reasons()).containsExactly("Cards of text on a dark screen change from 0:07:36");
    }
}
