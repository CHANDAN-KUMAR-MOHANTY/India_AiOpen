# Krikbuzz Live — Architecture & Engineering Notes

This document explains the three required engineering deep-dives from the Krikbuzz Live brief, plus our multi-instance design and planned **Vercel + AWS** deployment blueprint.

---

## 1. System Architecture

```mermaid
flowchart LR
    Client["Next.js PWA (The Thread)<br/>Vercel (planned)"]
    LB["Load Balancer / Sticky WS<br/>AWS ALB (planned)"]
    API1["Node + Express + ws<br/>Instance api-1 :4000"]
    API2["Node + Express + ws<br/>Instance api-2 :4001"]
    Redis["Redis 7<br/>Pub/Sub + Sliding Window RL"]
    PG[("PostgreSQL 16<br/>Append-Only Balls + Views")]
    LLM["Single LLM Provider Module<br/>(mock / gemini / openai)"]

    Client -->|REST + WS /ws?matchId&since| LB
    LB --> API1
    LB --> API2
    API1 <--> Redis
    API2 <--> Redis
    API1 <--> PG
    API2 <--> PG
    API1 -.->|Async Commentary / Mod / Intent| LLM
    API2 -.->|Async Commentary / Mod / Intent| LLM
```

- **Why single provider module?** Swapping `LLM_PROVIDER` (`mock` / `gemini` / `openai`) or toggling `LLM_ENABLED=false` requires zero code changes. The live cricket feed **never waits** for the LLM.
- **Why PostgreSQL + Redis?** PostgreSQL is the single source of truth for ordering (`seq`), integrity (`CHECK` / `UNIQUE` / `FOREIGN KEY`), transactions, and analytics views. Redis distributes real-time events and the 5-msg/10s chat rate limit across 2+ API instances.

---

## 2. How Zero-Loss Reconnect Replay Works

Every delivery in `balls` receives a **strictly increasing integer `seq`** per match inside a PostgreSQL transaction (`SELECT ... FROM matches WHERE id = $1 FOR UPDATE`). Even when the `demo` match loops forever, `current_loop` increments while **`seq` never resets**.

When a fan reconnects with `GET /ws?matchId=demo&since=<lastSeenSeq>`:

1. **Buffer first:** The server marks the socket as `replaying = true` and queues any live `ball` events arriving from Redis Pub/Sub into a per-socket `liveBuffer`.
2. **Ordered SQL replay:** It executes an index scan:
   ```sql
   SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC;
   ```
   Using composite index `idx_balls_replay (match_id, seq)`, lookup is $O(\log N + k)$.
3. **Send missed balls first:** Each ball is sent with `"type": "ball"` and `"replayed": true`, advancing `client.lastSentSeq`.
4. **Flush & deduplicate:** `liveBuffer` is sorted by `seq`, and only balls with `seq > client.lastSentSeq` are sent — guaranteeing **zero gaps and zero duplicates**.
5. **UI marker:** Server sends `{ type: "replay_complete", replayedCount, lastSeq }`. The frontend unrolls missed beads under a dismissible **“While you were away”** marker and also runs its own `seenSeqs` `Set<number>` guard.

---

## 3. How Invented (Hallucinated) Stats Are Prevented

**Rule:** The LLM is **never allowed** to compute or recall match statistics.

1. **Intent extraction:** `LlmProvider.interpretQuestionRuleBased()` maps the fan's question to a strict typed intent (`match_score`, `wickets`, `boundaries`, `over_summary`, `player_stats`, or `unsupported`).
2. **Code computes everything in PostgreSQL:** `AskService` executes parameterized SQL queries against `balls` and `v_match_scoreboard` / `v_over_summaries` to compute exact runs, balls faced, strike rate, extras, wickets, and run rate.
3. **Proof beads returned:** Every SQL query returns `proof_seqs` (`ARRAY_AGG(seq ORDER BY seq)`). In **The Thread**, tapping **“Highlight proof beads”** visually outlines every exact delivery behind the number.
4. **Explicit refusal:** Questions about future winners, weather, pitch reports, unrelated trivia, or unrecorded players return `refused: true` with zero fabricated numbers.
5. **Optional phrasing only:** If `LLM_ENABLED=true`, the LLM receives ONLY the verified JSON object from PostgreSQL and is instructed never to alter or add any number.

---

## 4. What Breaks First at 100,000 Concurrent Fans?

| Bottleneck (in order of failure) | Why it breaks first | Mitigation at scale |
| :--- | :--- | :--- |
| **1. Single Node.js WebSocket fanout** | `JSON.stringify()` + 100k `ws.send()` loops saturate one event loop and exhaust memory (~10–50 KB per socket = 1–5 GB RAM/node). | Pre-serialize each ball frame once per event; horizontally shard WS gateways (10k–20k sockets/node behind ALB/NLB) fed by Redis/NATS/Kafka. |
| **2. Reconnect replay thundering herd** | If a mobile tower drops 20k fans simultaneously, 20k `SELECT * FROM balls WHERE seq > $2` queries slam PostgreSQL at once. | Cache the latest 500 balls in a **Redis ring buffer / Stream** (`XREAD`) and serve 99% of reconnects from memory; add jittered exponential backoff + Postgres read replicas. |
| **3. PostgreSQL write/connection pressure** | Every chat message, reaction, prediction, and debate vote hits the primary DB pool simultaneously at over-end spikes. | Use **PgBouncer** transaction pooling, batch high-volume reactions asynchronously via a queue, and keep scoreboard/leaderboard reads on materialized views or cached Redis keys. |
| **4. Single Redis Pub/Sub channel** | Broadcast fanout across dozens of WS gateway nodes multiplies outbound bandwidth from one Redis shard. | Shard pub/sub by `matchId`, move hot broadcasts to **Redis Cluster / Kafka**, or offload fanout to a managed edge gateway (AWS API Gateway WS / Cloudflare Durable Objects). |
| **5. LLM commentary latency & quota** | Calling an external LLM per ball under burst traffic hits rate limits or hangs threads. | Already mitigated: ball broadcasts FIRST; commentary runs asynchronously with strict `LLM_TIMEOUT_MS` and instant deterministic template fallback. |

---

## 5. Planned Deployment Blueprint (Always-On, No Sleep)

Per project instructions, deployment is **prepared as config & docs only** and will be executed separately:

- **Frontend (`web/`) → Vercel:** Set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` pointing to the AWS HTTPS/WSS backend.
- **Backend (`server/`) → AWS (ECS Fargate / EC2 with Docker Compose):**
  - Always-on (does **not** sleep — critical for live WebSockets & the 2.5s demo simulator).
  - Run `api-1` (`DEMO_SIMULATOR_ENABLED=true`) and `api-2` (`DEMO_SIMULATOR_ENABLED=false`) behind an **AWS Application Load Balancer** with WebSocket support enabled.
- **PostgreSQL → AWS RDS (PostgreSQL 16)** with `sql/schema.sql` and `sql/views.sql` applied on boot.
- **Redis → AWS ElastiCache (Redis 7)** with `REDIS_ENABLED=true`.
- **Photos → AWS S3** (swap `multer.diskStorage` for S3 presigned/put adapter behind the same `photos.url` column).
- **Secrets:** Managed via AWS Secrets Manager / Vercel Environment Variables — never committed to Git.
