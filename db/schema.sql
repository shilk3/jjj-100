-- Hottest 100 Bingo schema (Neon Postgres)

-- The official voting list, scraped from the triple j voting site.
CREATE TABLE IF NOT EXISTS songs (
  id          integer PRIMARY KEY,          -- triple j's track id
  title       text NOT NULL,
  artist      text NOT NULL,
  artists     text[] NOT NULL DEFAULT '{}', -- individual artist names
  aus         boolean NOT NULL DEFAULT false,
  spotify_id  text
);

-- Global key/value settings (countdown window, last poll, ...).
CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);

-- Every play triple j reported during the countdown window.
-- song_id is NULL when we couldn't match it to the voting list.
CREATE TABLE IF NOT EXISTS plays (
  played_at  timestamptz PRIMARY KEY,
  artist     text NOT NULL,
  title      text NOT NULL,
  song_id    integer REFERENCES songs(id)
);
CREATE INDEX IF NOT EXISTS plays_song_idx ON plays(song_id);

-- A friend group's game.
CREATE TABLE IF NOT EXISTS games (
  code        text PRIMARY KEY,               -- short join code
  name        text NOT NULL,
  admin_token text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS players (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_code   text NOT NULL REFERENCES games(code) ON DELETE CASCADE,
  name        text NOT NULL,
  token       text NOT NULL,
  board       integer[] NOT NULL DEFAULT '{}', -- 25 song ids, row-major; 0 = empty
  artist_board text[] NOT NULL DEFAULT '{}',   -- 25 artist keys (normalised names); '' = empty
  -- When the boards were locked. Only plays at/after this count for the player.
  -- Early joiners lock at countdown_start; late joiners lock themselves in.
  locked_at   timestamptz,
  lock_checked boolean NOT NULL DEFAULT false, -- settled at countdown start (or joined late)
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (game_code, name)
);

-- Per-game manual overrides by the game host, in case auto-tracking misses
-- or mis-matches a song. marked=true adds a song, false removes an auto match.
CREATE TABLE IF NOT EXISTS marks (
  game_code  text NOT NULL REFERENCES games(code) ON DELETE CASCADE,
  song_id    integer NOT NULL REFERENCES songs(id),
  marked     boolean NOT NULL,
  marked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_code, song_id)
);

-- Host overrides for the artist sheet.
CREATE TABLE IF NOT EXISTS artist_marks (
  game_code  text NOT NULL REFERENCES games(code) ON DELETE CASCADE,
  artist_key text NOT NULL,
  marked     boolean NOT NULL,
  marked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_code, artist_key)
);

-- Hottest 100 of 2026: Saturday 23 January 2027, 12pm AEDT (01:00 UTC).
-- Boards lock at countdown_start. Plays between start and end count.
INSERT INTO settings (key, value) VALUES
  ('countdown_start', '2027-01-23T01:00:00Z'),
  ('countdown_end',   '2027-01-23T12:00:00Z')
ON CONFLICT (key) DO NOTHING;

-- Migration for databases created before the artist sheet existed.
ALTER TABLE players ADD COLUMN IF NOT EXISTS artist_board text[] NOT NULL DEFAULT '{}';
ALTER TABLE players ADD COLUMN IF NOT EXISTS locked_at timestamptz;
ALTER TABLE players ADD COLUMN IF NOT EXISTS lock_checked boolean NOT NULL DEFAULT false;
