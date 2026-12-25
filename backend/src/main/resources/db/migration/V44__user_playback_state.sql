-- Watch progress per user (docs/engineering/second-user-plan.md, U2a-1). Expand-only: a new table. playback_state is
-- left exactly as it is, its foreign key to edition included, because the previous image must still start and work
-- after a rollback. That image misses what was watched since, and has stale rows where editions were joined or edited
-- since; what it records itself is carried forward only by the step in operations.md ("Roll back"). A later contract
-- migration (U7) drops the old table. Until then the application deletes its rows by edition before deleting editions.
--
-- Deleting a user, or an edition, takes the rows with it: a rolled-back image knows nothing of this table.
CREATE TABLE user_playback_state (
    user_id BIGINT NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    edition_id BIGINT NOT NULL REFERENCES edition (id) ON DELETE CASCADE,
    position_ms BIGINT NOT NULL,
    watched BOOLEAN NOT NULL,
    watched_at TIMESTAMP WITH TIME ZONE,
    last_played_at TIMESTAMP WITH TIME ZONE,
    hidden_from_continue_watching BOOLEAN NOT NULL DEFAULT FALSE,
    hidden_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (user_id, edition_id)
);

-- The primary key leads with the user, so deleting an edition (and its cascade) needs an index of its own.
CREATE INDEX idx_user_playback_state_edition ON user_playback_state (edition_id);

-- Everything recorded so far is the owner's (app_user id 1, V43).
INSERT INTO user_playback_state (user_id, edition_id, position_ms, watched, watched_at, last_played_at,
    hidden_from_continue_watching, hidden_at)
SELECT 1, edition_id, position_ms, watched, watched_at, last_played_at, hidden_from_continue_watching, hidden_at
FROM playback_state;
