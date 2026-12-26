package gregochr.cinefilm.tint;

/** TMDB's image host did not answer, is busy or is broken: the film is left unsettled and the run ends. */
public class BackdropUnavailableException extends RuntimeException {

    /** Creates the exception; it says nothing about the request. */
    public BackdropUnavailableException() {
        super("The image host is not available");
    }
}
