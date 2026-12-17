package gregochr.cinefilm.credits.learn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import gregochr.cinefilm.credits.CreditsFrameReader;
import gregochr.cinefilm.credits.CreditsFrameReader.DenseRange;
import gregochr.cinefilm.credits.CreditsFrameReader.TimedFrame;
import gregochr.cinefilm.credits.DenseFrame;
import gregochr.cinefilm.credits.GreyFrame;
import gregochr.cinefilm.credits.learn.CreditsBank.NotBanked;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.Consumer;
import java.util.zip.GZIPOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Writing a bank and reading it back, and the dense frames it gives a candidate. */
class CreditsBankTest {

    /** A 1,000 s film: the window is 400 s, from 600 s. */
    private static final long FILM = 1_000_000;
    private static final long WINDOW = 600_000;

    @TempDir
    Path temp;

    private Path bank(long denseFrom, long denseTo) throws IOException {
        return BankFixtures.write(temp.resolve("b" + denseFrom + "-" + denseTo + ".bank.gz"), FILM, denseFrom,
            denseTo);
    }

    private static void assertSame(GreyFrame actual, GreyFrame expected) {
        assertThat(actual.width()).isEqualTo(expected.width());
        assertThat(actual.height()).isEqualTo(expected.height());
        assertThat(actual.toBytes()).isEqualTo(expected.toBytes());
    }

    @Test
    void whatIsWrittenIsReadBackByteForByte() throws IOException {
        CreditsBank bank = CreditsBank.open(bank(WINDOW, FILM));

        assertThat(bank.durationMs()).isEqualTo(FILM);
        assertThat(bank.denseFromMs()).isEqualTo(WINDOW);
        assertThat(bank.activeAreaFrames()).hasSize(5);
        for (int i = 0; i < 5; i++) {
            assertSame(bank.activeAreaFrames().get(i), BankFixtures.active().get(i));
        }
        List<TimedFrame> expected = BankFixtures.coarse(WINDOW, FILM);
        assertThat(bank.coarseFrames()).hasSize(80).hasSameSizeAs(expected);
        for (int i = 0; i < expected.size(); i++) {
            assertThat(bank.coarseFrames().get(i).offsetMs()).isEqualTo(expected.get(i).offsetMs());
            assertSame(bank.coarseFrames().get(i).frame(), expected.get(i).frame());
        }
    }

    @Test
    void theDenseFramesOfEveryCandidateAreExactlyWhatTheReaderSArithmeticAsksFor() throws IOException {
        CreditsBank bank = CreditsBank.open(bank(WINDOW - 10_000, FILM));

        for (long candidate = WINDOW; candidate < FILM; candidate += 5_000) {
            DenseRange range = CreditsFrameReader.denseRange(candidate, FILM);
            List<DenseFrame> frames = bank.denseFrames(candidate);

            long wanted = (range.lengthMs() + 499) / 500;
            assertThat(frames).as("candidate %d", candidate).hasSize((int) wanted);
            for (int i = 0; i < frames.size(); i++) {
                assertThat(frames.get(i).offsetMs()).isEqualTo(range.startMs() + i * 500L);
                assertSame(frames.get(i).frame(), BankFixtures.frame(range.startMs() + i * 500L));
            }
        }
    }

    @Test
    void aRangeInTheMiddleHasFiveMinutesOfFramesFromTenSecondsBeforeTheCandidate() throws IOException {
        List<DenseFrame> frames = CreditsBank.open(bank(WINDOW, FILM)).denseFrames(700_000);

        assertThat(frames).hasSize(600);
        assertThat(frames.getFirst().offsetMs()).isEqualTo(690_000);
        assertThat(frames.getLast().offsetMs()).isEqualTo(989_500);
    }

    @Test
    void aRangeThatStartsOnTheFirstBankedFrameIsBankedAndOneHalfSecondEarlierIsNot() throws IOException {
        CreditsBank bank = CreditsBank.open(bank(WINDOW, FILM));

        assertThat(bank.denseFrames(WINDOW + 10_000).getFirst().offsetMs()).isEqualTo(WINDOW);
        assertThatThrownBy(() -> bank.denseFrames(WINDOW + 9_500)).isInstanceOf(NotBanked.class)
            .hasMessageContaining("is not on the bank's dense run");
    }

    @Test
    void aRangeBetweenTwoBankedFramesIsNotBanked() throws IOException {
        CreditsBank bank = CreditsBank.open(bank(WINDOW, FILM));

        assertThatThrownBy(() -> bank.denseFrames(700_250)).isInstanceOf(NotBanked.class);
    }

