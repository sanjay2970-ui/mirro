# Mirro — Realtime Collaborative Whiteboard with AI Facilitator

Mirro is a production-ready, full-stack infinite collaborative whiteboard built for sprint retrospectives, brainstorming, and distributed system design. It combines a high-performance HTML5 Canvas 2D renderer (optimized for 2,000+ objects via viewport culling), authoritative Yjs CRDT synchronization, durable PostgreSQL snapshot + append-only update storage, Redis pub/sub multi-instance scaling, strict server-side RBAC, and an asynchronous AI facilitator.

## Verified Submission Links

| Resource | URL |
| --- | --- |
| **Live Web App** | https://mirro-web-7lkw.onrender.com |
| **Live API Base URL** | https://mirro-api-ytmu.onrender.com |
| **API Health Check** | https://mirro-api-ytmu.onrender.com/health |
| **Realtime WebSocket** | `wss://mirro-api-ytmu.onrender.com/ws` |
| **Public GitHub Repo** | https://github.com/sanjay2970-ui/mirro |
| **Architecture Doc** | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| **Technical Walkthrough** | [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) |
| **API Reference** | [`docs/API.md`](docs/API.md) |

> **Cold start note**: Render free-tier web services sleep after 15 minutes of inactivity; the first request after idle may take ~6–30 seconds to wake up.

---

## Test Login & Evaluation Instructions

### Option 1: Register / Sign in via the Web App (Recommended)
1. Open https://mirro-web-7lkw.onrender.com
2. Click **Sign up** with any email, name, and password (8+ characters). A personal workspace and starter **Welcome to Mirro** retrospective board are created automatically.
3. Invite additional collaborators by email via the **Share** button (as `editor`, `commenter`, or `viewer`), or create a share link with configurable permissions.

### Option 2: Automated 4-Role Evaluation Session (`EVAL_MODE=true`)
Evaluation endpoints are enabled explicitly on the live deployment (`EVAL_MODE=true`) and disabled by default (`EVAL_MODE=false`):

```bash
# 1. Create an evaluation board with four role-scoped tokens
curl -X POST https://mirro-api-ytmu.onrender.com/api/eval/session

# Response:
# {
#   "board_id": "brd_...",
#   "owner_token": "...",
#   "editor_token": "...",
#   "commenter_token": "...",
#   "viewer_token": "..."
# }

# 2. Create an object (owner_token or editor_token; viewer/commenter return 403)
curl -X POST https://mirro-api-ytmu.onrender.com/api/boards/<board_id>/objects \
  -H "Authorization: Bearer <owner_token>" \
  -H "Content-Type: application/json" \
  -d '{"type":"sticky","x":100,"y":100,"w":200,"h":150,"text":"Example"}'

# 3. List objects (any valid role token)
curl https://mirro-api-ytmu.onrender.com/api/boards/<board_id>/objects \
  -H "Authorization: Bearer <viewer_token>"

# 4. Update supplied fields (owner_token or editor_token)
curl -X PATCH https://mirro-api-ytmu.onrender.com/api/boards/<board_id>/objects/<object_id> \
  -H "Authorization: Bearer <editor_token>" \
  -H "Content-Type: application/json" \
  -d '{"text":"Updated text"}'
```

Open any evaluation board directly in the browser without logging in:
```
https://mirro-web-7lkw.onrender.com/#/board/<board_id>?token=<owner_token>
```

---

## Architecture Overview

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the full data model ER diagram, wire protocol, and engineering trade-offs.

```mermaid
flowchart LR
    Web["Web Client\n(React + Vite + Canvas 2D + Yjs)"]
    API["API Service\n(Fastify + RBAC + Zod)"]
    RT["Realtime Sync\n(WebSocket + Yjs)"]
    Worker["AI Facilitator Worker\n(Cluster / Diagram / Summary / Critique)"]
    PG[("PostgreSQL\nSnapshots, Updates,\nMetadata, Versions")]
    Redis[("Redis\nPub/Sub & Job Queue")]

    Web -- "REST + Bearer JWT" --> API
    Web -- "WSS Binary Yjs Frames" --> RT
    API -- "SQL" --> PG
    API -- "CRDT Writes & Jobs" --> Redis
    RT -- "Updates & Snapshots" --> PG
    RT <-->|"Pub/Sub Fan-out"| Redis
    Redis -->|"Consume Jobs"| Worker
    Worker -- "CRDT Tx" --> PG
```

