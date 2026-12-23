-- =====================================================================
-- Krikbuzz Live - Annotated SQL Query Showcase (for Recruiters & Faculty)
-- =====================================================================
-- Every query below runs directly on PostgreSQL and uses parameterized
-- placeholders ($1, $2, ...) to prevent SQL injection.
-- =====================================================================

-- [Q1] ZERO-LOSS WEBSOCKET REPLAY (Index Scan on idx_balls_replay)
-- Returns every ball delivered strictly after a client's last seen `seq`.
-- EXPLAIN ANALYZE uses Index Scan on (match_id, seq): O(log N + k).
SELECT
    seq,
    loop_number,
    innings,
    over_number,
    ball_in_over,
    legal_ball_number,
    batting_team,
    bowling_team,
    batter,
    bowler,
    runs_batter,
    runs_extras,
    extra_type,
    is_legal,
    is_wicket,
    wicket_type,
    commentary,
    created_at
FROM balls
WHERE match_id = $1
  AND seq > $2
ORDER BY seq ASC;


-- [Q2] ATOMIC PREDICTION SCORING (CTE + UPDATE ... FROM)
-- Scores all locked predictions for a completed over inside a single
-- SQL transaction: 10 pts exact bucket, 3 pts adjacent, 0 pts otherwise.
WITH over_result AS (
    SELECT
        match_id,
        loop_number,
        innings,
        over_number,
        SUM(runs_batter + runs_extras)::SMALLINT AS actual_runs,
        CASE
            WHEN SUM(runs_batter + runs_extras) <= 5 THEN '0-5'
            WHEN SUM(runs_batter + runs_extras) <= 10 THEN '6-10'
            ELSE '11+'
        END AS actual_bucket
    FROM balls
    WHERE match_id = $1
      AND loop_number = $2
      AND innings = $3
      AND over_number = $4
    GROUP BY match_id, loop_number, innings, over_number
)
UPDATE predictions p
SET
    status = 'scored',
    actual_runs = r.actual_runs,
    points = CASE
        WHEN p.bucket = r.actual_bucket THEN 10
        WHEN (p.bucket = '0-5'  AND r.actual_bucket = '6-10')
          OR (p.bucket = '6-10' AND r.actual_bucket IN ('0-5', '11+'))
          OR (p.bucket = '11+'  AND r.actual_bucket = '6-10') THEN 3
        ELSE 0
    END,
    scored_at = NOW()
FROM over_result r
WHERE p.match_id = r.match_id
  AND p.loop_number = r.loop_number
  AND p.innings = r.innings
  AND p.over_number = r.over_number
  AND p.status = 'locked'
RETURNING p.id, p.user_id, p.bucket, p.actual_runs, p.points;


-- [Q3] ASK-THE-MATCH: BATTER STATS WITH PROOF (Returning Backing `seq`s)
-- Prevents hallucinated stats: code computes every number in SQL and
-- returns the exact ball `seq` array so the UI highlights proof beads.
SELECT
    batter,
    SUM(runs_batter)::INTEGER AS runs,
    COUNT(*) FILTER (WHERE extra_type IS NULL OR extra_type <> 'wide')::INTEGER AS balls_faced,
    COUNT(*) FILTER (WHERE runs_batter = 4)::INTEGER AS fours,
    COUNT(*) FILTER (WHERE runs_batter = 6)::INTEGER AS sixes,
    CASE
        WHEN COUNT(*) FILTER (WHERE extra_type IS NULL OR extra_type <> 'wide') = 0 THEN 0.0
        ELSE ROUND(
            (SUM(runs_batter)::NUMERIC * 100.0)
            / COUNT(*) FILTER (WHERE extra_type IS NULL OR extra_type <> 'wide'),
            1
        )
    END AS strike_rate,
    ARRAY_AGG(seq ORDER BY seq) AS proof_seqs
FROM balls
WHERE match_id = $1
  AND loop_number = $2
  AND LOWER(batter) LIKE '%' || LOWER($3) || '%'
GROUP BY batter
ORDER BY runs DESC;


-- [Q4] ASK-THE-MATCH: WICKET LOG WITH PROOF
SELECT
    seq,
    innings,
    over_number,
    legal_ball_number,
    batter,
    bowler,
    wicket_type,
    commentary
FROM balls
WHERE match_id = $1
  AND loop_number = $2
  AND is_wicket = TRUE
ORDER BY seq ASC;


-- [Q5] RUNNING SCORE PROGRESSION (Window Function: SUM OVER)
-- Computes cumulative runs & wickets ball-by-ball for worm charts & proof.
SELECT
    seq,
    innings,
    over_number,
    ball_in_over,
    (runs_batter + runs_extras) AS ball_runs,
    SUM(runs_batter + runs_extras) OVER (
        PARTITION BY match_id, loop_number, innings
        ORDER BY seq
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    )::INTEGER AS cumulative_runs,
    SUM(CASE WHEN is_wicket THEN 1 ELSE 0 END) OVER (
        PARTITION BY match_id, loop_number, innings
        ORDER BY seq
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    )::INTEGER AS cumulative_wickets
FROM balls
WHERE match_id = $1
  AND loop_number = $2
ORDER BY seq ASC;


-- [Q6] TRENDING QUESTIONS PER OVER (Ranked by Distinct Fans)
-- Groups approved messages sharing a normalized topic_key and links back
-- to the earliest message id for `?msg=<id>` deep-linking.
SELECT
    topic_key,
    COUNT(DISTINCT user_id)::INTEGER AS distinct_fans,
    COUNT(*)::INTEGER AS total_messages,
    MIN(id)::BIGINT AS anchor_message_id,
    (ARRAY_AGG(text ORDER BY created_at ASC))[1] AS sample_question
FROM chat_messages
WHERE match_id = $1
  AND loop_number = $2
  AND over_number = $3
  AND moderation_status = 'approved'
  AND topic_key IS NOT NULL
GROUP BY topic_key
HAVING COUNT(DISTINCT user_id) >= 1
ORDER BY distinct_fans DESC, total_messages DESC, anchor_message_id ASC
LIMIT 5;


-- [Q7] G2 INNINGS SUMMARY: TOP 3 HIGHLIGHT MOMENTS (Window Function)
-- Scores each delivery by match impact (wicket > 6 > 4) and picks top 3.
WITH ranked_moments AS (
    SELECT
        seq,
        over_number,
        legal_ball_number,
        batter,
        bowler,
        runs_batter,
        runs_extras,
        extra_type,
        is_wicket,
        wicket_type,
        commentary,
        (
            CASE WHEN is_wicket THEN 100 ELSE 0 END
            + CASE WHEN runs_batter = 6 THEN 60 WHEN runs_batter = 4 THEN 40 ELSE runs_batter * 2 END
        ) AS impact_score,
        ROW_NUMBER() OVER (
            ORDER BY
                (CASE WHEN is_wicket THEN 100 ELSE 0 END
                 + CASE WHEN runs_batter = 6 THEN 60 WHEN runs_batter = 4 THEN 40 ELSE runs_batter * 2 END) DESC,
                seq DESC
        ) AS rn
    FROM balls
    WHERE match_id = $1
      AND loop_number = $2
      AND innings = $3
)
SELECT
    seq,
    over_number,
    legal_ball_number,
    batter,
    bowler,
    runs_batter,
    is_wicket,
    wicket_type,
    impact_score,
    commentary
FROM ranked_moments
WHERE rn <= 3
ORDER BY impact_score DESC, seq ASC;
