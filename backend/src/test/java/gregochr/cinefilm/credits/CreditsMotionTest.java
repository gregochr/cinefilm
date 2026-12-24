package gregochr.cinefilm.credits;

import static gregochr.cinefilm.credits.CreditsRules.DEFAULTS;
import static org.assertj.core.api.Assertions.assertThat;

import gregochr.cinefilm.credits.CreditsMotion.Kind;
import gregochr.cinefilm.credits.SyntheticFrames.DenseBuilder;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class CreditsMotionTest {

    private static final ActiveArea WHOLE = new ActiveArea(0, 0, 160, 90);
    private static final int PEAK = 235;

    private static Kind detect(List<GreyFrame> frames) {
        return CreditsMotion.detect(frames, WHOLE, PEAK, DEFAULTS);
    }

    @Test
    void aSteadyCrawlIsACrawl() {
        assertThat(detect(new DenseBuilder().crawl(60, 3).frames())).isEqualTo(Kind.CRAWL);
    }

    @Test
    void aSlowCrawlOfOnePixelAFrameIsACrawl() {
        assertThat(detect(new DenseBuilder().crawl(60, 1).frames())).isEqualTo(Kind.CRAWL);
    }

    @Test
    void theFastestCrawlIsASixthOfTheHeightAFrame() {
        assertThat(detect(new DenseBuilder().crawl(60, 15).frames())).isEqualTo(Kind.CRAWL);
        assertThat(detect(new DenseBuilder().crawl(60, 16).frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void aCrawlAfterAShortFadeIsStillACrawl() {
        List<GreyFrame> frames = new DenseBuilder().add(SyntheticFrames.black(), 20).crawl(40, 3).frames();

        assertThat(detect(frames)).isEqualTo(Kind.CRAWL);
    }

    @Test
    void aCrawlOneStepOverTheLimitWithPhaseOneLineWidthsNowAliasesOntoAnotherLineAndIsACrawl() {
        // Known consequence of CRAWL_MATCH_MAX_ERROR 0.25: at 16 px a frame lines 12 px apart can match the line
        // below (shift 4) when neighbouring widths are close. The alternating-width crawl used above is refused.
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 60; i++) {
            frames.add(SyntheticFrames.crawlWithIrregularWidths(i, 16));
        }

        assertThat(detect(frames)).isEqualTo(Kind.CRAWL);
        assertThat(detect(new DenseBuilder().crawl(60, 16).frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void anUnsteadyCrawlIsNotACrawl() {
        assertThat(detect(SyntheticFrames.unsteadyCrawl(60, 2, 8))).isEqualTo(Kind.NONE);
    }

    @Test
    void cardsThatChangeAbruptlyAreCards() {
        assertThat(detect(new DenseBuilder().cards(5, 12).frames())).isEqualTo(Kind.CARDS);
    }

    @Test
    void oneChangeIsNotCardsAndTwoAre() {
        assertThat(detect(new DenseBuilder().cards(2, 30).frames())).isEqualTo(Kind.NONE);
        assertThat(detect(new DenseBuilder().cards(3, 20).frames())).isEqualTo(Kind.CARDS);
    }

    @Test
    void textThatNeverMovesOrChangesIsNeither() {
        assertThat(detect(new DenseBuilder().add(SyntheticFrames.card(0), 60).frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void anEpilogueCardThenPictureIsNeither() {
        List<GreyFrame> frames = new DenseBuilder().add(SyntheticFrames.card(0), 4)
            .add(SyntheticFrames.picture(), 56).frames();

        assertThat(detect(frames)).isEqualTo(Kind.NONE);
    }

    @Test
    void aStarfieldIsNeither() {
        assertThat(detect(new DenseBuilder().add(SyntheticFrames.starfield(), 60).frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void blackIsNeither() {
        assertThat(detect(new DenseBuilder().add(SyntheticFrames.black(), 60).frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void aPictureIsNeitherEvenWhenItChanges() {
        List<GreyFrame> frames = new DenseBuilder().add(SyntheticFrames.picture(), 30)
            .add(SyntheticFrames.title(), 30).frames();

        assertThat(detect(frames)).isEqualTo(Kind.NONE);
    }

    @Test
    void eightFramesAreEnoughAndSevenAreNot() {
        assertThat(detect(new DenseBuilder().crawl(8, 3).frames())).isEqualTo(Kind.CRAWL);
        assertThat(detect(new DenseBuilder().crawl(7, 3).frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void textThatRepeatsItselfDownTheFrameButNeverMovesIsNotACrawl() {
        SyntheticFrames.Canvas canvas = new SyntheticFrames.Canvas(160, 90, 0);
        for (int line = 0; line < 9; line++) {
            canvas.line(5 + 10 * line, 12, SyntheticFrames.TEXT);
        }

        assertThat(detect(new DenseBuilder().add(canvas.frame(), 60).frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void textThatAppearsOnlyAtTheBottomOfTheFrameIsNotACrawl() {
        GreyFrame low = new SyntheticFrames.Canvas(160, 90, 0).line(76, 14, SyntheticFrames.TEXT)
            .line(84, 14, SyntheticFrames.TEXT).frame();

        assertThat(detect(new DenseBuilder().add(SyntheticFrames.black(), 4).add(low, 4).frames()))
            .isEqualTo(Kind.NONE);
    }

    @Test
    void changesWithLessThanHalfTheFramesStillAreNotCards() {
        List<GreyFrame> frames = new DenseBuilder().add(SyntheticFrames.card(0), 1).add(SyntheticFrames.card(1), 2)
            .add(SyntheticFrames.card(2), 1).add(SyntheticFrames.card(3), 2).add(SyntheticFrames.card(4), 1)
            .add(SyntheticFrames.card(0), 1).frames();

        assertThat(frames).hasSize(8);
        assertThat(detect(frames)).isEqualTo(Kind.NONE);
    }

    @Test
    void changesIntoAndOutOfPictureAreNotCardChanges() {
        List<GreyFrame> frames = new DenseBuilder().add(SyntheticFrames.card(0), 12)
            .add(SyntheticFrames.picture(), 2).add(SyntheticFrames.card(1), 12).add(SyntheticFrames.picture(), 2)
            .add(SyntheticFrames.card(2), 12).frames();

        assertThat(detect(frames)).isEqualTo(Kind.NONE);
    }

    @Test
    void cardChangesAcrossBlackCutsAreCardsStartingAtTheFirstChange() {
        DenseBuilder builder = new DenseBuilder().add(SyntheticFrames.card(0), 12).add(SyntheticFrames.black(), 2)
            .add(SyntheticFrames.card(1), 12).add(SyntheticFrames.black(), 2).add(SyntheticFrames.card(2), 12);

        CreditsMotion.Motion motion = CreditsMotion.analyse(builder.frames(), WHOLE, PEAK, DEFAULTS);

        assertThat(motion.kind()).isEqualTo(Kind.CARDS);
        assertThat(motion.startIndex()).isEqualTo(14);
    }

    // ---- Phase 2b: the measured failures ----------------------------------------------------------------------

    @Test
    void aCrawlEnteringFromTheBottomIsACrawlStartingWhenTextIsAboveTheBottomBand() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 80; i++) {
            frames.add(SyntheticFrames.crawlFromBottom(i, 3));
        }

        CreditsMotion.Motion motion = CreditsMotion.analyse(frames, WHOLE, PEAK, DEFAULTS);

        // The first frames show only subtitle-like text in the bottom band, so they are not text and the crawl is
        // found later, not lost.
        assertThat(motion.kind()).isEqualTo(Kind.CRAWL);
        assertThat(motion.startIndex()).isEqualTo(13);
        assertThat(FrameFeatures.measure(frames.getFirst(), WHOLE, PEAK, DEFAULTS).frameClass(DEFAULTS))
            .isNotEqualTo(FrameClass.TEXT_ON_DARK);
        assertThat(FrameFeatures.measure(frames.get(motion.startIndex()), WHOLE, PEAK, DEFAULTS).frameClass(DEFAULTS))
            .isEqualTo(FrameClass.TEXT_ON_DARK);
    }

    @Test
    void aCrawlOfSmallNoisyTextNeedsTheRowSmoothing() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 60; i++) {
            frames.add(SyntheticFrames.noisyCrawl(i, 3, 0.9));
        }

        assertThat(detect(frames)).isEqualTo(Kind.CRAWL);
    }

    @Test
    void cardsThatFadeThroughBlackAreCardsEvenWhenTextIsAThirdOfTheFrames() {
        // One credit per card: only 24 pixels change between cards (0.0017), and 8 of 24 frames show text.
        DenseBuilder builder = new DenseBuilder();
        for (int name = 0; name < 5; name++) {
            builder.add(SyntheticFrames.creditCard(name), 8).add(SyntheticFrames.black(), 16);
        }

        assertThat(detect(builder.frames())).isEqualTo(Kind.CARDS);
    }

    /**
     * Three lines of text (108 bright pixels) with a rectangle of {@code extra} pixels (9 wide, 11 or 12 rows, the
     * last row shorter) beside them that is there for 8 frames and gone for 8, four times.
     */
    private static List<GreyFrame> cardWithABlinkingRectangle(int extra) {
        SyntheticFrames.Canvas with = new SyntheticFrames.Canvas(160, 90, 0).line(20, 3, SyntheticFrames.TEXT)
            .line(30, 3, SyntheticFrames.TEXT).line(50, 3, SyntheticFrames.TEXT);
        with.rect(100, 60, 9, extra / 9, SyntheticFrames.TEXT);
        if (extra % 9 > 0) {
            with.rect(100, 60 + extra / 9, extra % 9, 1, SyntheticFrames.TEXT);
        }
        GreyFrame without = new SyntheticFrames.Canvas(160, 90, 0).line(20, 3, SyntheticFrames.TEXT)
            .line(30, 3, SyntheticFrames.TEXT).line(50, 3, SyntheticFrames.TEXT).frame();
        DenseBuilder builder = new DenseBuilder();
        for (int i = 0; i < 4; i++) {
            builder.add(with.frame(), 8).add(without, 8);
        }
        return builder.frames();
    }

    @Test
    void aCardChangeMustReplaceMoreThanHalfOfTheLargerFramesBrightPixels() {
        // 108 pixels of text; a rectangle of 108 more is exactly half of the 216 bright pixels, which is not enough
        // (one floor of windows toggling beside a fixed floor); 109 is just over.
        assertThat(detect(cardWithABlinkingRectangle(108))).isEqualTo(Kind.NONE);
        assertThat(detect(cardWithABlinkingRectangle(109))).isEqualTo(Kind.CARDS);
    }

    private static final ActiveArea NIGHT = new ActiveArea(0, 11, 160, 68);

    @Test
    void aWindowSwitchingOnAndOffInANightSceneIsNotCards() {
        // A fourth window (36 pixels, 0.0033 of the picture) every 20 frames: above the absolute minimum, but about
        // 1.3% of the bright pixels (the lit street counts as bright too), so not a card change.
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 200; i++) {
            frames.add(SyntheticFrames.nightWithFourthWindow(i / 20 % 2 == 1));
        }

        assertThat(FrameFeatures.measure(frames.getFirst(), NIGHT, 230, DEFAULTS).frameClass(DEFAULTS))
            .isEqualTo(FrameClass.TEXT_ON_DARK);
        assertThat(CreditsMotion.analyse(frames, NIGHT, 230, DEFAULTS))
            .isEqualTo(new CreditsMotion.Motion(Kind.NONE, -1));
    }

    @Test
    void aFigureSteppingSixPixelsEveryTwentyFramesInALitWindowSceneIsNotCards() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 200; i++) {
            frames.add(SyntheticFrames.nightWithFigure(10 + 6 * (i / 20)));
        }

        assertThat(CreditsMotion.analyse(frames, NIGHT, 230, DEFAULTS))
            .isEqualTo(new CreditsMotion.Motion(Kind.NONE, -1));
    }

    @Test
    void framesWithSmallChangesInsideACardAreNotStillAndSoNotCards() {
        // Four cards of 12 frames; inside each, every other frame has a 10-pixel flicker (0.0007 of the frame): over
        // the 0.0005 still limit, under the 0.001 a change needs. No pair is still, so these are not cards.
        DenseBuilder builder = new DenseBuilder();
        for (int c = 0; c < 4; c++) {
            for (int i = 0; i < 6; i++) {
                builder.add(SyntheticFrames.card(c), 1)
                    .add(SyntheticFrames.withRect(SyntheticFrames.card(c), 150, 85, 5, 2, SyntheticFrames.TEXT), 1);
            }
        }

        assertThat(detect(builder.frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void theRowProfilesCountOnlyPixelsAboveTheWindowsPeakLimitSoStaticGreyDoesNotBreakACrawl() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 60; i++) {
            frames.add(SyntheticFrames.crawlWithGreyStripes(i, 3));
        }

        assertThat(detect(frames)).isEqualTo(Kind.CRAWL);
    }

    @Test
    void aLineLeavingAtTheTopEdgeIsACrawlBecauseTheFirstRowOfTheProfileHasItsNeighbourBelow() {
        // One line (12 blocks, 4 rows) starting at row 3 and rising a pixel a frame: after 3 frames it is cut by the
        // top edge. The smoothed profile's first row is its own count plus the row below; without that the match
        // error rises over 0.25.
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            frames.add(new SyntheticFrames.Canvas(160, 90, 0).line(3 - i, 12, SyntheticFrames.TEXT).frame());
        }

        assertThat(CreditsMotion.analyse(frames, WHOLE, PEAK, DEFAULTS))
            .isEqualTo(new CreditsMotion.Motion(Kind.CRAWL, 0));
    }

    @Test
    void aSingleFlickerWhoseMiddlePairsAreSmallIsOneEventNotTwoCardChanges() {
        // F (72 px of lights) -> F+G (90 more) -> F+G+g (15 more) -> F+g -> F: four consecutive changed pairs, two of
        // which pass the half-of-the-text guard (90 of 162 and 90 of 177) and two (15 px) do not. One event.
        DenseBuilder builder = new DenseBuilder().add(SyntheticFrames.floors(false, false), 30)
            .add(SyntheticFrames.floors(true, false), 1).add(SyntheticFrames.floors(true, true), 1)
            .add(SyntheticFrames.floors(false, true), 1).add(SyntheticFrames.floors(false, false), 30);

        assertThat(detect(builder.frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void twoSeparateFlickersAreTwoEventsAndSoCards() {
        DenseBuilder builder = new DenseBuilder().add(SyntheticFrames.floors(false, false), 30)
            .add(SyntheticFrames.floors(true, false), 1).add(SyntheticFrames.floors(true, true), 1)
            .add(SyntheticFrames.floors(false, true), 1).add(SyntheticFrames.floors(false, false), 30)
            .add(SyntheticFrames.floors(true, false), 1).add(SyntheticFrames.floors(false, false), 30);

        assertThat(detect(builder.frames())).isEqualTo(Kind.CARDS);
    }

    @Test
    void aChangeUnderTheMinimumShareIsNotACardChangeEvenWhenItIsMostOfTheLightsThatChanged() {
        // 12 pixels of lights toggle (0.00083 of the frame, under 0.001): the guard would pass (12 > half of the 12
        // bright pixels counted), so only the absolute minimum rejects it.
        DenseBuilder builder = new DenseBuilder();
        for (int i = 0; i < 4; i++) {
            builder.add(SyntheticFrames.dimTextWithLights(false), 8).add(SyntheticFrames.dimTextWithLights(true), 8);
        }

        assertThat(FrameFeatures.measure(SyntheticFrames.dimTextWithLights(false), WHOLE, PEAK, DEFAULTS)
            .frameClass(DEFAULTS))
            .isEqualTo(FrameClass.TEXT_ON_DARK);
        assertThat(FrameFeatures.measure(SyntheticFrames.dimTextWithLights(true), WHOLE, PEAK, DEFAULTS)
            .frameClass(DEFAULTS))
            .isEqualTo(FrameClass.TEXT_ON_DARK);
        assertThat(detect(builder.frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void aMergedRunStartsAtItsFirstGuardPassingPairAndCountsEvenWhenItsFirstPairFailsTheGuard() {
        // Frame 30 adds 15 px (F+g: a changed pair that fails the guard), frame 31 adds 90 (passes), frame 32 is F
        // again (passes). The run starts at 30 but its change lands at 31. A second plain flicker makes two events.
        DenseBuilder builder = new DenseBuilder().add(SyntheticFrames.floors(false, false), 30)
            .add(SyntheticFrames.floors(false, true), 1).add(SyntheticFrames.floors(true, true), 1)
            .add(SyntheticFrames.floors(false, false), 30).add(SyntheticFrames.floors(true, false), 1)
            .add(SyntheticFrames.floors(false, false), 30);

        assertThat(CreditsMotion.analyse(builder.frames(), WHOLE, PEAK, DEFAULTS))
            .isEqualTo(new CreditsMotion.Motion(Kind.CARDS, 31));
    }

    /** Lights of {@code pixels} pixels toggling every 8 frames beside dim text, four times each way. */
    private static List<GreyFrame> dimLightsToggling(int pixels) {
        DenseBuilder builder = new DenseBuilder();
        for (int i = 0; i < 4; i++) {
            builder.add(SyntheticFrames.dimTextWithDimLights(0), 8)
                .add(SyntheticFrames.dimTextWithDimLights(pixels), 8);
        }
        return builder.frames();
    }

    @Test
    void aChangeNeedsAThousandthOfThePixelsFourteenIsUnderAndFifteenIsOverWithTheGuardPassingBoth() {
        // 14 px is 0.00097 of the 14,400, 15 px is 0.00104; every changed pixel is a bright one, so the guard passes.
        assertThat(detect(dimLightsToggling(14))).isEqualTo(Kind.NONE);
        assertThat(detect(dimLightsToggling(15))).isEqualTo(Kind.CARDS);
    }

    @Test
    void aRealCardThatDiffersOnlyInOneNameIsNotCardsALateOrNothingResult() {
        // Two fixed lines and a name that changes: 24 of 108 bright pixels. The guard refuses it, which costs a
        // missed card sequence (late or nothing) and is never an early marker.
        DenseBuilder builder = new DenseBuilder();
        for (int name = 0; name < 5; name++) {
            builder.add(SyntheticFrames.creditCardWithAFixedBody(name), 8).add(SyntheticFrames.black(), 16);
        }

        assertThat(detect(builder.frames())).isEqualTo(Kind.NONE);
    }

    @Test
    void aSlowTiltOverLitWindowsIsNeither() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 80; i++) {
            frames.add(SyntheticFrames.tiltedWindows(i));
        }

        assertThat(detect(frames)).isEqualTo(Kind.NONE);
    }

    @Test
    void aStillDarkSceneWithASmallFigureMovingIsNeither() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 60; i++) {
            frames.add(SyntheticFrames.figure(40 + 2 * i % 60));
        }

        assertThat(detect(frames)).isEqualTo(Kind.NONE);
    }

    @Test
    void noFramesIsNeither() {
        assertThat(detect(List.of())).isEqualTo(Kind.NONE);
    }

    // ---- What the motion test saw ---------------------------------------------------------------------------

    private static CreditsMotion.Explained explain(List<GreyFrame> frames) {
        return CreditsMotion.explain(frames, WHOLE, PEAK, DEFAULTS);
    }

    @Test
    void explainingGivesTheSameMotionAsAnalysingOnEveryKindOfFixture() {
        List<List<GreyFrame>> fixtures = List.of(new DenseBuilder().crawl(60, 3).frames(),
            new DenseBuilder().cards(5, 12).frames(), new DenseBuilder().add(SyntheticFrames.card(0), 60).frames(),
            new DenseBuilder().add(SyntheticFrames.black(), 60).frames(),
            new DenseBuilder().add(SyntheticFrames.picture(), 30).add(SyntheticFrames.title(), 30).frames(),
            SyntheticFrames.unsteadyCrawl(60, 2, 8), new DenseBuilder().crawl(7, 3).frames(), List.of());

        for (List<GreyFrame> fixture : fixtures) {
            assertThat(explain(fixture).motion()).isEqualTo(CreditsMotion.analyse(fixture, WHOLE, PEAK, DEFAULTS));
        }
    }

    @Test
    void tooFewFramesShowNothingMeasured() {
        CreditsMotion.Explained explained = explain(new DenseBuilder().crawl(7, 3).frames());

        assertThat(explained.frameCount()).isEqualTo(7);
        assertThat(explained.classes()).isEmpty();
        assertThat(explained.mostlyText()).isFalse();
        assertThat(explained.crawl()).isNull();
        assertThat(explained.cards()).isNull();
    }

    @Test
    void aPictureShowsTheClassesButNoCrawlOrCardsTest() {
        CreditsMotion.Explained explained = explain(new DenseBuilder().add(SyntheticFrames.picture(), 20).frames());

        assertThat(explained.classes()).hasSize(20).containsOnly(FrameClass.PICTURE);
        assertThat(explained.textFrames()).isZero();
        assertThat(explained.nonPictureFrames()).isZero();
        assertThat(explained.mostlyText()).isFalse();
        assertThat(explained.crawl()).isNull();
        assertThat(explained.cards()).isNull();
    }

    @Test
    void aCrawlShowsEveryPairsShiftAndErrors() {
        CreditsMotion.Explained explained = explain(new DenseBuilder().crawl(10, 3).frames());

        assertThat(explained.textFrames()).isEqualTo(10);
        assertThat(explained.nonPictureFrames()).isEqualTo(10);
        assertThat(explained.mostlyText()).isTrue();
        CreditsMotion.Crawl crawl = explained.crawl();
        assertThat(crawl.informativePairs()).isEqualTo(9);
        assertThat(crawl.pairs()).hasSize(9);
        assertThat(crawl.movingTextPairs()).isEqualTo(9);
        assertThat(crawl.medianShift()).isEqualTo(3);
        assertThat(crawl.steadyPairs()).isEqualTo(9);
        assertThat(crawl.startIndex()).isZero();
        CreditsMotion.CrawlPair first = crawl.pairs().getFirst();
        assertThat(first.index()).isZero();
        assertThat(first.bothText()).isTrue();
        assertThat(first.shift()).isEqualTo(3);
        assertThat(first.bestShift()).isEqualTo(3);
        assertThat(first.bestError()).isLessThan(DEFAULTS.crawlMatchMaxError());
        assertThat(first.stillError()).isGreaterThan(first.bestError());
        assertThat(explained.cards()).isNull();
        assertThat(explained.motion()).isEqualTo(new CreditsMotion.Motion(Kind.CRAWL, 0));
    }

    @Test
    void anUnsteadyCrawlShowsTheMedianAndHowFewPairsAreSteady() {
        CreditsMotion.Crawl crawl = explain(SyntheticFrames.unsteadyCrawl(60, 2, 8)).crawl();

        assertThat(crawl.startIndex()).isEqualTo(-1);
        assertThat(crawl.medianShift()).isEqualTo(2);
        assertThat(crawl.movingTextPairs()).isEqualTo(59);
        assertThat(crawl.steadyPairs()).isEqualTo(30);
    }

    @Test
    void cardsShowEachTextPairsChangedPixelsAndWhichStartedAnEvent() {
        CreditsMotion.Explained explained = explain(new DenseBuilder().cards(3, 20).frames());

        assertThat(explained.crawl().startIndex()).isEqualTo(-1);
        CreditsMotion.Cards cards = explained.cards();
        assertThat(cards.changes()).isEqualTo(2);
        assertThat(cards.firstChangeIndex()).isEqualTo(20);
        assertThat(cards.startIndex()).isEqualTo(20);
        assertThat(cards.stillPairs()).isEqualTo(57);
        assertThat(cards.textPairs()).hasSize(59);
        assertThat(cards.textPairs().stream().filter(CreditsMotion.CardPair::counted).map(CreditsMotion.CardPair::to))
            .containsExactly(20, 40);
        CreditsMotion.CardPair change = cards.textPairs().get(19);
        assertThat(change.from()).isEqualTo(19);
        assertThat(change.to()).isEqualTo(20);
        assertThat(change.changed()).isTrue();
        assertThat((double) change.changedPixels())
            .isGreaterThan(DEFAULTS.cardChangeTextShare() * change.brightMax());
        assertThat(change.brightMax()).isEqualTo(576);
        assertThat(cards.textPairs().getFirst().brightMax()).isEqualTo(480);
        assertThat(cards.textPairs().getFirst().changed()).isFalse();
        assertThat(cards.textPairs().getFirst().changedPixels()).isZero();
        assertThat(explained.motion()).isEqualTo(new CreditsMotion.Motion(Kind.CARDS, 20));
    }

    @Test
    void aCrawlWhoseFirstPairJumpsFarFromTheSteadyShiftStartsAtTheFirstSteadyPair() {
        List<GreyFrame> frames = new ArrayList<>();
        int position = 0;
        for (int i = 0; i < 40; i++) {
            frames.add(SyntheticFrames.crawl(position, 1));
            position += i == 0 ? 5 : 2;
        }

        CreditsMotion.Crawl crawl = explain(frames).crawl();

        assertThat(crawl.pairs().getFirst().shift()).isEqualTo(5);
        assertThat(crawl.medianShift()).isEqualTo(2);
        assertThat(crawl.startIndex()).isEqualTo(1);
    }

    @Test
    void oneChangeShowsTheEventButNoCardsStart() {
        CreditsMotion.Cards cards = explain(new DenseBuilder().cards(2, 30).frames()).cards();

        assertThat(cards.changes()).isEqualTo(1);
        assertThat(cards.firstChangeIndex()).isEqualTo(30);
        assertThat(cards.startIndex()).isEqualTo(-1);
    }

    @Test
    void theGivenRulesReachTheFrameClassesAndTheCrawlAndCardTests() {
        List<GreyFrame> crawl = new DenseBuilder().crawl(60, 3).frames();
        List<GreyFrame> cards = new DenseBuilder().cards(5, 12).frames();

        assertThat(CreditsMotion.analyse(crawl, WHOLE, PEAK, DEFAULTS).kind()).isEqualTo(Kind.CRAWL);
        assertThat(CreditsMotion.analyse(crawl, WHOLE, PEAK, DEFAULTS.with("MOTION_MIN_FRAMES", "61")).kind())
            .isEqualTo(Kind.NONE);
        assertThat(CreditsMotion.explain(crawl, WHOLE, PEAK, DEFAULTS.with("TEXT_DARK_SHARE", "1.01"))
            .classes()).doesNotContain(FrameClass.TEXT_ON_DARK);
        assertThat(CreditsMotion.analyse(crawl, WHOLE, PEAK, DEFAULTS.with("TEXT_DARK_SHARE", "1.01")).kind())
            .isEqualTo(Kind.NONE);
        assertThat(CreditsMotion.analyse(crawl, WHOLE, PEAK, DEFAULTS.with("CRAWL_STEADY_SHARE", "1.01")).kind())
            .isEqualTo(Kind.NONE);
        assertThat(CreditsMotion.analyse(cards, WHOLE, PEAK, DEFAULTS).kind()).isEqualTo(Kind.CARDS);
        assertThat(CreditsMotion.analyse(cards, WHOLE, PEAK, DEFAULTS.with("CARD_MIN_CHANGES", "100")).kind())
            .isEqualTo(Kind.NONE);
    }

    @Test
    void theGivenCrawlMatchErrorAndBrightFractionReachTheCrawlTest() {
        List<GreyFrame> crawl = new DenseBuilder().crawl(60, 3).frames();

        assertThat(CreditsMotion.analyse(crawl, WHOLE, PEAK, DEFAULTS.with("CRAWL_MATCH_MAX_ERROR", "0")).kind())
            .isEqualTo(Kind.NONE);
        assertThat(CreditsMotion.analyse(crawl, WHOLE, PEAK, DEFAULTS.with("BRIGHT_FRACTION", "5")).kind())
            .isEqualTo(Kind.NONE);
        assertThat(CreditsMotion.analyse(crawl, WHOLE, PEAK, DEFAULTS).kind()).isEqualTo(Kind.CRAWL);
    }

    private static CreditsRules with(String name, String value) {
        return DEFAULTS.with(name, value);
    }

    private static List<GreyFrame> dimCrawl() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 60; i++) {
            frames.add(SyntheticFrames.crawl(i, 3, 120));
        }
        return frames;
    }

    private static List<GreyFrame> aliasingCrawl() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 40; i++) {
            frames.add(SyntheticFrames.aliasingCrawl(i));
        }
        return frames;
    }

    @Test
    void aCrawlAlternatingFiveAndSevenPixelsIsNotSteadyAtOnePixelButIsAtTwo() {
        List<GreyFrame> frames = SyntheticFrames.unsteadyCrawl(60, 5, 7);

        assertThat(CreditsMotion.analyse(frames, WHOLE, PEAK, DEFAULTS))
            .isEqualTo(new CreditsMotion.Motion(Kind.NONE, -1));
        assertThat(CreditsMotion.analyse(frames, WHOLE, PEAK, with("CRAWL_STEADY_TOLERANCE_PX", "2")))
            .isEqualTo(new CreditsMotion.Motion(Kind.CRAWL, 0));
        assertThat(CreditsMotion.explain(frames, WHOLE, PEAK, DEFAULTS).crawl().steadyPairs()).isEqualTo(30);
        assertThat(CreditsMotion.explain(frames, WHOLE, PEAK, with("CRAWL_STEADY_TOLERANCE_PX", "2")).crawl()
            .steadyPairs()).isEqualTo(59);
    }

    @Test
    void atATwoPixelToleranceAShiftOneOrTwoPixelsFromTheMedianIsSteadyAndThreeIsNot() {
        CreditsRules tolerance = with("CRAWL_STEADY_TOLERANCE_PX", "2");

        CreditsMotion.Explained one = CreditsMotion.explain(SyntheticFrames.unsteadyCrawl(60, 5, 6), WHOLE, PEAK,
            tolerance);
        CreditsMotion.Explained two = CreditsMotion.explain(SyntheticFrames.unsteadyCrawl(60, 5, 7), WHOLE, PEAK,
            tolerance);
        CreditsMotion.Explained three = CreditsMotion.explain(SyntheticFrames.unsteadyCrawl(60, 5, 8), WHOLE, PEAK,
            tolerance);

        assertThat(one.crawl().medianShift()).isEqualTo(5);
        assertThat(one.crawl().steadyPairs()).isEqualTo(59);
        assertThat(one.motion()).isEqualTo(new CreditsMotion.Motion(Kind.CRAWL, 0));
        assertThat(two.crawl().medianShift()).isEqualTo(5);
        assertThat(two.crawl().steadyPairs()).isEqualTo(59);
        assertThat(two.motion()).isEqualTo(new CreditsMotion.Motion(Kind.CRAWL, 0));
        assertThat(three.crawl().medianShift()).isEqualTo(5);
        assertThat(three.crawl().steadyPairs()).isEqualTo(30);
        assertThat(three.motion()).isEqualTo(new CreditsMotion.Motion(Kind.NONE, -1));
    }

    @Test
    void aCrawlWhoseLinesMatchTheLineTwelveRowsDownIsTakenForAFiveTimesFasterOneUnlessAliasGuarded() {
        List<GreyFrame> frames = aliasingCrawl();

        CreditsMotion.Explained plain = CreditsMotion.explain(frames, WHOLE, PEAK, DEFAULTS);
        CreditsMotion.Explained guarded = CreditsMotion.explain(frames, WHOLE, PEAK, with("CRAWL_ALIAS_GUARD", "0.1"));

        assertThat(plain.crawl().medianShift()).isEqualTo(15);
        assertThat(plain.crawl().pairs()).hasSize(39).allMatch(pair -> pair.shift() == 15);
        assertThat(guarded.crawl().medianShift()).isEqualTo(3);
        assertThat(guarded.crawl().pairs()).hasSize(39).allMatch(pair -> pair.shift() == 3);
        assertThat(guarded.motion()).isEqualTo(new CreditsMotion.Motion(Kind.CRAWL, 0));
    }

    @Test
    void aDimCrawlInAWindowWithABrighterPeakIsMissedAgainstThePeakAndFoundAgainstItsOwnTextLimit() {
        List<GreyFrame> frames = dimCrawl();

        assertThat(CreditsMotion.analyse(frames, WHOLE, 230, DEFAULTS))
            .isEqualTo(new CreditsMotion.Motion(Kind.NONE, -1));
        assertThat(CreditsMotion.analyse(frames, WHOLE, 230, with("MOTION_FRAME_TEXT_LIMIT", "1")))
            .isEqualTo(new CreditsMotion.Motion(Kind.CRAWL, 0));
    }

    @Test
    void cardsThatFadeOverThreeFramesAreMissedPairByPairAndFoundAcrossThreeFrames() {
        List<GreyFrame> frames = new DenseBuilder().fadingCards(3, 12).frames();

        assertThat(CreditsMotion.analyse(frames, WHOLE, PEAK, DEFAULTS))
            .isEqualTo(new CreditsMotion.Motion(Kind.NONE, -1));
        assertThat(CreditsMotion.analyse(frames, WHOLE, PEAK, with("CARD_FADE_PAIRS", "3")))
            .isEqualTo(new CreditsMotion.Motion(Kind.CARDS, 13));
    }

    @Test
    void everyNewValueTurnedOnStillFindsNoMotionInStillText() {
        List<GreyFrame> still = new DenseBuilder().add(SyntheticFrames.card(0), 60).frames();
        CreditsRules allOn = with("CRAWL_STEADY_TOLERANCE_PX", "3").with("CRAWL_ALIAS_GUARD", "0.5")
            .with("MOTION_FRAME_TEXT_LIMIT", "1").with("CARD_FADE_PAIRS", "3");

        assertThat(CreditsMotion.analyse(still, WHOLE, PEAK, allOn))
            .isEqualTo(new CreditsMotion.Motion(Kind.NONE, -1));
        assertThat(CreditsMotion.analyse(new DenseBuilder().add(SyntheticFrames.black(), 60).frames(), WHOLE, PEAK,
            allOn)).isEqualTo(new CreditsMotion.Motion(Kind.NONE, -1));
    }

    @Test
    void theNewValuesAtTheirDefaultsChangeNothingOnTheOldFixtures() {
        CreditsRules explicit = with("CRAWL_STEADY_TOLERANCE_PX", "1").with("CRAWL_ALIAS_GUARD", "0")
            .with("MOTION_FRAME_TEXT_LIMIT", "0").with("CARD_FADE_PAIRS", "1");

        assertThat(explicit).isEqualTo(DEFAULTS);
        assertThat(CreditsMotion.analyse(SyntheticFrames.unsteadyCrawl(60, 2, 8), WHOLE, PEAK, explicit).kind())
            .isEqualTo(Kind.NONE);
    }

    @Test
    void theAliasGuardAcceptsAShiftWhoseErrorIsExactlyTheAllowedShareAboveTheBest() {
        List<GreyFrame> frames = new ArrayList<>();
        for (int i = 0; i < 9; i++) {
            frames.add(SyntheticFrames.aliasingCrawl(i, 1, 1, 1));
        }
        double alias = CreditsMotion.explain(frames, WHOLE, PEAK, DEFAULTS).crawl().pairs().get(0).bestError();
        double truth = CreditsMotion.explain(frames, WHOLE, PEAK, with("CRAWL_ALIAS_GUARD", "0.5")).crawl().pairs()
            .get(0).bestError();
        double exact = 0.14251781472684077;
        String justBelow = new BigDecimal(Double.toString(Math.nextDown(exact))).toPlainString();

        assertThat(alias * (1 + exact)).isEqualTo(truth);
        assertThat(alias * (1 + Math.nextDown(exact))).isLessThan(truth);
        assertThat(shiftOfFirstPair(frames, "0")).isEqualTo(15);
        assertThat(shiftOfFirstPair(frames, justBelow)).isEqualTo(15);
        assertThat(shiftOfFirstPair(frames, "0.14251781472684077")).isEqualTo(3);
    }

    private static int shiftOfFirstPair(List<GreyFrame> frames, String guard) {
        return CreditsMotion.explain(frames, WHOLE, PEAK, with("CRAWL_ALIAS_GUARD", guard)).crawl().pairs().get(0)
            .shift();
    }
}
