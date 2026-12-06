### Changed — Stryker survivors T6: the admin hooks pinned by tests

New tests pin what the Settings, scan, Plex import, credits import, Left unmatched, journey file and undo hooks do
(saves in order, the newest answer wins, a reload after a failure, the latest `reload` and `onChanged`, the busy and
starting flags, what a sign-in or reload together does), a few dead guards are removed, and the mutants no input can
tell apart carry a written reason. No behaviour changes.