---

## Feature Status

| Feature | Status | Verified In |
| --- | --- | --- |
| Auth (`scrypt` + JWT + DB session revocation) | **PASS** | Live Render + Local |
| Workspaces, boards, templates (`retro`, `user_journey`, `system_design`) | **PASS** | Live Render + Local |
| 4-role RBAC (`owner`, `editor`, `commenter`, `viewer`) + share links | **PASS** | Live Render + Local |
| Infinite canvas (pan/zoom, select, multi-select, move, resize, delete, shortcuts, fit) | **PASS** | Build + Web E2E |
| Exact evaluation endpoints (`/api/eval/session`, `GET/POST/PATCH /objects`) | **PASS** | Live Render + Local |
| 6+ simultaneous WebSocket editors (10+ local) | **PASS** | Live Render (6) + Local (10) |
| Offline editing cache & reconnect state-vector merge | **PASS** | Live Render + Local |
| Snapshot compaction, restart recovery & live version restore | **PASS** | Live Render + Local |
| Per-user `Y.UndoManager` isolation | **PASS** | Local Automated |
| Comments, replies, resolve/reopen, `@mentions` & unread notifications | **PASS** | Live Render + Local |
| AI Facilitator: Cluster stickies, Text-to-diagram, Board summary & Undo | **PASS** | Live Render + Local |
| AI Critique anchored comments *(bonus)* | **PASS** | Live Render + Local |
| SVG, PNG, and binary PDF export *(bonus)* | **Implemented** | Local Vite Build |
| 2,000-object load benchmark (`< 2,000 ms` target) | **PASS** (`129.5 ms`) | Local Benchmark |
| Multi-instance CRDT sync via `MessageBus` | **PASS** (local) / **NOT VERIFIED** (2 live Render instances) | Local Integration |
| Voice-to-sticky (`SpeechRecognition`) *(bonus)* | **NOT VERIFIED** (live mic) | Code Implemented |

---

## Local Setup

### Option A: Zero-Docker Local Dev (Node 20+)

When `DATABASE_URL` and `REDIS_URL` are unset, Mirro runs real PostgreSQL SQL via embedded **PGlite** (`.data/pglite`) and an in-process pub/sub & job queue bus:

```bash
npm install
npm run build
npm run dev
```

- Web Client: `http://localhost:5173`
- API + Embedded WS: `http://localhost:3001` (`ws://localhost:3001/ws`)
- Health check: `http://localhost:3001/health`

### Option B: Multi-Service Docker Compose

```bash
cp .env.example .env
docker compose up --build
```

- Web Client (Nginx proxying `/api` and `/ws`): `http://localhost:8080`
- API: `http://localhost:3001` | Realtime WS: `ws://localhost:3002/ws`
- PostgreSQL: `localhost:5432` | Redis: `localhost:6379`

---

## Environment Variables (`.env.example`)

Copy [`.env.example`](.env.example) to `.env`. **Never commit `.env` or real credentials.**

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` requires explicit `JWT_SECRET` |
| `PORT` / `REALTIME_PORT` | `3001` / `3002` | HTTP API and standalone WS ports |
| `DATABASE_URL` | *(PGlite fallback)* | PostgreSQL connection string |
| `REDIS_URL` | *(in-memory fallback)* | Redis URL for pub/sub & AI job queue |
| `JWT_SECRET` | *(dev random)* | Long random secret for HS256 JWT signing |
| `EVAL_MODE` | `false` | Enables `POST /api/eval/session` when `true` |
| `EMBEDDED_REALTIME` | `true` | Attaches `/ws` to API server |
| `EMBEDDED_WORKER` | `true` | Runs AI worker inside API process |
| `COMPACT_EVERY_UPDATES` | `50` | Snapshot compaction threshold |
| `AI_PROVIDER` | `auto` | `gemini`, `openai`, `auto`, or `mock` |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` | *(empty)* | Server-only LLM keys (deterministic fallback when unset) |
| `AI_MODEL` | *(provider default)* | Optional model override |
| `VITE_API_URL` / `VITE_WS_URL` | *(same-origin / :3001)* | Public Vite build-time URLs (no secrets) |

