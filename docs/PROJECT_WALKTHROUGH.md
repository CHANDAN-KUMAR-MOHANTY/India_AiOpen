# Krikbuzz Live — Interview and AccioMatrix Walkthrough

**PDF:** [`PROJECT_WALKTHROUGH.pdf`](./PROJECT_WALKTHROUGH.pdf)

Use this guide before a code walkthrough or viva. It explains the project at three levels:

1. what the application does,
2. how it is implemented,
3. why important engineering decisions were made.

## One-sentence introduction

**Krikbuzz Live is a full-stack real-time cricket match centre that combines demo cricket, live Sportmonks fixtures, ball-by-ball Threads, SQL-verified statistics, predictions, moderated chat, and fan rankings.**

## 30-second pitch

> I built Krikbuzz Live as a mobile-first cricket application using TypeScript, Next.js, Express, PostgreSQL, Redis, Vercel, and the Sportmonks API. The app has authentication, separate live and demo matches, player scorecards, delivery-by-delivery match Threads, over predictions, moderated fan chat, Dressing Room Debates, and an Ask-the-Match feature that calculates every answer in SQL rather than allowing an AI to invent statistics. The production frontend and API are deployed as separate Vercel projects, while Neon PostgreSQL stores the authoritative application state.

## What the application does

### User journey

1. A visitor opens the application and sees signup/login.
2. Signup creates a fan account. Login returns a JWT.
3. The fan is taken to `/home`.
4. The home page shows:
   - the continuously simulated `demo` match,
   - live Sportmonks fixtures,
   - upcoming Sportmonks fixtures.
5. Selecting a match opens `/matches/<matchId>`.
6. Inside the match, the user can see:
   - the Thread,
   - score and overs,
   - Playing XI,
   - batting and bowling figures,
   - chat,
   - Ask the Match,
   - predictions,
   - rankings,
   - reactions and moments.

### Demo mode

The demo match has ID `demo`.

- It is not Sportmonks data.
- A Vercel daemon calls a protected API route.
- The simulator creates realistic balls.
- It inserts deliveries transactionally into PostgreSQL.
- It advances innings, overs and loops.
- Wides and no-balls do not consume legal balls.

Demo mode ensures the application always has a match to demonstrate, even if no live match is available.

### Real live mode

Sportmonks supplies real fixture data.

Its integration provides:

- team names,
- team logos,
- fixtures,
- innings totals,
- Playing XI,
- batting figures,
- bowling figures,
- delivery events.

Provider matches use IDs such as `sportmonks-71112`. This keeps real matches separate from the demo match and from every other fixture.

## Deployed architecture

```mermaid
flowchart LR
    Browser["Browser / PWA"] --> Web["Next.js frontend\nweb-roan-sigma-18.vercel.app"]
    Web -->|"REST API polling"| API["Express API\nkrikbuzz-api-five.vercel.app"]
    API --> Neon[("Neon PostgreSQL")]
    API --> Redis["Redis"]
    API --> Blob["Vercel Blob"]
    API --> Sportmonks["Sportmonks API"]
    Daemon["Vercel demo daemon"] -->|"Signed simulator calls"| API
```

### Frontend

The frontend is in `web/`.

Important areas:

- `web/src/app/page.tsx`: authentication entry page.
- `web/src/app/home/page.tsx`: match selection.
- `web/src/app/matches/[id]/page.tsx`: match route.
- `web/src/components/MatchExperience.tsx`: match experience for demo and provider matches.
- `web/src/components/ThreadView.tsx`: ball Thread display.
- `web/src/components/Scoreboard.tsx`: score and connection state.
- `web/src/components/ScorecardPanel.tsx`: Playing XI and player figures.
- `web/src/lib/useMatchStream.ts`: match-specific ball polling and state isolation.
- `web/src/lib/api.ts`: API base URL and authenticated requests.

### Backend

The backend is in `server/`.

Important areas:

- `server/src/app.ts`: Express application setup.
- `server/src/routes/matchRoutes.ts`: REST routes.
- `server/src/db/database.ts`: PostgreSQL/PGlite abstraction.
- `server/src/db/migrate.ts`: SQL migrations.
- `server/src/db/seed.ts`: demo match and admin seeding.
- `server/src/services/`
- `server/src/ws/wsHub.ts`: standalone WebSocket replay support.
- `server/src/vercel.ts`: serverless runtime.
- `server/vercel.json`: API routing and daemon configuration.

