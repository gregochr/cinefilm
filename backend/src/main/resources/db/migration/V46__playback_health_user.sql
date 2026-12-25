-- Playback records per user (docs/engineering/second-user-plan.md, U3). Expand-only: one column with a default, so
-- the previous image's inserts still work after a rollback, and every record stored so far is the owner's (app_user
-- id 1, V43). Deleting a user takes their records (and those records' journey links) with them.
ALTER TABLE playback_health ADD COLUMN user_id BIGINT DEFAULT 1 NOT NULL;
ALTER TABLE playback_health ADD CONSTRAINT playback_health_user_fk
    FOREIGN KEY (user_id) REFERENCES app_user (id) ON DELETE CASCADE;

-- The cap is counted and trimmed per user, oldest first; the index also serves the cascade.
CREATE INDEX playback_health_user_updated_idx ON playback_health (user_id, updated_at);
