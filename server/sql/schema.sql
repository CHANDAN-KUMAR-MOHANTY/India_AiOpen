-- =====================================================================
-- Krikbuzz Live - Normalized PostgreSQL Schema (3NF)
-- =====================================================================
-- Design goals:
--   1. Every business invariant is enforced at the database layer.
--   2. Monotonic `seq` per match powers zero-loss WebSocket replay.
--   3. `loop_number` isolates looping demo innings so predictions never collide.
--   4. Separate tables & constraints keep prediction points and debate
--      persuasion points strictly independent.
-- =====================================================================

-- 1. USERS -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id                BIGSERIAL PRIMARY KEY,
    email             TEXT NOT NULL,
    password_hash     TEXT NOT NULL,
    name              TEXT NOT NULL CHECK (char_length(trim(name)) >= 2),
    role              TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
    can_upload_photos BOOLEAN NOT NULL DEFAULT FALSE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_users_email_lower UNIQUE (email)
);

-- Case-insensitive email uniqueness index
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_ci
    ON users (LOWER(email));


-- 2. MATCHES -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS matches (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    team_a              TEXT NOT NULL,
    team_b              TEXT NOT NULL,
    overs_per_innings   SMALLINT NOT NULL DEFAULT 5 CHECK (overs_per_innings BETWEEN 1 AND 50),
    status              TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('upcoming', 'live', 'completed')),
    current_loop        INTEGER NOT NULL DEFAULT 1 CHECK (current_loop >= 1),
    current_innings     SMALLINT NOT NULL DEFAULT 1 CHECK (current_innings IN (1, 2)),
    current_over        SMALLINT NOT NULL DEFAULT 0 CHECK (current_over >= 0),
    current_legal_ball  SMALLINT NOT NULL DEFAULT 0 CHECK (current_legal_ball BETWEEN 0 AND 5),
    last_seq            INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Sportmonks fixture association and cached lineup/scorecard payload.