### Data

Neon PostgreSQL is the deployed source of truth.

PGlite provides embedded local PostgreSQL for development and tests.

Redis provides shared Pub/Sub and rate-limit support when enabled.

Vercel Blob stores uploaded photos in serverless deployments.

## Data model

The main tables are:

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

The most important table is `balls`.

Every delivery has:

- a match ID,
- a monotonically increasing `seq`,
- loop, innings and over numbers,
- batting and bowling teams,
- batter and bowler,
- runs,
- extras,
- wicket status,
- provider source ID,
- commentary.

## Monotonic delivery sequence

The system uses:

- `seq` to never reset,
- `loop_number` to separate repeating demo loops.

For a demo match:

- `seq` is still 1, 2, 3, 4 as loops repeat,
- `loop_number` becomes 2, 3, 4 for new demo loops.

This allows replay and historical delivery data without reuse or duplicate sequence numbers.

When provider deliveries are imported:

- `source_ball_id` contains the Sportmonks external delivery ID,
- the database checks for an existing source ID,
- duplicate provider events are not inserted twice.

## Live score refresh

The live-refresh worker calls `/api/cron/live`.

That route:

1. finds already-attached live/provider matches,
2. fetches fresh fixture details,
3. persists the latest snapshot,
4. imports only new deliveries,
5. updates match cursors,
6. refreshes completed-over predictions,
7. publishes match-update events.

The frontend also polls `/api/matches` and per-match `/balls` endpoints every few seconds.

API responses use `no-store` caching so stale scores are not returned from HTTP caches.

## Match-specific Threads

Every match now uses a separate local cache and delivery state keyed by `matchId`.

The browser:

- clears ball state when `matchId` changes,
- resets its `seenSeq` set,
- loads only the selected match cache,
- polls only the selected match's ball endpoint,
- keeps the demo sequence separate from provider sequences.

This prevents one match's Thread, replay position or cached balls from appearing on another match.

## WebSocket replay

The standalone server includes a WebSocket hub for:

- replaying missed balls,
- live ball fanout,
- reconnecting with `since=<sequence>`,
- event buffering during replay,
- sequence deduplication.

The current Vercel frontend mainly uses HTTP polling because serverless functions do not maintain an always-open application process.

## Zero-hallucination Ask the Match

Ask the Match never lets an LLM calculate cricket statistics.

The flow is:

1. Recognize the question type using rule-based intent logic.
2. Run a parameterized PostgreSQL query.
3. Calculate runs, wickets, boundaries or player stats in SQL.
4. Collect proof ball `seq` values.
5. Return verified facts.
6. Use the LLM only to phrase the verified answer.

Unsupported questions are refused.

The user can also use proof sequences to identify the exact Thread deliveries behind an answer.

## Predictions

A fan may predict whether an over produces:

- `0-5` runs,
- `6-10` runs,
- `11+` runs.

Predictions:

- are limited to one fan prediction per match/loop/innings/over,
- lock once the target over begins,
- are scored after the over completes,
- receive 10 points for an exact bucket,
- receive 3 points for an adjacent bucket,
- receive 0 points for a miss.

Scoring uses a PostgreSQL CTE and `UPDATE ... FROM` statement. It is atomic and cannot be duplicated by parallel requests.

## Chat and debate features

Chat uses:

- bearer authentication,
- moderation,
- a 5-message/10-second rate limit,
- match and ball associations.

Dressing Room Debates provide:

- two sides,
- optional one-line reasons,
- one switch per fan,
- no self-persuasion points,
- debate outcome summaries.

Persuasion points and prediction points use separate leaderboard views.

## Security

Important security controls:

- bcrypt password hashing,
- JWT bearer authentication,
- server-side role checks,
- parameterized SQL,
- database constraints,
- secret environment variables,
- allowlisted photo accounts,
- server-side Sportmonks token,
- protected simulator and live-refresh routes,
- no database or provider secret in `NEXT_PUBLIC_*` variables.