    @Test
    void aRunThatStartsLaterBanksOnlyTheCandidatesAfterIt() throws IOException {
        CreditsBank bank = CreditsBank.open(bank(800_000, FILM));

        assertThat(bank.denseFrames(810_000).getFirst().offsetMs()).isEqualTo(800_000);
        assertThatThrownBy(() -> bank.denseFrames(805_000)).isInstanceOf(NotBanked.class);
    }

    @Test
    void aRangeTheBankDoesNotReachToTheEndOfIsNotBankedUnlessItEndsAtTheEndOfTheFile() throws IOException {
        CreditsBank bank = CreditsBank.open(bank(WINDOW, 900_000));

        // 700 s: the range ends at 990 s, inside the file, and the bank stops at 900 s.
        assertThatThrownBy(() -> bank.denseFrames(700_000)).isInstanceOf(NotBanked.class)
            .hasMessage("the bank has 420 of the 600 frames from 690000 ms");
        // 800 s: the range ends at 1,000 s, the file's end, and the bank stops 100 s short of it.
        assertThatThrownBy(() -> bank.denseFrames(800_000)).isInstanceOf(NotBanked.class);
    }

    @Test
    void aRangeAtTheEndOfTheFileAcceptsABankThatStopsThirtySecondsShortButNotMore() throws IOException {
        // Frames to 969.5 s: the last is at 969,500, so the bank reaches 970,000, 30 s short of the end.
        List<DenseFrame> frames = CreditsBank.open(bank(WINDOW, 970_000)).denseFrames(900_000);

        assertThat(frames).hasSize(160);
        assertThat(frames.getFirst().offsetMs()).isEqualTo(890_000);
        assertThat(frames.getLast().offsetMs()).isEqualTo(969_500);
        CreditsBank shorter = CreditsBank.open(bank(WINDOW, 969_500));
        assertThatThrownBy(() -> shorter.denseFrames(900_000)).isInstanceOf(NotBanked.class);
    }

    @Test
    void aRangeAtTheEndOfTheFileWithNoBankedFrameIsNotBanked() throws IOException {
        CreditsBank bank = CreditsBank.open(bank(WINDOW, 700_000));

        assertThatThrownBy(() -> bank.denseFrames(990_000)).isInstanceOf(NotBanked.class)
            .hasMessage("the bank has 0 of the 40 frames from 980000 ms");
    }

    @Test
    void aCandidateAtOrPastTheEndOfTheFileHasAnEmptyRange() throws IOException {
        CreditsBank bank = CreditsBank.open(bank(WINDOW, FILM));

        assertThatThrownBy(() -> bank.denseFrames(FILM + 10_000)).isInstanceOf(NotBanked.class)
            .hasMessage("the range for 1010000 ms is empty");
    }

    @Test
    void aGapInTheDenseFramesIsNotBanked() throws IOException {
        Path file = temp.resolve("gap.bank.gz");
        try (CreditsBankWriter writer = CreditsBankWriter.create(file, FILM, WINDOW, BankFixtures.active(),
            BankFixtures.coarse(WINDOW, FILM))) {
            for (DenseFrame frame : BankFixtures.dense(WINDOW, FILM)) {
                if (frame.offsetMs() != 700_500) {
                    writer.addDense(frame);
                }
            }
        }
        CreditsBank bank = CreditsBank.open(file);

        assertThatThrownBy(() -> bank.denseFrames(700_000)).isInstanceOf(NotBanked.class)
            .hasMessage("the bank has a gap before 701000 ms");
        assertThat(bank.denseFrames(900_000)).hasSize(220);
    }

    @Test
    void aBankWhoseFileHasGoneCannotBeScanned() throws IOException {
        Path file = bank(WINDOW, FILM);
        CreditsBank bank = CreditsBank.open(file);
        Files.delete(file);

        assertThatThrownBy(() -> bank.denseFrames(700_000)).isInstanceOf(UncheckedIOException.class);
    }

    // ---- The file's header -----------------------------------------------------------------------------------

    private Path raw(Consumer<DataOutputStream> body) throws IOException {
        Path file = Files.createTempFile(temp, "raw", ".bank.gz");
        try (DataOutputStream out = new DataOutputStream(new GZIPOutputStream(Files.newOutputStream(file)))) {
            body.accept(out);
        }
        return file;
    }