CREATE TABLE IF NOT EXISTS sportmonks_matches (
    match_id       TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
    fixture_id     TEXT NOT NULL UNIQUE,
    snapshot_json  JSONB NOT NULL DEFAULT '{}'::JSONB,
    synced_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- 3. BALLS (Append-Only Event Log) -------------------------------------
-- `seq` strictly increases per match and NEVER resets (even across demo loops).
-- Wides and no-balls add runs, have is_legal = FALSE, and legal_ball_number = NULL.
CREATE TABLE IF NOT EXISTS balls (
    id                  BIGSERIAL PRIMARY KEY,
    match_id            TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    seq                 INTEGER NOT NULL CHECK (seq >= 1),
    loop_number         INTEGER NOT NULL CHECK (loop_number >= 1),
    innings             SMALLINT NOT NULL CHECK (innings IN (1, 2)),
    over_number         SMALLINT NOT NULL CHECK (over_number >= 1),
    ball_in_over        SMALLINT NOT NULL CHECK (ball_in_over >= 1),
    legal_ball_number   SMALLINT CHECK (legal_ball_number IS NULL OR legal_ball_number BETWEEN 1 AND 6),
    batting_team        TEXT NOT NULL,
    bowling_team        TEXT NOT NULL,
    batter              TEXT NOT NULL,
    bowler              TEXT NOT NULL,
    runs_batter         SMALLINT NOT NULL DEFAULT 0 CHECK (runs_batter BETWEEN 0 AND 6),
    runs_extras         SMALLINT NOT NULL DEFAULT 0 CHECK (runs_extras >= 0 AND runs_extras <= 7),
    extra_type          TEXT CHECK (extra_type IS NULL OR extra_type IN ('wide', 'no_ball', 'bye', 'leg_bye')),
    is_legal            BOOLEAN NOT NULL DEFAULT TRUE,
    is_wicket           BOOLEAN NOT NULL DEFAULT FALSE,
    wicket_type         TEXT CHECK (wicket_type IS NULL OR wicket_type IN ('bowled', 'caught', 'lbw', 'run_out', 'stumped')),
    commentary          TEXT,
    source_ball_id      TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_balls_match_seq UNIQUE (match_id, seq),
    CONSTRAINT chk_balls_legal_extra CHECK (
        (extra_type IN ('wide', 'no_ball') AND is_legal = FALSE AND legal_ball_number IS NULL)
        OR (extra_type IS NULL OR extra_type IN ('bye', 'leg_bye'))
    )
);

ALTER TABLE balls ADD COLUMN IF NOT EXISTS source_ball_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_balls_source_id
    ON balls (match_id, source_ball_id)
    WHERE source_ball_id IS NOT NULL;

-- Critical index for O(log N + k) reconnect replay: WHERE match_id = $1 AND seq > $2 ORDER BY seq
CREATE INDEX IF NOT EXISTS idx_balls_replay
    ON balls (match_id, seq);

-- Index for scoreboard, over knots, and Ask-the-Match SQL aggregations
CREATE INDEX IF NOT EXISTS idx_balls_loop_innings_over
    ON balls (match_id, loop_number, innings, over_number, seq);

-- Partial index for fast wicket lookups & notifications
CREATE INDEX IF NOT EXISTS idx_balls_wickets
    ON balls (match_id, loop_number, innings, seq)
    WHERE is_wicket = TRUE;


-- 4. PREDICTIONS -------------------------------------------------------
-- One prediction per fan per (match, loop, innings, over).
-- Scoring: 10 = exact bucket, 3 = adjacent bucket, 0 = otherwise.
CREATE TABLE IF NOT EXISTS predictions (
    id              BIGSERIAL PRIMARY KEY,
    match_id        TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    loop_number     INTEGER NOT NULL CHECK (loop_number >= 1),
    innings         SMALLINT NOT NULL CHECK (innings IN (1, 2)),
    over_number     SMALLINT NOT NULL CHECK (over_number >= 1),
    bucket          TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
    status          TEXT NOT NULL DEFAULT 'locked' CHECK (status IN ('locked', 'scored')),
    actual_runs     SMALLINT CHECK (actual_runs IS NULL OR actual_runs >= 0),
    points          SMALLINT CHECK (points IS NULL OR points IN (0, 3, 10)),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    scored_at       TIMESTAMPTZ,

    CONSTRAINT uq_predictions_once_per_over
        UNIQUE (match_id, user_id, loop_number, innings, over_number)
);

CREATE INDEX IF NOT EXISTS idx_predictions_scoring
    ON predictions (match_id, loop_number, innings, over_number)
    WHERE status = 'locked';

CREATE INDEX IF NOT EXISTS idx_predictions_leaderboard
    ON predictions (match_id, user_id, points)
    WHERE status = 'scored';


-- 5. CHAT MESSAGES -----------------------------------------------------
CREATE TABLE IF NOT EXISTS chat_messages (
    id                  BIGSERIAL PRIMARY KEY,
    match_id            TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    user_id             BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ball_seq            INTEGER,
    reply_to_id         BIGINT REFERENCES chat_messages(id) ON DELETE SET NULL,
    text                TEXT NOT NULL CHECK (char_length(trim(text)) BETWEEN 1 AND 500),
    moderation_status   TEXT NOT NULL DEFAULT 'approved' CHECK (moderation_status IN ('approved', 'blocked')),
    moderation_reason   TEXT,
    topic_key           TEXT,
    loop_number         INTEGER,
    over_number         SMALLINT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fast recent chat & rate-limit audit window queries
CREATE INDEX IF NOT EXISTS idx_chat_match_time
    ON chat_messages (match_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_ball_seq
    ON chat_messages (match_id, ball_seq)
    WHERE ball_seq IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_chat_trending
    ON chat_messages (match_id, loop_number, over_number, topic_key)
    WHERE moderation_status = 'approved' AND topic_key IS NOT NULL;


-- 6. REACTIONS (Per Ball) ----------------------------------------------
CREATE TABLE IF NOT EXISTS reactions (
    id          BIGSERIAL PRIMARY KEY,
    match_id    TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    ball_seq    INTEGER NOT NULL,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji       TEXT NOT NULL CHECK (emoji IN ('fire', 'wow', 'clap', 'sad', 'wicket', 'six')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_reactions_once UNIQUE (match_id, ball_seq, user_id, emoji)
);

CREATE INDEX IF NOT EXISTS idx_reactions_ball
    ON reactions (match_id, ball_seq);


-- 7. PHOTOS (Allowlisted Test Accounts Only) ---------------------------
CREATE TABLE IF NOT EXISTS photos (
    id          BIGSERIAL PRIMARY KEY,
    match_id    TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    ball_seq    INTEGER NOT NULL,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    url         TEXT NOT NULL,
    caption     TEXT CHECK (caption IS NULL OR char_length(caption) <= 200),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_photos_ball
    ON photos (match_id, ball_seq, created_at DESC);


-- 8. DRESSING ROOM DEBATES ---------------------------------------------
CREATE TABLE IF NOT EXISTS debates (
    id                  BIGSERIAL PRIMARY KEY,
    match_id            TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    loop_number         INTEGER NOT NULL CHECK (loop_number >= 1),
    innings             SMALLINT NOT NULL CHECK (innings IN (1, 2)),
    over_number         SMALLINT NOT NULL CHECK (over_number >= 1),
    topic_question      TEXT NOT NULL,
    source_message_id   BIGINT REFERENCES chat_messages(id) ON DELETE SET NULL,
    side_a_label        TEXT NOT NULL,
    side_b_label        TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    outcome_summary     TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at           TIMESTAMPTZ,

    CONSTRAINT uq_debate_per_over UNIQUE (match_id, loop_number, innings, over_number)
);


-- 9. DEBATE VOTES ------------------------------------------------------
CREATE TABLE IF NOT EXISTS debate_votes (
    id          BIGSERIAL PRIMARY KEY,
    debate_id   BIGINT NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
    user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    side        TEXT NOT NULL CHECK (side IN ('A', 'B')),
    reason      TEXT CHECK (reason IS NULL OR char_length(reason) <= 240),
    switched    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_debate_vote_once UNIQUE (debate_id, user_id)
);


-- 10. DEBATE SWITCHES (Persuasion Audit Log) ---------------------------
-- Rules enforced directly by SQL:
--   - Max 1 switch per fan per debate (UNIQUE)
--   - Must actually switch sides (from_side <> to_side)
--   - Zero self-persuasion points (persuaded_by_user_id <> user_id)
CREATE TABLE IF NOT EXISTS debate_switches (
    id                      BIGSERIAL PRIMARY KEY,
    debate_id               BIGINT NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
    user_id                 BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    from_side               TEXT NOT NULL CHECK (from_side IN ('A', 'B')),
    to_side                 TEXT NOT NULL CHECK (to_side IN ('A', 'B')),
    persuaded_by_vote_id    BIGINT REFERENCES debate_votes(id) ON DELETE SET NULL,
    persuaded_by_user_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_debate_switch_once UNIQUE (debate_id, user_id),
    CONSTRAINT chk_debate_switch_sides CHECK (from_side <> to_side),
    CONSTRAINT chk_debate_no_self_persuasion CHECK (
        persuaded_by_user_id IS NULL OR persuaded_by_user_id <> user_id
    )
);

CREATE INDEX IF NOT EXISTS idx_debate_switches_author
    ON debate_switches (persuaded_by_user_id)
    WHERE persuaded_by_user_id IS NOT NULL;