## Why PostgreSQL is important

PostgreSQL provides:

- transactional delivery insertion,
- unique constraints,
- foreign keys,
- `CHECK` constraints,
- append-only replay ordering,
- aggregate views,
- leaderboard calculations,
- atomic prediction scoring,
- proof sequence arrays.

The backend does not treat the frontend as trusted. Database rules enforce correctness when frontend, network or concurrent requests behave unexpectedly.

## Technology choices

### Why Next.js

It provides server and client rendering, routing, PWA support, TypeScript and production builds.

### Why Express

It makes the REST API explicit and portable to Vercel Functions or an always-on Docker deployment.

### Why PostgreSQL

Cricket delivery data is relational and audit-oriented. PostgreSQL constraints and views are a better fit than storing only JSON.

### Why Redis

Redis is useful for:

- cross-instance Pub/Sub,
- distributed chat rate limits,
- shared live-event state.

The app has an in-memory fallback, but Redis is used when configured.

### Why Sportmonks

It provides real fixture, player and innings data. Provider data is normalized into the application's own match format before storage.

### Why Vercel

Vercel gives one-project frontend deployment, separate API deployment, managed Blob storage, Redis/Postgres integrations and serverless scaling.

### Why a daemon

The demo and live refresh need to continue outside an incoming browser request. A daemon keeps the demo and attached provider matches updating independently of API cold starts.

## Trade-offs

### HTTP polling instead of WebSockets on Vercel

This is reliable for serverless deployments, but:

- updates arrive every few seconds,
- database/API traffic is higher,
- it does not provide true push to every browser.

The WebSocket implementation remains available for always-on Docker/AWS deployments.

### Sportmonks plan limitations

The provider's live, scorecard or player data depends on the plan and data permissions.

Provider totals can move ahead of local delivery imports. `deliveryFeedBehind` communicates this state.

### Serverless scale

The current platform is suitable for a demo or small-to-medium deployment.

As traffic grows:

- WebSocket gateways need sharding,
- reconnect replay may need Redis caching,
- database connection pooling becomes critical,
- provider polling must become a queue-driven worker,
- hot match broadcasts should use Redis Cluster or Kafka.

## What breaks first at 100,000 users

1. WebSocket connection fanout and event-loop saturation.
2. Reconnect replay thundering herd.
3. PostgreSQL read/write pressure.
4. Redis fanout bandwidth.
5. Provider API polling and rate limits.

Mitigation:

- horizontally shard WebSocket gateways,
- cache recent deliveries,
- use PgBouncer,
- use Redis Streams or Redis Cluster,
- queue provider updates,
- separate read replicas and hot leaderboard caches.

## Five-minute live demo

1. Open the production frontend.
2. Show signup/login and explain JWT storage.
3. Open `/home`.
4. Point out the demo match and a real Sportmonks match.
5. Open the demo match and show the live delivery Thread.
6. Switch to the Sportmonks match and show its own Thread.
7. Open Teams and explain provider Playing XI.
8. Open Scorecard and explain innings, batting and bowling figures.
9. Submit a prediction.
10. Send chat or create a debate.
11. Ask a SQL-verifiable question.
12. Open the backend health endpoint.

## Twenty-minute presentation plan

### Minutes 1–3: Problem and product

- Define the problem: cricket fans need live, threaded, interactive match context.
- Explain signup, match selection and real-time state.

### Minutes 4–7: Architecture

- Draw the frontend/backend/database/provider diagram.
- Explain why frontend and backend are separate Vercel projects.
- Explain Neon, Redis, Blob and Sportmonks.

### Minutes 8–11: Database

- Show `sql/schema.sql`.
- Explain `balls`, `seq`, `loop_number`, foreign keys and constraints.
- Show `sql/views.sql`.

### Minutes 12–14: Live feed

- Show demo and provider match records.
- Explain provider ingestion and source-ball deduplication.
- Explain match-specific cache and polling.

### Minutes 15–17: Features

- Demonstrate predictions.
- Demonstrate chat/debates.
- Demonstrate Ask the Match and proof sequences.

### Minutes 18–19: Failure and trade-offs

