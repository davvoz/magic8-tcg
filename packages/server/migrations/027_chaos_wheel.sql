-- The Chaos Wheel (docs/tcg/30-ruota-del-chaos.md): the slice a game's wheel landed on, null when it did not spin
-- (auto games, a boss fight, games from before the wheel). The rule the slice brings is in the game's conditions,
-- like any other; the slice only names it for the players.
ALTER TABLE games ADD COLUMN wheel TEXT CHECK (wheel IS NULL OR wheel ~ '^[a-z][a-z0-9_]{0,31}$');
