# Krikbuzz Live — The Thread

A mobile-first live cricket match centre built with **TypeScript throughout** (`Next.js`, `Node.js`, `Express`, `ws`, `PostgreSQL`, and `Redis`) — featuring **zero-loss WebSocket replay**, **database-enforced prediction & debate integrity**, **rate-limited moderated chat**, **SQL-verified “Ask the Match”** with proof beads, and a pluggable **AI provider module** that gracefully degrades when turned off.

> *Repository conventions, Windows helper scripts, and documentation structure inspired by `E:\SOA_S52\SDP_48` and `SkillEX_4\bankjwtauth`.*

---

## 1. Architecture & Port Allocation

```mermaid
flowchart TB
    Web["Next.js PWA — The Thread<br/>(Port 3000)"]
    API1["Express + WebSocket Server (api-1)<br/>(Port 4000 · Demo Simulator ON)"]
    API2["Express + WebSocket Server (api-2)<br/>(Port 4001 · Multi-instance Ready)"]
    Redis["Redis 7<br/>(Port 6379 · Pub/Sub + 5/10s Rate Limit)"]
    PG[("PostgreSQL 16<br/>(Port 5432 · Schema, Views, Indexes)")]
    LLM["Pluggable LLM Provider<br/>(mock / gemini / openai)"]

    Web -->|REST + WS /ws?matchId&since| API1
    Web -.->|Load Balanced| API2
    API1 <--> Redis
    API2 <--> Redis
    API1 <--> PG
    API2 <--> PG
    API1 -.->|Async Commentary / Mod / Phrasing| LLM
```

| Module | Port | Technology Stack | Responsibilities |
| :--- | :--- | :--- | :--- |
| **`web/`** | `3000` | Next.js 15, React 19, TypeScript, PWA | Mobile-first **The Thread** UI, plain list view, accessible live region, offline scorecard |
| **`server/` (api-1)** | `4000` | Express 4, `ws`, TypeScript, Zod, bcrypt, JWT | REST API contract, WebSocket replay hub, demo simulator, AI provider, signature features |
| **`server/` (api-2)** | `4001` | Express 4, `ws`, TypeScript | Optional 2nd instance sharing Redis Pub/Sub & rate limits via Docker Compose |
| **`postgres`** | `5432` | PostgreSQL 16 (or embedded PGlite for zero-Docker tests) | 10 normalized 3NF tables, 4 analytical views, CTE/window queries, constraints & indexes |
| **`redis`** | `6379` | Redis 7 | Multi-instance WebSocket fanout & distributed sliding-window chat rate limiter |

---

## 2. Repository Structure

```text
India_AiOpen/
├── sql/                        # Highlighted SQL showcase (inspect first!)
│   ├── schema.sql              # 3NF DDL: 10 tables, CHECK/UNIQUE/FK constraints, indexes
│   ├── views.sql               # Scoreboard, Over Knots, Prediction & Persuasion leaderboards
│   ├── queries.sql             # Annotated CTEs, window functions, Ask-the-Match & G2 queries
│   └── seed.sql                # Structural seed + pgAdmin verification queries
├── server/                     # Node.js + Express + ws backend (TypeScript)
│   ├── src/config/env.ts       # Centralized env config (zero hardcoded prod secrets)
│   ├── src/db/                 # Dual driver (pg Pool + PGlite WASM), migrations, seed
│   ├── src/ai/llmProvider.ts   # Single pluggable LLM module (mock/gemini/openai + fallback)
│   ├── src/services/           # auth, match, simulator, pubsub, predictions, rateLimiter, chat, ask, signature
│   ├── src/routes/             # Express route handlers matching exact contract
│   ├── src/ws/wsHub.ts         # Zero-loss ordered replay + live buffering + seq dedupe
│   └── tests/                  # Automated phase test suites (unit, contract, 50-client WS)
├── web/                        # Next.js mobile-first PWA ("The Thread")
│   ├── public/                 # manifest.json, icon.svg, sw.js (offline scorecard)
│   └── src/
│       ├── lib/                # API client, types, useMatchStream WS replay hook
│       └── components/         # Scoreboard, ThreadView, MomentSheet, ChatPanel, AskPanel, RanksPanel, AuthModal
├── docs/
│   ├── ARCHITECTURE.md         # Reconnect replay, anti-hallucination, 100k fans & AWS/Vercel plan
│   ├── SQL_DEEP_DIVE.md        # ER diagram, constraints, indexes, EXPLAIN notes
│   └── RECRUITER_SUMMARY.md    # 1-page interview & college viva cheat sheet
├── docker-compose.yml          # Postgres + Redis (+ optional full 2-instance profile)
├── health_check.ps1            # Color-coded port + /api/health status checker
├── start_local.ps1             # One-click local dev launcher
└── .env.example                # Safe environment variable template
```

---

## 3. Required API & WebSocket Contract

