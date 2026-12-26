-- The Ambient film tint: a dark colour taken from each film's backdrop. Expand-only: two nullable columns the
-- previous image never reads or writes.
--
-- backdrop_tint: '#RRGGBB'.
-- backdrop_tint_path: the backdrop_path the tint was made from; a tint for another path is out of date.
ALTER TABLE film ADD COLUMN backdrop_tint VARCHAR(7);
ALTER TABLE film ADD COLUMN backdrop_tint_path VARCHAR(255);
