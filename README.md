# Mirro — Realtime Collaborative Whiteboard with AI Facilitator

Mirro is a production-ready, full-stack infinite collaborative whiteboard built for sprint retrospectives, brainstorming, and distributed system design. It combines a high-performance HTML5 Canvas 2D renderer (optimized for 2,000+ objects via viewport culling), authoritative Yjs CRDT synchronization, durable PostgreSQL snapshot + append-only update storage, Redis pub/sub multi-instance scaling, strict server-side RBAC, and an asynchronous AI facilitator.

## Verified Links

| Resource | URL |
| --- | --- |
| **Live Web App** | https://mirro-web-7lkw.onrender.com |
| **Live API Base URL** | https://mirro-api-ytmu.onrender.com |
| **API Health Check** | https://mirro-api-ytmu.onrender.com/health |
| **Realtime WebSocket** | `wss://mirro-api-ytmu.onrender.com/ws` |
| **Public GitHub Repo** | https://github.com/sanjay2970-ui/mirro |

> **Note**: Render free-tier services spin down after 15 minutes of inactivity; the first request after idle may take ~6–30 seconds to wake up.

## Architecture

```mermaid
flowchart LR
    Web["Web Client\n(React + Vite + Canvas 2D + Yjs)"]
    API["API Service\n(Fastify + RBAC + Zod)"]
    RT["Realtime Sync\n(WebSocket + Yjs)"]
    Worker["AI Facilitator Worker\n(Cluster / Diagram / Summary / Critique)"]
    PG[("PostgreSQL\nSnapshots, Updates,\nMetadata, Versions")]
    Redis[("Redis\nPub/Sub & Job Queue")]
    LLM["External LLM API\n(Gemini / OpenAI)\n+ Deterministic Fallback"]

    Web -- "REST + Bearer JWT" --> API
    Web -- "WSS Binary Yjs Frames" --> RT
    API -- "SQL" --> PG
    API -- "Authoritative CRDT Writes" --> Redis
    API -- "Enqueue AI Jobs" --> Redis
    RT -- "Append-only Updates & Snapshots" --> PG
    RT <-->|"Pub/Sub Fan-out"| Redis
    Redis -->|"Consume Jobs"| Worker
    Worker -->|"Structured JSON"| LLM
    Worker -- "Apply CRDT Tx" --> PG
    Worker -- "Publish Events" --> Redis
```

On Render's free-tier deployment (`render.yaml`), `mirro-api` runs the Fastify REST API alongside the embedded WebSocket sync service (`EMBEDDED_REALTIME=true`) and embedded async AI worker (`EMBEDDED_WORKER=true`), backed by managed PostgreSQL and Redis-compatible Key Value. For multi-container deployments with isolated services, use [`docker-compose.yml`](docker-compose.yml).

## Monorepo Structure

```
mirro/
├── apps/web/               # React + Vite + TypeScript + HTML5 Canvas 2D client
├── packages/shared/        # Types, Zod schemas, permissions, CRDT helpers, templates, AI engine
├── services/
│   ├── core/               # PostgreSQL (with PGlite fallback), migrations, auth, Redis/Memory bus, BoardDocManager
│   ├── api/                # Fastify REST API (auth, workspaces, boards, eval endpoints, comments, AI, versions)
│   ├── realtime/           # WebSocket + Yjs collaborative sync server with Redis fan-out
│   └── worker/             # Standalone background AI facilitator job processor
├── tests/
│   ├── integration/        # Automated integration & regression tests
│   └── perf/               # 2,000-object load & viewport culling benchmark
├── docker-compose.yml      # Full multi-service local stack
├── render.yaml             # Free-tier Render Blueprint (Postgres + Redis + API/WS/Worker + Static Web)
└── docs/
    ├── WALKTHROUGH.md      # Deep technical walkthrough of CRDT, storage, compaction, scaling & AI undo
    └── API.md              # Complete REST & WebSocket API reference
```

## Key Features