- Explain serverless limits.
- Explain polling versus WebSockets.
- Explain provider plan/availability limits.

### Minute 20: Scale and future work

- Describe 100k-fan scaling.
- Describe AWS ECS/EC2 alternative.
- Describe Redis sharding, PgBouncer, provider queue and read replicas.

## Likely questions and strong answers

### What is the main problem this solves?

> It turns cricket match data into an interactive, account-based match experience instead of a static scoreboard.

### What does the frontend do?

> It handles authentication, match discovery, match navigation, Thread rendering, polling, scorecards, chat, predictions, debates and ranks.

### What does the backend do?

> It validates users and roles, initializes database state, ingests demo/provider deliveries, calculates match data and exposes REST routes.

### Why use PostgreSQL?

> It guarantees ordering, uniqueness and relational integrity while supporting the analytical views and atomic scoring required by the app.

### How are missed balls prevented?

> Every delivery has a monotonically increasing match sequence. Reconnect replay requests rows above the browser's last sequence. Live events arriving during replay are buffered and deduplicated.

### In the current Vercel deployment, does WebSocket replay run?

> The frontend uses HTTP polling for reliability on serverless infrastructure. The standalone WebSocket hub remains implemented for Docker/AWS always-on deployments.

### How does each match get a unique Thread?

> Threads are keyed by `matchId`; the browser resets sequence and cache state when the selected match changes. Backend balls are also selected using `WHERE match_id = $1`.

### How does score refresh work?

> A daemon invokes the live-refresh route. The route polls attached provider matches and updates their snapshots and deliveries. The frontend refreshes match summaries and balls every few seconds.

### How does Ask the Match prevent hallucination?

> SQL computes the facts and proof sequences. The LLM only phrases an answer; unsupported questions are refused.

### How is one prediction not submitted twice?

> Both the backend duplicate query and database `UNIQUE (match_id, user_id, loop_number, innings, over_number)` constraint enforce this.

### What is the biggest limitation?

> Serverless HTTP polling is less efficient and less immediate than persistent WebSockets. Provider coverage also depends on the Sportmonks plan and live endpoints.

### Why did you use Redis?

> Redis supports shared Pub/Sub and rate limiting across multiple API instances. The app can fall back to in-memory state.

### How would you scale this to 100,000 users?

> I would shard WebSocket gateways, cache delivery history, use PgBouncer and read replicas, move provider polling to a queue, and use Redis Cluster or Kafka for event fanout.

### What would you improve next?

> Full AWS ECS or EC2 WebSocket deployment, Redis-backed replay cache, provider queue workers, observability, user notifications, and a more complete live-match scorecard UI.

---

## Screen-by-screen 20-minute presentation script

This is the exact walkthrough you can use during the AccioMatrix session. Use the working frontend:

- **Frontend:** https://web-roan-sigma-18.vercel.app
- **API health:** https://krikbuzz-api-five.vercel.app/api/health
- **Match API:** https://krikbuzz-api-five.vercel.app/api/matches

Keep the browser at 100% zoom. Open two browser tabs:

1. The frontend application.
2. The API health and match JSON pages.

Have a fresh account ready if signup takes more than a few seconds.

## 00:00–01:30 — Opening statement

**Do this**

- Share the frontend link or open it yourself.
- Keep the browser on `/`.
- Start in the signup/login screen.

**Say**

> “I built Krikbuzz Live, a full-stack live cricket match centre. It has real and demo match data, delivery-by-delivery Threads, PostgreSQL-backed scores, fan predictions, chat, debates and SQL-verified Ask the Match. I am going to show the user journey first, then I will explain the architecture and database decisions behind it.”

**Point at**

- “Sign Up” and “Login” buttons.
- Email, password and name fields.
- The Krikbuzz Live brand.

**Do not spend time here on UI styling.**

Move next only after signup/login is visible.

## 01:30–03:00 — Authentication

**Do this**

- Sign up with a fresh fan account, or log in to an existing account.
- Wait until `/home` loads.
- Keep the account name visible at the top.

**Say**

> “Signup always creates a fan account. The backend does not trust a role sent from the browser. It stores a bcrypt password hash and returns a JWT. That JWT is sent to protected endpoints such as predictions and chat.”

