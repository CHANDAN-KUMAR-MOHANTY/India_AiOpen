-- =====================================================================
-- Krikbuzz Live - Analytical & Leaderboard SQL Views
-- =====================================================================
-- Demonstrates CTEs, FILTER aggregations, safe division, and
-- window functions (DENSE_RANK) directly inside PostgreSQL.
-- =====================================================================

-- 1. LIVE SCOREBOARD (Exact to the Ball) -------------------------------
-- Calculates runs, wickets, legal balls, cricket overs notation (e.g. 2.4),
-- and run rate strictly from stored ball rows.
CREATE OR REPLACE VIEW v_match_scoreboard AS
WITH active_balls AS (
    SELECT
        b.match_id,
        b.loop_number,
        b.innings,
        b.batting_team,
        b.bowling_team,
        (b.runs_batter + b.runs_extras) AS total_runs,
        b.is_legal,
        b.is_wicket,
        b.runs_batter,
        b.runs_extras,
        b.extra_type,
        b.seq
    FROM balls b
    INNER JOIN matches m
        ON m.id = b.match_id
       AND b.loop_number = m.current_loop
)
SELECT
    match_id,
    loop_number,
    innings,
    MIN(batting_team) AS batting_team,
    MIN(bowling_team) AS bowling_team,
    COALESCE(SUM(total_runs), 0)::INTEGER AS runs,
    COALESCE(COUNT(*) FILTER (WHERE is_wicket), 0)::INTEGER AS wickets,
    COALESCE(COUNT(*) FILTER (WHERE is_legal), 0)::INTEGER AS legal_balls,
    (
        (COALESCE(COUNT(*) FILTER (WHERE is_legal), 0) / 6)::TEXT
        || '.'
        || (COALESCE(COUNT(*) FILTER (WHERE is_legal), 0) % 6)::TEXT
    ) AS overs_display,
    CASE
        WHEN COUNT(*) FILTER (WHERE is_legal) = 0 THEN 0.00
        ELSE ROUND(
            (SUM(total_runs)::NUMERIC * 6.0) / COUNT(*) FILTER (WHERE is_legal),
            2
        )
    END AS run_rate,
    COALESCE(SUM(runs_extras), 0)::INTEGER AS extras_total,
    COALESCE(COUNT(*) FILTER (WHERE extra_type = 'wide'), 0)::INTEGER AS wides,
    COALESCE(COUNT(*) FILTER (WHERE extra_type = 'no_ball'), 0)::INTEGER AS no_balls,
    COALESCE(COUNT(*) FILTER (WHERE runs_batter = 4), 0)::INTEGER AS fours,
    COALESCE(COUNT(*) FILTER (WHERE runs_batter = 6), 0)::INTEGER AS sixes,
    MAX(seq)::INTEGER AS last_seq
FROM active_balls
GROUP BY match_id, loop_number, innings;


-- 2. OVER KNOT SUMMARIES -----------------------------------------------
-- Powers the Thread "over knots" and automatic prediction bucket scoring.
CREATE OR REPLACE VIEW v_over_summaries AS
SELECT
    match_id,
    loop_number,
    innings,
    over_number,
    MIN(batting_team) AS batting_team,
    MIN(bowler) AS bowler,
    SUM(runs_batter + runs_extras)::INTEGER AS runs,
    COUNT(*) FILTER (WHERE is_wicket)::INTEGER AS wickets,
    COUNT(*) FILTER (WHERE is_legal)::INTEGER AS legal_balls,
    COUNT(*) FILTER (WHERE extra_type IN ('wide', 'no_ball'))::INTEGER AS extra_deliveries,
    COUNT(*) FILTER (WHERE runs_batter = 4)::INTEGER AS fours,
    COUNT(*) FILTER (WHERE runs_batter = 6)::INTEGER AS sixes,
    COUNT(*) FILTER (WHERE runs_batter = 0 AND runs_extras = 0 AND NOT is_wicket)::INTEGER AS dots,
    CASE
        WHEN SUM(runs_batter + runs_extras) <= 5 THEN '0-5'
        WHEN SUM(runs_batter + runs_extras) <= 10 THEN '6-10'
        ELSE '11+'
    END AS actual_bucket,
    ARRAY_AGG(seq ORDER BY seq) AS ball_seqs
FROM balls
GROUP BY match_id, loop_number, innings, over_number;


-- 3. PREDICTION LEADERBOARD (Window Function: DENSE_RANK) --------------
CREATE OR REPLACE VIEW v_prediction_leaderboard AS
WITH totals AS (
    SELECT
        p.match_id,
        u.id AS user_id,
        u.name AS user_name,
        COALESCE(SUM(p.points), 0)::INTEGER AS points,
        COUNT(*) FILTER (WHERE p.points = 10)::INTEGER AS exact_hits,
        COUNT(*) FILTER (WHERE p.points = 3)::INTEGER AS adjacent_hits,
        COUNT(*) FILTER (WHERE p.status = 'scored')::INTEGER AS scored_predictions,
        COUNT(*)::INTEGER AS total_predictions
    FROM predictions p
    INNER JOIN users u ON u.id = p.user_id
    GROUP BY p.match_id, u.id, u.name
)
SELECT
    match_id,
    DENSE_RANK() OVER (
        PARTITION BY match_id
        ORDER BY points DESC, exact_hits DESC, scored_predictions DESC, user_name ASC
    )::INTEGER AS rank,
    user_id,
    user_name,
    points,
    exact_hits,
    adjacent_hits,
    scored_predictions,
    total_predictions,
    CASE
        WHEN scored_predictions = 0 THEN 0.0
        ELSE ROUND((exact_hits::NUMERIC * 100.0) / scored_predictions, 1)
    END AS exact_accuracy_pct
FROM totals;


-- 4. PERSUASION LEADERBOARD (Strictly Separate from Predictions) -------
CREATE OR REPLACE VIEW v_persuasion_leaderboard AS
WITH persuasion AS (
    SELECT
        d.match_id,
        u.id AS user_id,
        u.name AS user_name,
        COUNT(ds.id)::INTEGER AS persuasion_points,
        COUNT(DISTINCT ds.debate_id)::INTEGER AS debates_won_switches
    FROM debate_switches ds
    INNER JOIN debates d ON d.id = ds.debate_id
    INNER JOIN users u ON u.id = ds.persuaded_by_user_id
    WHERE ds.persuaded_by_user_id IS NOT NULL
      AND ds.persuaded_by_user_id <> ds.user_id
    GROUP BY d.match_id, u.id, u.name
)
SELECT
    match_id,
    DENSE_RANK() OVER (
        PARTITION BY match_id
        ORDER BY persuasion_points DESC, debates_won_switches DESC, user_name ASC
    )::INTEGER AS rank,
    user_id,
    user_name,
    persuasion_points,
    debates_won_switches
FROM persuasion;