    private static void header(DataOutputStream out, int version, int activeCount) {
        try {
            out.write(CreditsBank.MAGIC);
            out.writeInt(version);
            out.writeLong(FILM);
            out.writeInt(2);
            out.writeInt(2);
            out.writeLong(WINDOW);
            out.writeInt(activeCount);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Test
    void aFileThatIsNotABankIsRefused() throws IOException {
        Path file = raw(out -> {
            try {
                out.write(new byte[] {'N', 'O', 'P', 'E', 0, 0, 0, 1});
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        });

        assertThatThrownBy(() -> CreditsBank.open(file)).isInstanceOf(IOException.class)
            .hasMessage("not a frame bank");
    }

    @Test
    void aVersionThisCodeDoesNotKnowIsRefused() throws IOException {
        Path file = raw(out -> header(out, 2, 0));

        assertThatThrownBy(() -> CreditsBank.open(file)).isInstanceOf(IOException.class)
            .hasMessage("frame bank version 2 is not 1");
    }

    @Test
    void aBadFrameCountIsRefused() throws IOException {
        assertThatThrownBy(() -> CreditsBank.open(raw(out -> header(out, 1, -1)))).isInstanceOf(IOException.class)
            .hasMessage("frame bank has a bad frame count -1");
        assertThatThrownBy(() -> CreditsBank.open(raw(out -> header(out, 1, 100_001)))).isInstanceOf(IOException.class)
            .hasMessage("frame bank has a bad frame count 100001");
    }

    @Test
    void aFileCutShortIsRefused() throws IOException {
        Path file = raw(out -> header(out, 1, 1));

        assertThatThrownBy(() -> CreditsBank.open(file)).isInstanceOf(IOException.class)
            .hasMessage("frame bank is cut short");
    }

    // ---- The writer ------------------------------------------------------------------------------------------

    @Test
    void theWriterCountsEveryFrameItWrites() throws IOException {
        Path file = temp.resolve("count.bank.gz");
        try (CreditsBankWriter writer = CreditsBankWriter.create(file, FILM, WINDOW, BankFixtures.active(),
            BankFixtures.coarse(WINDOW, 620_000))) {
            assertThat(writer.frames()).isEqualTo(5 + 4);
            writer.addDense(new DenseFrame(WINDOW, BankFixtures.frame(1)));
            assertThat(writer.frames()).isEqualTo(10);
        }
    }

    @Test
    void theWriterNeverOverwritesABank() throws IOException {
        Path file = bank(WINDOW, FILM);

        assertThatThrownBy(() -> CreditsBankWriter.create(file, FILM, WINDOW, BankFixtures.active(), List.of()))
            .isInstanceOf(java.nio.file.FileAlreadyExistsException.class);
    }

    @Test
    void aBankNeedsActiveFrames() {
        assertThatThrownBy(() -> CreditsBankWriter.create(temp.resolve("none.bank.gz"), FILM, WINDOW, List.of(),
            List.of())).isInstanceOf(IllegalArgumentException.class)
            .hasMessage("a bank needs at least one active-area frame");
    }

    @Test
    void everyFrameOfABankMustBeTheSameSizeAndTheFileIsClosedWhenOneIsNot() throws IOException {
        Path file = temp.resolve("odd.bank.gz");
        List<GreyFrame> active = List.of(BankFixtures.frame(1));
        List<TimedFrame> odd = List.of(new TimedFrame(WINDOW, new GreyFrame(2, 2, new byte[4])));

        assertThatThrownBy(() -> CreditsBankWriter.create(file, FILM, WINDOW, active, odd))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("every frame of a bank must be 4x3, got 2x2");
        try (java.io.InputStream in = new java.util.zip.GZIPInputStream(Files.newInputStream(file))) {
            assertThat(in.readAllBytes()).hasSizeGreaterThan(CreditsBank.MAGIC.length);
        }
        List<TimedFrame> tall = List.of(new TimedFrame(WINDOW, new GreyFrame(4, 6, new byte[24])));
        assertThatThrownBy(() -> CreditsBankWriter.create(temp.resolve("tall.bank.gz"), FILM, WINDOW, active, tall))
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("every frame of a bank must be 4x3, got 4x6");
        try (CreditsBankWriter writer = CreditsBankWriter.create(temp.resolve("ok.bank.gz"), FILM, WINDOW, active,
            List.of())) {
            assertThatThrownBy(() -> writer.addDense(new DenseFrame(WINDOW, new GreyFrame(2, 2, new byte[4]))))
                .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void denseFramesMustComeInOrder() throws IOException {
        try (CreditsBankWriter writer = CreditsBankWriter.create(temp.resolve("order.bank.gz"), FILM, WINDOW,
            BankFixtures.active(), List.of())) {
            writer.addDense(new DenseFrame(WINDOW, BankFixtures.frame(1)));

            assertThatThrownBy(() -> writer.addDense(new DenseFrame(WINDOW, BankFixtures.frame(2))))
                .isInstanceOf(IllegalArgumentException.class).hasMessage("dense frames must come in order");
            assertThatThrownBy(() -> writer.addDense(new DenseFrame(WINDOW - 500, BankFixtures.frame(2))))
                .isInstanceOf(IllegalArgumentException.class);
        }
    }
}