- **Infinite Canvas (2,000+ objects)**: Pan, zoom, select, multi-select (marquee + Shift-click), move, 8-handle resize, delete, duplicate, sticky notes, rectangles, ellipses, text, object-anchored connectors, frames, fit-to-content, keyboard shortcuts, and viewport culling.
- **Realtime CRDT Collaboration**: Authoritative Yjs document, instant sync across browsers, named live cursors & collaborator avatars, offline `localStorage` caching and reconnect state-vector merging, per-user `Y.UndoManager` (never undoes other users' edits).
- **Security & RBAC**: `scrypt` password hashing with random salt, signed HS256 JWTs with revocable DB sessions, workspaces, `owner` / `editor` / `commenter` / `viewer` roles, configurable share links, strict server-side checks on every REST and WebSocket operation.
- **Durable Persistence & Version History**: Binary Yjs snapshots + append-only `board_updates` log, watermark-safe periodic compaction, server restart recovery, timestamped version checkpoints, and live CRDT version restore.
- **Comments & Notifications**: Object-anchored comment threads, replies, resolve/reopen, `@mention` parsing, in-app notifications, and unread counters.
- **AI Facilitator (Async Jobs)**: Cluster sticky notes, Text-to-diagram, Board summary, and bonus AI critique — `queued` / `running` / `completed` / `failed` states with progress reporting, Zod-validated structured JSON output, Gemini/OpenAI provider support with zero key exposure, deterministic fallback when no key is set, and undoable per-user CRDT transactions.
- **Extras**: SVG, PNG, and valid binary PDF export; Sprint Retrospective, User Journey, and System Design templates; browser SpeechRecognition voice-to-sticky notes.

## Quick Local Setup

### Option A: Zero-Docker Local Dev (Node 20+)

When `DATABASE_URL` and `REDIS_URL` are unset, Mirro automatically runs real PostgreSQL SQL via embedded **PGlite** (`.data/pglite`) and an in-process pub/sub & job queue bus:

```bash
npm install
npm run build
npm run dev
```

- Web Client: `http://localhost:5173`
- API + Embedded WS: `http://localhost:3001` (`ws://localhost:3001/ws`)
- Health check: `http://localhost:3001/health`

### Option B: Full Multi-Service Docker Compose

```bash
cp .env.example .env
docker compose up --build
```

- Web Client (Nginx proxying `/api` and `/ws`): `http://localhost:8080`
- API Service: `http://localhost:3001`
- Realtime WS Service: `ws://localhost:3002/ws`
- PostgreSQL: `localhost:5432`
- Redis: `localhost:6379`

## Environment Variables

See [`.env.example`](.env.example). **Never commit `.env` or real credentials.**

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` enforces explicit `JWT_SECRET` |
| `PORT` | `3001` | API service port |
| `REALTIME_PORT` | `3002` | Standalone realtime WS service port |
| `DATABASE_URL` | *(PGlite fallback)* | PostgreSQL connection string |
| `REDIS_URL` | *(in-memory fallback)* | Redis URL for pub/sub & AI job queue |
| `JWT_SECRET` | *(dev random)* | Long random secret for HS256 JWT signing |
| `EVAL_MODE` | `false` | Enables `POST /api/eval/session` when `true` (`true` on Render eval deployment) |
| `EMBEDDED_REALTIME` | `true` | Attach WS server to API port for compact deploys |
| `EMBEDDED_WORKER` | `true` | Run AI worker inside API process for compact deploys |
| `COMPACT_EVERY_UPDATES` | `50` | Trigger snapshot compaction every N updates |
| `AI_PROVIDER` | `auto` | `gemini`, `openai`, `auto`, or `mock` |
| `GEMINI_API_KEY` | *(empty)* | Server-only Gemini API key |
| `OPENAI_API_KEY` | *(empty)* | Server-only OpenAI API key |
| `AI_MODEL` | *(provider default)* | Optional model override |
| `VITE_API_URL` | *(same-origin / :3001)* | Public API base URL for Vite build |
| `VITE_WS_URL` | *(derived from API)* | Public WS base URL for Vite build |

## Evaluation Endpoints

Enabled explicitly on the live deployment via `EVAL_MODE=true` (returns `404` when disabled):

```bash
# 1. Create an evaluation board with 4 role-scoped tokens
curl -X POST https://mirro-api-ytmu.onrender.com/api/eval/session

# 2. Create an object (owner_token or editor_token)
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

Open an evaluation board directly in the web client:
`https://mirro-web-7lkw.onrender.com/#/board/<board_id>?token=<owner_token>`

## Testing & Performance Results

```bash
npm run build:server
npm test
npm run test:perf
```

### Local Automated Tests (`10/10` Passed — `13.65s`)

- `resolveAuthToken` & `parseBoardHashRoute` (normal, refresh, eval override, share-link isolation)
- Regression: open newly created board, reopen existing board, hard refresh, and WebSocket connect
- `EVAL_MODE=false` disables `/api/eval/session` with `404`
- Auth (`register`, `login`, logout revocation), workspaces, boards, share links, and role checks
- Exact evaluation API contracts, RBAC (`403` for viewer/commenter), 15 concurrent creations, and live API → WS sync
- 10 simultaneous WebSocket clients converging + offline edit & reconnect state-vector merge
- Snapshot compaction, simulated server restart recovery, and live CRDT version restore
- Per-user `Y.UndoManager` isolation + async AI jobs (`cluster`, `diagram`, `summary`, `critique`) & undo rollback
- Comments, replies, resolve/reopen, `@mentions`, and unread notifications
- Multi-instance CRDT propagation across two `BoardDocManager` instances sharing the same `MessageBus`

### 2,000-Object Performance Benchmark (`PASS`)

- Build 2,000 Yjs objects: `45.6 ms`
- Encoded binary snapshot size: `853.2 KB`
- Server cold DB load + list: **`129.5 ms`** (target `< 2,000 ms`)
- Client decode + list: `37.1 ms`
- 60-frame viewport culling pass: `1.06 ms` (`35` visible/frame)

### Live Render Deployment Verification (`18/18` Passed — `19s`)

Verified directly against `https://mirro-web-7lkw.onrender.com`, `https://mirro-api-ytmu.onrender.com`, and `wss://mirro-api-ytmu.onrender.com/ws`:
- Deployed frontend bundle contains commit `028b7a6` auth fix and baked-in API/WS URLs
- `GET /health` confirms `db: "postgres"`, `bus: "redis"`, `evalMode: true`
- `POST /api/eval/session` + 4-role REST RBAC matrix + viewer share-link isolation
- 3 simultaneous WebSocket clients (`owner`, `editor`, `viewer`), API POST/PATCH → live WS sync, WS-to-WS CRDT sync, and WS RBAC blocking viewer write frames (`FORBIDDEN`)
- PostgreSQL snapshot compaction (`pruned=4`), version snapshot creation, and live version restore synced to both DB and connected WebSocket clients
- All async AI jobs (`cluster`, `diagram`, `summary`, bonus `critique`) completed, with `cluster` and `diagram` undo verified (`HTTP 200`)

## Deployment

Use [`render.yaml`](render.yaml) to deploy strictly on Render's free tier (PostgreSQL `free`, Redis/Key Value `free`, API + embedded WebSocket + embedded AI Worker `free`, and Static Web Client) with HTTPS and persistent WebSockets. `EVAL_MODE=true` is preconfigured for the evaluation deployment. For multi-container deployments with a dedicated worker process, use [`docker-compose.yml`](docker-compose.yml) or set `EMBEDDED_WORKER=false` alongside a separate `services/worker` instance.

## Known Limitations

- **Render free-tier lifecycle**: Free web services sleep after 15 minutes of inactivity (causing ~6–30s cold-start latency on wake), and Render free PostgreSQL instances expire after 30 days unless upgraded.
- **AI provider mode**: No `GEMINI_API_KEY` or `OPENAI_API_KEY` is configured on the live deployment, so the AI facilitator currently uses its built-in deterministic fallback. Adding either key in Render environment variables enables live LLM inference without code changes.
- **Single-process free-tier API**: On Render's free tier, `EMBEDDED_REALTIME` and `EMBEDDED_WORKER` run inside `mirro-api`; for high-throughput production loads, split `services/realtime` and `services/worker` into separate horizontally scaled instances connected via Redis (supported out of the box).
- **Voice input**: Voice-to-sticky notes relies on the browser Web Speech API (`SpeechRecognition`), which is unavailable in some browsers (graceful fallback message shown).
- **Local Docker verification**: Docker was unavailable in the build environment, so `docker-compose.yml` was not executed locally (production PostgreSQL and Redis were verified live on Render).

## Documentation

- [Technical Walkthrough (`docs/WALKTHROUGH.md`)](docs/WALKTHROUGH.md)
- [API Reference (`docs/API.md`)](docs/API.md)
