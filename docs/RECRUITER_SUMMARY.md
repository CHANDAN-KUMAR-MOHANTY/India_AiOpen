# Krikbuzz Live — Recruiter & College Faculty Summary

Use this 1-page cheat sheet when presenting **Krikbuzz Live** in interviews or college viva evaluations.

---

## 30-Second Elevator Pitch
> **Krikbuzz Live** is a mobile-first real-time cricket match centre built with **TypeScript, Next.js, Node/Express, WebSockets, PostgreSQL, and Redis**. A live simulator persists deliveries with a monotonic sequence number and pushes them to every connected fan in under a second — with zero-loss reconnect replay, atomic prediction scoring, rate-limited & moderated chat, Dressing Room Debates with persuasion tracking, and a SQL-verified “Ask the Match” engine that prevents AI hallucinations by computing every number in PostgreSQL.

---

## Why This Project Stands Out to High-End Recruiters
1. **Real-Time Distributed Systems:** WebSocket hub with ordered reconnect replay, live-buffer deduplication, and Redis Pub/Sub ready to scale across 2+ API instances.
2. **PostgreSQL Engineering Rigor:** Normalized 3NF schema (10 tables), `CHECK`/`UNIQUE`/`FK` invariants, partial indexes, 4 analytical SQL views (`v_match_scoreboard`, `v_over_summaries`, `v_prediction_leaderboard`, `v_persuasion_leaderboard`), CTE + `UPDATE ... FROM` scoring, and `DENSE_RANK()` / `ROW_NUMBER()` window functions.
3. **Production AI Discipline:** Single pluggable LLM provider module with instant deterministic fallback when disabled/slow; zero-hallucination Ask-the-Match backed by SQL-computed numbers + proof bead highlighting.
4. **Honest Security & Reliability:** bcrypt password hashing, HS256 Bearer JWTs, server-enforced roles, parameterized SQL queries (zero SQL injection), Redis sliding-window rate limit (`429`), moderation (`422`), and secrets strictly in environment variables.
5. **Accessible, Thoughtful UX (“The Thread”):** Distinct geometric bead shapes (never color-only), polite ARIA wicket live-region announcements, plain list toggle, `prefers-reduced-motion`, PWA offline scorecard, and shareable PNG “I called it” cards.

---

## 5 Likely Interview / Viva Questions & Crisp Answers

**Q1. How do you guarantee fans don't miss or duplicate balls when their network drops?**
> Every ball gets a strictly increasing `seq` inside a Postgres transaction. On reconnect, the client sends `?since=<lastSeq>`. The server immediately buffers incoming live events, replays all DB rows with `seq > lastSeq` via an index scan on `(match_id, seq)`, then flushes buffered events filtered by `seq > lastSentSeq`.

**Q2. How do you stop the AI from making up cricket stats?**
> The LLM never calculates numbers. Code maps the question to a typed intent, runs parameterized SQL to compute every metric and collect backing `seq` IDs, refuses out-of-scope questions, and lets the user tap a button to highlight the exact proof beads in The Thread.

**Q3. Why separate `loop_number` from `seq` in the demo match?**
> The demo match loops forever so evaluators always see live cricket. `seq` never resets (protecting WebSocket replay ordering), while `loop_number` increments each new match loop and is part of the `UNIQUE (match_id, user_id, loop_number, innings, over_number)` constraint so predictions from Loop 1 and Loop 2 never collide.

**Q4. Why enforce rules in PostgreSQL if your backend already checks them?**
> Defense in depth. Under race conditions (e.g., two parallel requests trying to switch a debate twice or submit duplicate predictions), app-level checks can race — database `UNIQUE` and `CHECK` constraints guarantee correctness atomically.

**Q5. What breaks first at 100,000 fans?**
> Single-node WebSocket fanout and reconnect replay thundering herds on Postgres. We mitigate by sharding WS gateways behind a load balancer with pre-serialized frames, caching recent deliveries in Redis Streams, pooling DB connections with PgBouncer, and keeping LLM work strictly off the critical broadcast path.

---

## 2-Minute Live Demo Flow
1. Open `http://localhost:3000` — show **The Thread** receiving live beads, pinned scoreboard, and over knots.
2. Sign up as a new fan (prove signup always assigns `'fan'`).
3. Tap the **6 empty beads** above the latest ball to lock a prediction (`0-5`, `6-10`, or `11+`).
4. Open **Chat** — show rate limit (`429`) and word-filter moderation (`422`), plus Trending `?msg=<id>` deep-link.
5. Open **Ask** — ask *“What is the current score?”* and click **Highlight proof beads →**; then ask *“Who will win tomorrow?”* to prove explicit refusal.
6. Open **Ranks** — show separate Prediction vs Persuasion leaderboards, **“I called it”** PNG card, and **G2 Top 3 Highlights**.
7. Open `sql/schema.sql` and `sql/queries.sql` — walk through the `CHECK` constraints, partial indexes, CTE `UPDATE ... FROM`, and `DENSE_RANK()` view.
