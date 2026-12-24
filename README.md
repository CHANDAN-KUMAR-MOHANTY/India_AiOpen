# Krikbuzz Live — The Thread

A mobile-first live cricket match centre built with TypeScript, Next.js, Express, WebSockets, PostgreSQL, and Redis. Follow each delivery as a bead in **The Thread**, predict the next over, join moderated fan chat and debates, and ask questions answered from stored match data.

The demo simulator writes each delivery to PostgreSQL before broadcasting it. WebSocket reconnects replay missed deliveries in sequence, and optional AI commentary arrives separately so the live feed never waits for the model.

## What’s inside

- **Live match centre:** pinned scoreboard, ball-by-ball Thread, over knots, wicket breaks, and a plain-list alternative.
- **Reconnect replay:** ordered catch-up from the last seen sequence, buffering live deliveries while replay runs, then duplicate suppression.
- **Predictions:** one prediction per fan per over, locked on the first delivery, with exact and adjacent-bucket scoring.
- **Fan features:** moderated and rate-limited chat, reactions, allowlisted photo moments, trending questions, and Dressing Room Debates.
- **Ask the Match:** SQL-derived answers with proof delivery sequences; unsupported questions are explicitly refused.
- **Ranks and match story:** separate prediction and persuasion leaderboards, shareable “I called it” cards, wicket notifications, and a three-highlight innings brief.
- **Offline shell:** installable PWA with a cached match snapshot and service-worker shell.

## Architecture

```mermaid
flowchart LR
    Web["Next.js PWA :3000"] -->|"REST + WebSocket"| API["Express + ws :4000"]
    API --> PG[("PostgreSQL / PGlite")]
    API -.-> Redis["Redis Pub/Sub + shared rate limits"]
    API -.-> LLM["LLM provider module"]
```

| Area | Stack | Responsibility |
| --- | --- | --- |
| `web/` | Next.js 15, React 19, TypeScript | The Thread UI, PWA, match questions, chat, and ranks |
| `server/` | Express 4, `ws`, TypeScript | REST API, authentication, simulator, replay, and feature services |
| `sql/` | PostgreSQL DDL and views | Data integrity, scoreboard and over aggregates, leaderboards |
| Database | PostgreSQL or PGlite | Authoritative delivery log and application data |
| Event bus | Redis Pub/Sub or in-process bus | Cross-instance delivery and feature-event fanout |

`server/src/ai/llmProvider.ts` is the single provider boundary for optional Gemini/OpenAI integrations. The app works with `LLM_ENABLED=false`; database queries, not the LLM, compute match statistics.

## Run locally

### Prerequisites

- Node.js 22 or compatible current Node.js
- npm
- Docker only if using the PostgreSQL + Redis option

### Quick start (embedded PGlite)

In two PowerShell terminals:

```powershell
cd server
npm.cmd install
npm.cmd run dev
```

```powershell
cd web
npm.cmd install
npm.cmd run dev
```

