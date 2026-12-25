-- What a person chose for a film (the edition last played, quality, audio, subtitles), per user
-- (docs/engineering/second-user-plan.md, U2a-2). film_preference keeps what is shared: the default edition and
-- whether the owner chose it. Expand-only: film_preference keeps its old columns as they are, so the previous image
-- still starts and works after a rollback; the application no longer reads or writes them, and a later contract
-- migration (U7) drops them. What that image records meanwhile is carried forward only, and only in part, by the step
-- in operations.md ("Roll back").
--
-- Deleting a user, or a film, takes the rows with it: a rolled-back image knows nothing of this table. As in
-- film_preference, last_edition_id and audio_stream_id have no foreign key: the application moves and clears them
-- after it has deleted an edition (a key that cleared them itself would lose what is to be moved), and reading
-- ignores an edition that is no longer the film's.
CREATE TABLE user_film_choice (
    user_id BIGINT NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    film_id BIGINT NOT NULL REFERENCES film (id) ON DELETE CASCADE,
    last_edition_id BIGINT,
    quality VARCHAR(20),
    audio_stream_id BIGINT,
    subtitle VARCHAR(40),
    PRIMARY KEY (user_id, film_id)
);

-- The primary key leads with the user, so reading a film's rows, and deleting it, need an index of their own.
CREATE INDEX idx_user_film_choice_film ON user_film_choice (film_id);

-- Everything chosen so far is the owner's (app_user id 1, V43). A row that holds only a default has nothing to copy.
INSERT INTO user_film_choice (user_id, film_id, last_edition_id, quality, audio_stream_id, subtitle)
SELECT 1, film_id, last_edition_id, quality, audio_stream_id, subtitle
FROM film_preference
WHERE last_edition_id IS NOT NULL OR quality IS NOT NULL OR audio_stream_id IS NOT NULL OR subtitle IS NOT NULL;