| Method / Path | Auth | Contract Behavior |
| :--- | :--- | :--- |
| `GET /api/health` | Public | Returns `{ "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{email, password, name}` → `{ "token", "user" }` (always creates role `fan`) |
| `POST /api/auth/login` | Public | `{email, password}` → `{ "token", "user" }` (Bearer JWT) |
| `GET /api/matches` | Public | Lists matches with live scoreboard from `v_match_scoreboard` |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{ "balls": [...] }` with every ball strictly after `seq` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Ordered replay + live stream; every ball JSON has `"type": "ball"` and increasing `seq` |
| `POST /api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` (`0-5`, `6-10`, `11+`); rejects late/duplicate with `409` |
| `GET /api/matches/:id/leaderboard` | Public | Prediction leaderboard via SQL `DENSE_RANK()` view |
| `POST /api/matches/:id/chat` | Bearer | `{text}`; 5 msgs/10s (`429`), AI/word-filter moderation (`422`) |
| `POST /api/matches/:id/ask` | Public | `{question}` → `{ "answer", "refused", "proofSeqs" }` (SQL-computed only) |
| `POST /api/matches/:id/simulate` | Admin | Delivers a ball (supports optional deterministic override for testing) |

**Signature Endpoints:** `/trending`, `/debates`, `/debates/:debateId/vote`, `/persuasion-leaderboard`, `/summary` (G2 top 3 highlights), `/balls/:seq/moment`, `/balls/:seq/reactions`, `/balls/:seq/photos` (allowlisted test accounts only).

---

## 4. SQL Highlights (Why Recruiters & Faculty Love This Build)

Explore [`docs/SQL_DEEP_DIVE.md`](docs/SQL_DEEP_DIVE.md) for the full ER diagram and `EXPLAIN ANALYZE` notes. Highlights include:
- **Database-enforced cricket & game rules:** `CHECK` constraints prevent wides/no-balls from counting as legal balls, prevent self-persuasion points, and restrict roles/buckets/scores.
- **Cross-loop uniqueness:** `UNIQUE (match_id, user_id, loop_number, innings, over_number)` isolates looping demo matches while `seq` never resets.
- **CTE + `UPDATE ... FROM`:** Atomic prediction scoring (`10` exact / `3` adjacent / `0` miss) in a single SQL statement.
- **Window functions:** `DENSE_RANK()` for **separate** Prediction and Persuasion leaderboards, `ROW_NUMBER()` for G2 top 3 impact highlights, and `SUM() OVER` for running score progressions.
- **Zero-hallucination Ask:** `ARRAY_AGG(seq ORDER BY seq)` backs every computed answer with clickable proof beads in the UI.

---

## 5. Quick Start

### Option A: Zero-Docker Instant Run (Uses Embedded Real PostgreSQL via PGlite)
```powershell
# 1. Backend (port 4000)
cd server
npm.cmd install
npm.cmd run dev

# 2. Frontend (port 3000) in a second terminal
cd web
npm.cmd install
npm.cmd run dev
```
*(Or simply run `.\start_local.ps1` and check status with `.\health_check.ps1`.)*

### Option B: Docker PostgreSQL + Redis (Full 2-Instance Ready)
```powershell
cp .env.example .env
docker compose up -d postgres redis
# Optional full 2-instance stack (ports 4000, 4001, 3000):
docker compose --profile full up --build
```

---

## 6. End-to-End Verification Guide (`curl`)

```bash
# 1. Health check
curl http://localhost:4000/api/health

# 2. Fan signup (always creates role: "fan")
curl -X POST http://localhost:4000/api/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"email":"fan@example.com","password":"Password@123","name":"Virat Fan"}'

# 3. Live balls replay
curl "http://localhost:4000/api/matches/demo/balls?since=0"

# 4. Ask the match (SQL-verified + proofSeqs)
curl -X POST http://localhost:4000/api/matches/demo/ask \
  -H "Content-Type: application/json" \
  -d '{"question":"What is the current score?"}'

# 5. Ask an unanswerable question (explicit refusal, no hallucination)
curl -X POST http://localhost:4000/api/matches/demo/ask \
  -H "Content-Type: application/json" \
  -d '{"question":"Who will win tomorrow?"}'
```

---

## 7. Automated Test Suite

Run all backend tests (executed against real PostgreSQL SQL via PGlite):
```powershell
cd server
npm.cmd run build
npm.cmd test
```

Tests verify:
- **Phase 1 (Foundation):** `/api/health`, signup always `'fan'`, bcrypt password hashing, duplicate email `409`, Bearer JWT validation, admin `403`/`200` enforcement, SQL `CHECK` constraints.
- **Phase 2 (Live Feed):** **50 concurrent WebSocket clients** receiving every ball in **< 1 second**, zero-loss reconnect replay with `?since=`, exact wide/no-ball scoreboard math, and loop rollover keeping `seq` monotonic.
- **Phase 3 (Predictions):** Late/started over rejection (`409`), duplicate rejection (`409`), atomic `10`/`3`/`0` scoring, `DENSE_RANK()` leaderboard, cross-loop isolation.
- **Phase 4 (Chat & AI):** 5 msgs/10s rate limit (`429`), moderation (`422` via word filter when LLM off), async template commentary, Ask-the-Match proof `seq`s & refusal with **LLM switched OFF**.
- **Phase 6 (Signature):** Trending `?msg=<id>`, Dressing Room Debates (1 switch, persuasion point, no self-points, separate leaderboard, neutral summary), allowlisted photos (`403` vs `201`), G2 top 3 highlights.

---

## 8. Documentation Index
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Reconnect replay, preventing invented stats, 100k fans scaling analysis, and Vercel + AWS deployment blueprint.
- [`docs/SQL_DEEP_DIVE.md`](docs/SQL_DEEP_DIVE.md) — ER diagram, database invariants, indexing, and `EXPLAIN ANALYZE` notes.
- [`docs/RECRUITER_SUMMARY.md`](docs/RECRUITER_SUMMARY.md) — Elevator pitch, interview Q&A, and 2-minute live demo script.
