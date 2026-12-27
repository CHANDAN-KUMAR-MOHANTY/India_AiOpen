# Krikbuzz Live — Architecture

## Runtime architecture

The deployed application currently uses two independent Vercel projects:

```mermaid
flowchart LR
    Browser["Browser / PWA"] --> Web["web project\nNext.js"]
    Web -->|"NEXT_PUBLIC_API_URL\n/api/*"| API["krikbuzz-api project\nExpress"]
    API --> Neon[("Neon PostgreSQL")]
    API --> Redis["Redis"]
    API --> Blob["Vercel Blob"]
    API --> Sportmonks["Sportmonks"]
    Daemon["Demo simulator daemon"] -->|"Signed simulator call"| API
```

### Frontend

The `web` project contains the login/signup journey, match centre, The Thread, scorecard, chat, Ask, predictions, debates and ranks.

### Backend

The `krikbuzz-api` project contains the Express REST API, Neon database access, Sportmonks sync, demo delivery, and serverless HTTP handlers.

### Background demo simulator

A Vercel daemon calls the protected `/api/cron/simulator` route every 2.5 seconds. This is an implementation detail of Vercel and keeps the demo match active without an in-memory `setInterval` inside serverless requests.

## Live data flow

```mermaid
sequenceDiagram
    participant Browser
    participant Frontend
    participant API
    participant Sportmonks
    participant DB

    Browser->>Frontend: Open live match centre
    Frontend->>API: GET /api/matches
    Frontend->>API: GET /api/live-matches
    Frontend->>API: POST /api/matches/sportmonks-id/sync
    API->>Sportmonks: Fetch fixture details
    API->>DB: Persist fixture and deliveries
    Frontend->>API: Poll match and ball endpoints
    API->>DB: Read current score and balls
    API-->>Frontend: Match, scorecard and delivery data
```

## Data model

The main entities are:

- `users`
- `matches`
- `sportmonks_matches`
- `balls`
- `predictions`
- `chat_messages`
- `reactions`
- `photos`
- `debates`
- `debate_votes`
- `debate_switches`

Every delivery belongs to a match and has a monotonically increasing `seq`.

Demo matches use `loop_number` for innings-loop isolation. Provider matches use loop 1 and provider source IDs for deduplication.

## Match summary consistency

The match summary API combines:

- match cursor fields in `matches`,
- the active Provider innings snapshot,
- PostgreSQL aggregate views,
- Sportmonks match association metadata.

For demo matches, the SQL scoreboard is authoritative.

For provider matches, provider innings totals are provider-authoritative and stored delivery totals are used to compute additional Thread state. The `deliveryFeedBehind` flag warns where provider totals exceed locally imported delivery totals.

## Delivery ingestion

For each Sportmonks delivery:

1. Validate innings 1 or 2.
2. Validate batter/bowler runs and known extra values.
3. Generate a monotonic database sequence.
4. Check `source_ball_id` for duplicate provider events.
5. Insert into `balls`.
6. Update match cursor fields.
7. Publish a live event to the in-process or Redis bus.

This prevents the same provider event from being imported twice.

## Provider scorecard

`LivePoller.getScorecard()` returns the latest provider snapshot:

- Playing XI,
- innings totals,
- batting figures,
- bowling figures,
- sync timestamp.

The snapshot is refreshed during fixture sync and polling.

Demo matches use a demo-specific Playing XI and SQL-backed innings totals.

## Frontend live updates

The Vercel frontend uses HTTP polling:

- match summaries refresh every five seconds,
- fixture discovery refreshes in the UI,
- match balls poll every 2.5 seconds,
- side data refreshes after match actions,
- the browser caches an offline snapshot.

HTTP polling avoids requiring persistent WebSockets on serverless functions.

## Standalone WebSocket replay

The standalone server deployment retains `server/src/ws/wsHub.ts`.

When a client reconnects:

1. The socket starts buffering live events.
2. PostgreSQL returns rows with `seq > lastSeenSeq`.
3. Missed balls are replayed first.
4. Buffered balls are ordered and deduplicated.
5. `replay_complete` confirms the replay position.

This protects against mobile reconnect gaps and duplicate deliveries.

## Database invariants

Important constraints include:

- unique player/reaction combinations,
- unique debate switch per fan,
- unique predictions by match/user/loop/innings/over,
- positive/valid sequence numbers,
- legal-ball 1–6 ranges,
- valid extra and wicket types,
- foreign-key integrity.

## Scale limits

The first Vercel-specific limits are:

- serverless cold starts,
- Hobby function duration,
- HTTP polling fanout,
- daemon resource usage,
- provider rate limits,
- database connection pressure.

The always-on container/AWS design is better for native WebSockets and 100,000+ simultaneous connections.

## Alternative AWS deployment

The repository includes AWS EC2/Docker assets:

- Dockerized API,
- PostgreSQL,
- Redis,
- Caddy,
- two API instances,
- Elastic-IP/domain instructions.

AWS is an available deployment option, but it is not the current live Vercel deployment.
