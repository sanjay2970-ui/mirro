# Mirro — Realtime Collaborative Whiteboard with AI Facilitator

Mirro is a production-ready, full-stack infinite collaborative whiteboard built for sprint retrospectives, brainstorming, and distributed system design. It combines a high-performance HTML5 Canvas 2D renderer (optimized for 2,000+ objects via viewport culling), authoritative Yjs CRDT synchronization, durable PostgreSQL snapshot + append-only update storage, Redis pub/sub multi-instance scaling, strict server-side RBAC, and an asynchronous AI facilitator.

## Architecture

```mermaid
flowchart LR
    Web["Web Client\n(React + Vite + Canvas 2D + Yjs)"]
    API["API Service\n(Fastify + RBAC + Zod)"]
    RT1["Realtime Sync #1\n(WebSocket + Yjs)"]
    RT2["Realtime Sync #2\n(WebSocket + Yjs)"]
    Worker["AI Facilitator Worker\n(Cluster / Diagram / Summary / Critique)"]
    PG[("PostgreSQL\nSnapshots, Updates,\nMetadata, Versions")]
    Redis[("Redis\nPub/Sub & Job Queue")]
    LLM["External LLM API\n(Gemini / OpenAI)\n+ Deterministic Fallback"]

    Web -- "REST + Bearer JWT" --> API
    Web -- "WSS Binary Yjs Frames" --> RT1
    API -- "SQL" --> PG
    API -- "Authoritative CRDT Writes" --> Redis
    API -- "Enqueue AI Jobs" --> Redis
    RT1 -- "Append-only Updates & Snapshots" --> PG
    RT2 -- "Append-only Updates & Snapshots" --> PG
    RT1 <-->|"Pub/Sub Fan-out"| Redis
    RT2 <-->|"Pub/Sub Fan-out"| Redis
    Redis -->|"Consume Jobs"| Worker
    Worker -->|"Structured JSON"| LLM
    Worker -- "Apply CRDT Tx" --> PG
    Worker -- "Publish Events" --> Redis
```

## Monorepo Structure

```
mirro/
├── apps/web/               # React + Vite + TypeScript + HTML5 Canvas 2D client
├── packages/shared/        # Types, Zod schemas, permissions, CRDT helpers, templates, AI engine
├── services/
│   ├── core/               # PostgreSQL (with PGlite fallback), migrations, auth, Redis/Memory bus, BoardDocManager
│   ├── api/                # Fastify REST API (auth, workspaces, boards, eval endpoints, comments, AI, versions)
│   ├── realtime/           # WebSocket + Yjs collaborative sync server with Redis fan-out
│   └── worker/             # Background AI facilitator job processor
├── tests/
│   ├── integration/        # Automated integration tests for all required contracts & CRDT flows
│   └── perf/               # 2,000-object load & CRDT benchmark
├── docker-compose.yml      # Full multi-service local stack
├── render.yaml             # Production Render Blueprint (Postgres + Redis + API + Worker + Static Web)
└── docs/
    ├── WALKTHROUGH.md      # Deep technical walkthrough of CRDT, storage, compaction, scaling & AI undo
    └── API.md              # Complete REST & WebSocket API reference
```

## Key Features

- **Infinite Canvas (2,000+ objects)**: Pan, zoom, select, multi-select (marquee + Shift-click), move, 8-handle resize, delete, duplicate, sticky notes, rectangles, ellipses, text, object-anchored connectors, frames, fit-to-content, keyboard shortcuts, and viewport culling.
- **Realtime CRDT Collaboration**: Authoritative Yjs document, instant sync across browsers, named live cursors & collaborator avatars, offline caching and reconnect state-vector merging, per-user `Y.UndoManager` (never undoes other users' edits).
- **Security & RBAC**: `scrypt` password hashing with random salt, signed HS256 JWTs with revocable DB sessions, workspaces, `owner` / `editor` / `commenter` / `viewer` roles, configurable share links, strict server-side checks on every REST and WebSocket operation.
- **Durable Persistence & Version History**: Binary Yjs snapshots + append-only `board_updates` log, watermark-safe periodic compaction, server restart recovery, timestamped version checkpoints, and live CRDT version restore.
- **Comments & Notifications**: Object-anchored comment threads, replies, resolve/reopen, `@mention` parsing, in-app notifications, and unread counters.
- **AI Facilitator (Async Jobs)**: Cluster sticky notes, Text-to-diagram, Board summary, and bonus AI critique — queued/running/completed/failed states with progress reporting, Zod-validated structured JSON output, Gemini/OpenAI provider support with zero key exposure, deterministic fallback when no key is set, and undoable per-user CRDT transactions.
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
| `EVAL_MODE` | `false` | Enables `POST /api/eval/session` when `true` |
| `EMBEDDED_REALTIME` | `true` | Attach WS server to API port for compact deploys |
| `EMBEDDED_WORKER` | `true` | Run AI worker inside API process for compact deploys |
| `COMPACT_EVERY_UPDATES` | `50` | Trigger snapshot compaction every N updates |
| `AI_PROVIDER` | `auto` | `gemini`, `openai`, `auto`, or `mock` |
| `GEMINI_API_KEY` | *(empty)* | Server-only Gemini API key |
| `OPENAI_API_KEY` | *(empty)* | Server-only OpenAI API key |
| `AI_MODEL` | *(provider default)* | Optional model override |
| `VITE_API_URL` | *(same-origin / :3001)* | Public API base URL for Vite build |
| `VITE_WS_URL` | *(derived from API)* | Public WS base URL for Vite build |

## Testing & Performance Benchmark

```bash
npm run build:server
npm test
npm run test:perf
```

The integration suite verifies:
- Registration, login, password hashing, and session revocation
- Exact evaluation endpoints (`POST /api/eval/session`, `GET/POST/PATCH /api/boards/:id/objects`)
- `EVAL_MODE=false` returns `404` on `/api/eval/session`
- Strict RBAC (`viewer` and `commenter` blocked from modifying objects on both REST and WebSocket)
- Concurrent object creation and field-level updates
- Multiple simultaneous WebSocket clients (10+ editors) syncing instantaneously
- Multi-instance CRDT synchronization across two separate realtime instances over pub/sub
- Offline edits and reconnect state-vector merging
- Snapshot compaction, server restart recovery, and zero lost edits
- Version history creation & live CRDT version restore synced to connected clients
- Per-user `Y.UndoManager` isolating undo/redo from other collaborators' edits
- Async AI facilitator jobs (cluster, diagram, summary, critique) + exact undo rollback
- Comment threads, replies, resolve/reopen, `@mention` parsing, and unread notifications

## Deployment

Use [`render.yaml`](render.yaml) to deploy strictly on Render's free tier (PostgreSQL `free`, Redis/Key Value `free`, API + embedded WebSocket + embedded AI Worker `free`, and Static Web Client) with HTTPS and persistent WebSockets. `EVAL_MODE=true` is preconfigured for the evaluation deployment. For multi-container deployments with a dedicated worker process, use [`docker-compose.yml`](docker-compose.yml) or set `EMBEDDED_WORKER=false` alongside a separate `services/worker` instance.

## Documentation

- [Technical Walkthrough (`docs/WALKTHROUGH.md`)](docs/WALKTHROUGH.md)
- [API Reference (`docs/API.md`)](docs/API.md)