**Point at**

- The name displayed in the top-right of `/home`.
- The `Sign out` button.
- The match cards below.

**Switch to**

Open `web/src/components/AuthPage.tsx` or explain the flow verbally:

- signup/login form,
- `apiFetch`,
- `localStorage` JWT/user storage,
- redirect to `/home`.

If asked, explain:

> “The browser stores the token and user profile for the session. The server still verifies the JWT and database user role on protected operations.”

## 03:00–05:00 — Match centre

**Do this**

- Stay on `/home`.
- Point first to the `DEMO LIVE` card.
- Then point to any `LIVE NOW` Sportmonks card.
- Explain that upcoming fixtures are also listed.

**Say**

> “The home page combines two data sources. Demo live matches are continuously generated. Real fixtures come from Sportmonks and are normalized into the same match shape so the frontend does not need separate data structures.”

**Point at**

- Match title.
- Teams.
- Live/demo status badge.
- Score and run rate.
- `Open match`.

**Switch to**

Open `web/src/app/home/page.tsx`, but keep the browser screenshot visible in a split screen if possible.

Explain the code:

- `toMatchCard()` maps demo provider-neutral match summaries.
- `toFixtureCard()` maps Sportmonks fixtures.
- the list combines both with duplicate fixture filtering.
- it refreshes every 30 seconds.

**Choose the next page**

Open the demo match first. This is the reliable demonstration path.

## 05:00–08:00 — Demo match and the Thread

**Do this**

- Open `/matches/demo`.
- Let the page stay visible for 5–10 seconds.
- Point to the pinned scoreboard.
- Point to the newest ball bead.
- Point to the score and over values.

**Say**

> “The demo match is implemented as a real database match, not just mocked frontend text. A background daemon calls the protected simulator endpoint. Every delivery is inserted into PostgreSQL inside a transaction. The browser polls the match and delivery endpoints and shows the latest Thread.”

**Point at**

- the top scoreboard,
- the live state badge,
- the current over,
- the colored bead shapes,
- the over-prediction row,
- the bottom navigation.

**Switch to**

Open `server/src/services/simulatorService.ts`.

Point at:

- `deliverBall()`,
- the `FOR UPDATE` match lock,
- `nextSeq`,
- the ball insert,
- the match cursor update,
- `startDemoLoop()` / daemon callback.

**Say**

> “The match row is locked during delivery creation. The next sequence is derived from the database row. The delivery and cursor update are inside one transaction, so a partial write cannot leave a score and delivery out of sync.”

**Switch back to the browser**

- If possible, click **Plain List** and show that it is an accessible alternative.
- Return to **Thread View**.
- Click a bead and show its moment details if visible.

## 08:00–10:00 — Match-specific Threads

**Do this**

- Use All matches or browser back.
- Open `/matches/sportmonks-71112` if it is live in the match list.
- If that fixture is not live, open another Sportmonks fixture card.

**Say**

> “A match is identified by `matchId`. Demo is `demo`; provider matches use `sportmonks-<fixtureId>`. The frontend resets its sequence cursor and cached balls whenever `matchId` changes.”

**Point at**

- the provider match title,
- the team names,
- the live/provider label,
- the new ball list,
- the fact that it is not showing the demo Thread.

**Switch to**

Open:

- `web/src/lib/useMatchStream.ts`,
- `web/src/app/matches/[id]/page.tsx`.

Point at:

- match-specific cache key,
- reset of `seenSeqs`,
- API URL containing `matchId`,
- `/api/matches/:id/balls?since=<seq>`.

**Say**

> “This is the main reason one match's Thread cannot leak into another match. Backend queries are also scoped with `WHERE match_id = $1`.”

## 10:00–12:30 — Scorecard and player details

**Do this**

- Stay on a provider match.
- Open **Teams**.
- Point to the Playing XI.
- Open **Scorecard**.
- Point to innings, batting and bowling figures.

**Say**

> “For provider matches, the scorecard comes from the latest Sportmonks snapshot. It includes innings totals, batting figures, bowling figures and the Playing XI.”

**Point at**

- team tabs,
- innings totals,
- batter runs/balls/fours/sixes,
- bowler overs/runs/wickets/economy,
- update timestamp if shown.

