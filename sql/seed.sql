-- =====================================================================
-- Krikbuzz Live - SQL Seed Script (Non-secret structural seed)
-- =====================================================================
-- NOTE: Admin user password hashing is performed by `server/src/db/seed.ts`
--       using ADMIN_EMAIL and ADMIN_PASSWORD from environment variables.
--       Never put plaintext secrets or hardcoded password hashes in Git.
-- =====================================================================

INSERT INTO matches (id, title, team_a, team_b, overs_per_innings, status, current_loop, current_innings, current_over, current_legal_ball, last_seq)
VALUES (
    'demo',
    'Krikbuzz Demo Derby: India XI vs Australia XI',
    'India XI',
    'Australia XI',
    5,
    'live',
    1,
    1,
    0,
    0,
    0
)
ON CONFLICT (id) DO NOTHING;

-- Optional quick verification queries (for pgAdmin / psql):
-- SELECT * FROM matches;
-- SELECT * FROM v_match_scoreboard;
-- SELECT * FROM v_over_summaries ORDER BY loop_number DESC, innings, over_number;
-- SELECT * FROM v_prediction_leaderboard;
-- SELECT * FROM v_persuasion_leaderboard;
