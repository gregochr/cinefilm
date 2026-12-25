-- Which "generation" of sign-ins a user's account is on (docs/engineering/second-user-plan.md, U5a). Resetting a
-- password, signing out and disabling, or re-opening access that had ended adds one; a sign-in made before then no
-- longer stands, however late it was registered. Expand-only: one column with a default, which the previous image
-- neither reads nor writes.
ALTER TABLE app_user ADD COLUMN sign_in_version BIGINT DEFAULT 0 NOT NULL;