**Switch to**

Open:

- `server/src/services/sportmonksService.ts`,
- `server/src/services/livePoller.ts`,
- `server/src/services/matchService.ts`.

Explain:

- SportmonksService maps raw provider JSON.
- LivePoller persists fixture and delivery data.
- MatchService combines provider totals with local stored delivery aggregates.
- `source_ball_id` prevents duplicate provider balls.

**Say**

> “Provider deliveries are not blindly stored as arbitrary text. They are validated for innings, over number, runs, extras and wicket types before insertion.”

## 12:30–15:00 — Predictions and SQL scoring

**Do this**

- Return to the demo match.
- Open the **Thread** tab.
- Point to the six empty prediction beads.
- Show the `0-5`, `6-10`, and `11+` choices.
- Submit a prediction.

**Say**

> “A prediction is locked against a specific match, loop, innings and over. It cannot be submitted after the first delivery. One fan can only submit once for that over.”

**Switch to**

Open `server/src/services/predictionService.ts`.

Point at:

- `submitPrediction()`,
- match row lock,
- target over start check,
- duplicate check,
- prediction insert,
- `scoreCompletedOver()`.

**Say**

> “Scoring uses a PostgreSQL CTE and `UPDATE ... FROM`. Exact bucket is 10 points. An adjacent bucket is 3 points. Any miss is 0. Database constraints enforce this even if two requests arrive in parallel.”

**Point at**

- `sql/schema.sql` uniqueness constraints.
- `sql/views.sql` leaderboard view.

## 15:00–17:30 — Chat, debate and Ask the Match

**Do this**

- Open **Chat**.
- Show that messages require an account.
- Open **Ask**.
- Ask:
  - “What is the current score?”
  - “How many wickets have fallen?”
- Ask an unsupported question such as:
  - “Who will win tomorrow?”

**Say**

> “Chat and debate state are stored in PostgreSQL. Ask the Match uses SQL for numbers. The LLM is not allowed to calculate match statistics.”

**Switch to**

Open `server/src/services/askService.ts`.

Point at:

- `intent = interpretQuestionRuleBased()`,
- the SQL score query,
- wickets and boundary queries,
- proof sequences,
- unsupported refusal,
- `LLM_PROVIDER` fallback.

**Say**

> “If Ask the Match returns the current score, the proof sequence contains the exact delivery IDs behind that answer. The UI can highlight those beads in The Thread.”

**Switch back**

Click **Highlight proof beads** if visible.

## 17:30–19:00 — Architecture and database

**Do this**

- Open the API health endpoint.
- Show `/api/matches`.
- Optionally show `/api/live-matches`.
- Open VS Code and show the project folders.

**Say**

> “The frontend is deployed independently from the API. The frontend uses Next.js. The API uses Express. Neon PostgreSQL is the authoritative database. Redis supports shared real-time state and rate limiting. Blob stores photos. Sportmonks provides real cricket fixtures.”

**Point at the code**

- `web/src/`
- `server/src/`
- `server/src/db/`
- `server/src/services/`
- `sql/schema.sql`
- `sql/views.sql`
- `server/vercel.json`

**Point at the exact databases**

- `matches`
- `balls`
- `sportmonks_matches`
- `predictions`
- `chat_messages`
- `debates`

## 19:00–20:00 — Limitations and scaling

**Say**

> “The current Vercel deployment uses HTTP polling because serverless functions do not keep an always-open process. The original WebSocket implementation remains for the standalone and AWS deployment path.”

**Explain the biggest bottlenecks**

1. WebSocket fanout.
2. reconnect replay thundering herd.
3. PostgreSQL write/read pressure.
4. Redis/Pub/Sub bandwidth.
5. provider API rate limits.

**Say**

> “At 100,000 users, I would shard WebSocket gateways, cache recent deliveries, pool PostgreSQL connections with PgBouncer, use read replicas, and move provider polling and fanout to queue/Redis infrastructure.”

**Close**

> “The project demonstrates authentication, real-time state, database integrity, provider integration, AI safety, and serverless deployment. The main design principle is that the database and API are authoritative; the frontend is only a projection of that state.”