---

## Testing & Performance Results

```bash
npm run build:server
npm test
npm run test:perf
```

- **Local integration & regression tests (`npm test`)**: **10/10 passed** (`13.65s`)
- **2,000-object benchmark (`npm run test:perf`)**: **PASS**
  - Build 2,000 Yjs objects: `45.6 ms`
  - Encoded binary snapshot size: `853.2 KB`
  - Server cold DB load + list: **`129.5 ms`** (target `< 2,000 ms`)
  - Client decode + list: `37.1 ms`
  - 60-frame viewport culling pass: `1.06 ms` (`35` visible/frame)
- **Live Render end-to-end checks**: **18/18 passed** (health, auth, eval API, 4-role REST+WS RBAC, share links, 3–6 concurrent WS editors, offline reconnect merge, compaction, version restore, comments/`@mentions`, async AI `cluster`/`diagram`/`summary` + undo, and `critique` comments).

---

## Deployment Continuity Through January 31, 2027 (Free-Tier Action Required)

> **Important**: Render's **free PostgreSQL** database (`mirro-postgres`) expires **30 days after creation**. Because this instance was created on **December 25, 2026**, it is scheduled to expire around **January 24, 2027** — **7 days before January 31, 2027**.

**Zero-cost mitigation (no credit card / paid plan required):**
1. Create a free, non-expiring managed PostgreSQL database on **Neon** (https://neon.tech) or **Supabase** (https://supabase.com) free tier.
2. In **Render Dashboard → `mirro-api` → Environment**, update `DATABASE_URL` to the Neon/Supabase pooled connection string (Mirro automatically detects remote PostgreSQL TLS and runs idempotent schema migrations on boot!).
3. (Optional) If preserving existing boards, export/import with `pg_dump` → `psql` before switching `DATABASE_URL`.
4. Trigger a manual redeploy of `mirro-api` and verify `GET /health` returns `"db": "postgres"`.

No paid resources have been provisioned.

---

## AI Usage Log

| Date | Context | Tool / Model | How It Was Used & Verified |
| --- | --- | --- | --- |
| 2026-12-25 | Application scaffolding, backend/frontend implementation, debugging, tests & docs | Antigravity AI coding assistant (Gemini) | Scaffolded the TypeScript monorepo (`shared`, `core`, `api`, `realtime`, `worker`, `web`), Docker/CI/`render.yaml`, integration tests, and documentation; diagnosed and fixed the board auth token `null` vs `undefined` bug (`028b7a6`); verified all code via `tsc`, Vite build, local `npm test` (10/10), 2k benchmark, and live Render HTTPS/WSS probes. |
| 2026-12-25 | In-app AI Facilitator runtime | Built-in deterministic fallback (`AI_PROVIDER=auto`, no API key set) | Powers `cluster`, `diagram`, `summary`, and `critique` jobs asynchronously with Zod schema validation and undoable CRDT transactions. Optional `GEMINI_API_KEY` or `OPENAI_API_KEY` enables live LLM calls server-side only. |

---

## Known Limitations

- **Render free PostgreSQL 30-day expiry**: Expires ~January 24, 2027 unless migrated to a free non-expiring Postgres provider (Neon/Supabase) or upgraded.
- **Render free web sleep**: Free web services spin down after 15 minutes idle (~6–30s cold start).
- **AI provider on live deployment**: Runs on deterministic fallback until a Gemini or OpenAI API key is supplied in server environment variables.
- **Single free-tier API instance**: `mirro-api` embeds WS and AI worker on Render's free tier; multi-instance horizontal scaling is implemented via Redis pub/sub (`services/realtime` + `services/worker`) and tested locally with a shared `MessageBus`, but not verified across two separate live Render instances.
- **Voice-to-sticky**: Requires browser `SpeechRecognition` support (graceful fallback message shown when unsupported; not tested with a live microphone).
- **Docker Compose**: Not executed locally because Docker was unavailable in the build environment (production PostgreSQL and Redis were verified live on Render).