Open [http://localhost:3000](http://localhost:3000). With no `DATABASE_URL`, the server uses PGlite. On first startup it applies the SQL schema/views and seeds the `demo` match and admin account.

For convenience, `.\start_local.ps1` launches the local services and `.\health_check.ps1` checks their status.

### PostgreSQL + Redis with Docker

Copy `.env.example` to `.env`, update the local credentials, then start the data services:

```powershell
docker compose up -d postgres redis
```

To run the complete container stack, including two API instances:

```powershell
docker compose --profile full up --build
```

The production-oriented Docker Compose and Caddy configuration are in `docker-compose.prod.yml` and `deploy/Caddyfile`. Review and supply strong environment-specific secrets before deployment; the checked-in development defaults are not production credentials.

## Environment configuration

The backend reads environment variables (see `.env.example` and `server/src/config/env.ts`):

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string; unset selects PGlite |
| `USE_PGLITE` / `PGLITE_DIR` | Select and configure embedded PGlite |
| `JWT_SECRET` | JWT signing secret; required in production |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Seeded administrator account |
| `REDIS_ENABLED` / `REDIS_URL` | Enable shared Pub/Sub and rate limiting |
| `DEMO_SIMULATOR_ENABLED` | Run the demo delivery simulator on this API instance |
| `LLM_ENABLED` / `LLM_PROVIDER` / `LLM_API_KEY` | Optional AI features |
| `PHOTO_UPLOAD_ALLOWLIST` / `UPLOAD_DIR` | Test-account photo access and local storage |

The web app accepts `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL`; defaults target `localhost:4000`.

## API contract

| Method and path | Access | Behavior |
| --- | --- | --- |
| `GET /api/health` | Public | `{ "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{email,password,name}` → `{token,user}`; signup role is always `fan` |
| `POST /api/auth/login` | Public | `{email,password}` → `{token,user}` |
| `GET /api/matches` | Public | Match list and current-loop scoreboard |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Every stored ball with `seq > since`, in ascending order |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Ordered replay, then live ball events with increasing `seq` |
| `POST /api/matches/:id/predictions` | Bearer | `{innings,over,bucket}` where bucket is `0-5`, `6-10`, or `11+` |
| `GET /api/matches/:id/leaderboard` | Public | Prediction leaderboard |
| `POST /api/matches/:id/chat` | Bearer | `{text}`; 5 messages per 10 seconds, moderated |
| `POST /api/matches/:id/ask` | Public | `{question}` → `{answer,...}` with data-backed proof |
| `POST /api/matches/:id/simulate` | Admin | Deliver a simulator ball; supports deterministic test overrides |

Additional signature routes provide over summaries, moments, reactions, photos, trending topics, debates, persuasion ranks, and innings summaries. See `server/src/routes/matchRoutes.ts` for the complete route list and validation.

## Match and replay rules

- The demo match has ID `demo`; its simulator delivers at least one ball every three seconds.
- A transaction locks the match row, assigns a monotonically increasing per-match `seq`, inserts the ball, and advances the match cursor. Loop rollover changes `loop_number`, never `seq`.
- Wides and no-balls add runs but do not consume a legal ball. Scoreboard and over statistics are calculated from stored deliveries.
- On WebSocket connection, the server buffers incoming live balls while it reads all rows after the client’s `since` sequence. It sends replay first, then sorted buffered events newer than the last delivered sequence.
- The browser tracks seen sequence numbers and reconnects using its highest sequence, avoiding duplicates while catching up after interruptions.
- Ask-the-Match maps a question to a supported query intent, computes numbers from SQL, and returns proof sequences. Optional AI may phrase verified facts, but does not calculate statistics; unsupported or unavailable data is refused.

## Development and verification

Backend:

```powershell
cd server
npm.cmd run build
npm.cmd test
```

Frontend:

```powershell
cd web
npm.cmd run build
```

The backend test phases cover authentication and schema constraints, 50-client WebSocket fanout and replay, prediction locking/scoring, chat and AI fallback, and signature features.

## Project map

```text
server/src/
  ai/          LLM provider boundary
  config/      Environment configuration
  db/          PostgreSQL/PGlite access, migrations, seed
  middleware/  Authentication and error handling
  routes/      REST API
  services/    Match, simulator, prediction, chat, Ask, and signature logic
  ws/          WebSocket replay and live delivery
web/src/
  app/         Next.js page, layout, and design system
  components/  Scoreboard, Thread, chat, Ask, ranks, moments, and auth
  lib/         API client, types, and reconnecting match-stream hook
sql/           Schema, seed data, analytical views, and example queries
docs/          Architecture, SQL deep dive, deployment, and project summary
```

## Deployment and scale notes

Deployment guidance is in [`docs/AWS_DEPLOYMENT.md`](docs/AWS_DEPLOYMENT.md) and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). See [`docs/SQL_DEEP_DIVE.md`](docs/SQL_DEEP_DIVE.md) for the schema and query walkthrough and [`docs/RECRUITER_SUMMARY.md`](docs/RECRUITER_SUMMARY.md) for a concise project overview. At 100,000 concurrent fans, WebSocket fanout and per-connection memory are expected to become the first pressure points, followed by reconnect replay load on PostgreSQL, database connection/write pressure, and hot Redis Pub/Sub fanout. The architecture notes describe gateway sharding, replay caching, connection pooling, and event-bus scaling options.
