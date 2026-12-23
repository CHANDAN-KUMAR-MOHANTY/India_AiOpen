# Krikbuzz Live — SQL Deep Dive (Recruiter & Faculty Guide)

Krikbuzz Live treats **PostgreSQL as the single source of truth** for integrity, ordering, analytics, and anti-hallucination verification. All SQL lives in the top-level [`sql/`](../sql/) folder so reviewers can inspect it in one place.

---

## 1. Schema Design (3NF, 10 Core Tables)

File: [`sql/schema.sql`](../sql/schema.sql)

```mermaid
erDiagram
    USERS ||--o{ PREDICTIONS : places
    USERS ||--o{ CHAT_MESSAGES : sends
    USERS ||--o{ REACTIONS : reacts
    USERS ||--o{ PHOTOS : uploads
    USERS ||--o{ DEBATE_VOTES : casts
    USERS ||--o{ DEBATE_SWITCHES : switches
    MATCHES ||--o{ BALLS : records
    MATCHES ||--o{ PREDICTIONS : tracks
    MATCHES ||--o{ CHAT_MESSAGES : hosts
    MATCHES ||--o{ DEBATES : sparks
    DEBATES ||--o{ DEBATE_VOTES : collects
    DEBATES ||--o{ DEBATE_SWITCHES : audits
```

### Database-Enforced Business Rules (Zero Trust in Frontend)
| Rule | SQL Enforcement Mechanism |
| :--- | :--- |
| Only `fan` or `admin` roles exist | `CHECK (role IN ('fan', 'admin'))` |
| Case-insensitive unique emails | `UNIQUE INDEX idx_users_email_ci ON users (LOWER(email))` |
| Wides & no-balls are **not** legal balls | `chk_balls_legal_extra CHECK ((extra_type IN ('wide','no_ball') AND is_legal = FALSE AND legal_ball_number IS NULL) OR ...)` |
| Monotonic delivery sequence per match | `UNIQUE (match_id, seq)` + `FOR UPDATE` row lock inside transaction |
| One prediction per fan per over per **loop** | `UNIQUE (match_id, user_id, loop_number, innings, over_number)` |
| Only valid prediction buckets & scores | `CHECK (bucket IN ('0-5','6-10','11+'))` and `CHECK (points IN (0,3,10))` |
| Max **one** switch per fan per debate | `UNIQUE (debate_id, user_id)` on `debate_switches` |
| Switch must actually change sides | `CHECK (from_side <> to_side)` |
| **No self-persuasion points** | `CHECK (persuaded_by_user_id IS NULL OR persuaded_by_user_id <> user_id)` |

---

## 2. Indexing Strategy & Complexity

| Index | Table | Query Accelerated | Complexity |
| :--- | :--- | :--- | :--- |
| `idx_balls_replay` | `balls(match_id, seq)` | Zero-loss WS reconnect replay (`seq > $2 ORDER BY seq`) | $O(\log N + k)$ index scan |
| `idx_balls_loop_innings_over` | `balls(match_id, loop_number, innings, over_number, seq)` | Over knot summaries & prediction scoring | Avoids full table scan |
| `idx_balls_wickets` | Partial index `WHERE is_wicket = TRUE` | Instant wicket history & Ask-the-Match queries | Tiny index footprint |
| `idx_predictions_scoring` | Partial index `WHERE status = 'locked'` | Scores only pending predictions at over end | $O(\text{pending})$ |
| `idx_chat_trending` | Partial index `WHERE moderation_status='approved' AND topic_key IS NOT NULL` | Per-over Trending grouping | Excludes blocked spam |

---

## 3. Advanced SQL Patterns Showcased

File: [`sql/views.sql`](../sql/views.sql) and [`sql/queries.sql`](../sql/queries.sql)

1. **CTEs + Conditional Aggregations (`FILTER`)** — `v_match_scoreboard` computes exact runs, wickets, legal balls, cricket overs string (`(legal / 6) || '.' || (legal % 6)`), and safe-division run rate strictly from stored deliveries.
2. **Atomic Scoring with CTE + `UPDATE ... FROM`** — `PredictionService.scoreCompletedOver()` aggregates actual over runs and assigns `10` (exact), `3` (adjacent), or `0` points to every locked prediction in **one atomic SQL statement**.
3. **Window Functions (`DENSE_RANK()`)** — Both `v_prediction_leaderboard` and `v_persuasion_leaderboard` rank fans independently with proper tie handling.
4. **Running Totals (`SUM(...) OVER`)** — Cumulative runs & wickets ball-by-ball progression in `sql/queries.sql` (`[Q5]`).
5. **Impact Ranking (`ROW_NUMBER()`)** — G2 Innings Summary extracts the top 3 highlights (`wicket=100`, `six=60`, `four=40`) directly in PostgreSQL (`[Q7]`).
6. **Auditability with `ARRAY_AGG(seq ORDER BY seq)`** — Ask-the-Match returns exact proof ball sequences alongside every computed stat.

---

## 4. `EXPLAIN ANALYZE` Quick Reference (for Viva/Demo)

Run in `psql` or pgAdmin after loading demo balls:
```sql
EXPLAIN ANALYZE
SELECT seq, batter, bowler, runs_batter, runs_extras, is_wicket
FROM balls
WHERE match_id = 'demo' AND seq > 10
ORDER BY seq ASC;
```
Look for **`Index Scan using idx_balls_replay on balls`** instead of `Seq Scan` — proving why the composite `(match_id, seq)` index guarantees fast reconnect replay even as ball history grows.
