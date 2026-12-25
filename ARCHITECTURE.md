# Mirro — System Architecture

This document describes Mirro's system architecture, data model, synchronization protocols, and key engineering trade-offs.

---

## 1. High-Level Architecture Diagram

```mermaid
flowchart TB
    subgraph Clients["Browser & Evaluation Clients"]
        Web["React + Vite + TypeScript Web Client\n(HTML5 Canvas 2D + Yjs + localStorage cache)"]
        Eval["Evaluation Harness / REST Clients\n(Authorization: Bearer <token>)"]
    end

    subgraph Hosting["Render Free-Tier Production (render.yaml) / Docker Compose"]
        subgraph ApiProc["mirro-api (Fastify Node.js Service)"]
            REST["REST API & RBAC Layer\n(Zod validation, scrypt + HS256 JWT)"]
            RT["Realtime Sync Service (/ws)\n(WebSocket binary Yjs framing + presence)"]
            Worker["AI Facilitator Worker\n(EMBEDDED_WORKER=true on free tier;\nstandalone services/worker in Docker Compose)"]
            DocMgr["BoardDocManager\n(Authoritative Y.Doc cache, persistChain,\nwatermark compaction, version restore)"]
        end

        PG[("PostgreSQL\nMetadata, users, sessions,\nboard_snapshots (BYTEA),\nboard_updates (BIGSERIAL),\nversions, comments, ai_jobs")]
        Redis[("Redis / Key Value\nPub/Sub (updates, presence, events)\n& Job Queue (mirro:ai:jobs)")]
    end

    LLM["External LLM Provider (Optional)\nGemini / OpenAI JSON mode\n(Falls back to deterministic engine when unset)"]

    Web -- "HTTPS REST" --> REST
    Eval -- "HTTPS REST" --> REST
    Web -- "WSS Binary Yjs + JSON Cursors" --> RT

    REST --> DocMgr
    RT --> DocMgr
    Worker --> DocMgr

    REST -- "SQL (pg.Pool)" --> PG
    DocMgr -- "Snapshots & Append-only Updates" --> PG
    DocMgr <-->|"Pub/Sub Fan-out"| Redis
    RT <-->|"Cursor & Event Fan-out"| Redis
    REST -- "Enqueue AI Jobs (RPUSH)" --> Redis
    Redis -- "Consume Jobs (BLPOP)" --> Worker
    Worker -- "Optional HTTPS" --> LLM
```

### Service Boundaries (TypeScript Monorepo)

| Package / Service | Responsibility |
| --- | --- |
| `packages/shared` | Shared domain types, Zod schemas, hierarchical role helpers, Yjs CRDT mutation/inverse helpers, board templates, and AI facilitator provider + deterministic fallback engine. |
| `services/core` | Environment loader, `DbClient` (`pg.Pool` + PGlite fallback), SQL migrations, `scrypt` password hashing & HS256 JWT auth, `MessageBus` (`ioredis` + in-memory fallback), `BoardDocManager`, SQL repositories, and `AiJobProcessor`. |
| `services/api` | Fastify REST API exposing auth, workspaces, boards, share links, evaluation endpoints, versions/compaction, comments/notifications, and AI jobs. Optionally embeds `realtime` and `worker` for compact/free-tier hosting. |
| `services/realtime` | Standalone WebSocket + Yjs sync server with upgrade authentication, per-frame server-side RBAC, presence cursor fan-out, and reconnect state-vector diff sync. |
| `services/worker` | Standalone async AI worker consuming from `mirro:ai:jobs` with periodic recovery sweep for stale `queued` jobs. |
| `apps/web` | React + Vite + Tailwind CSS + HTML5 Canvas 2D renderer with viewport culling, floating/contextual toolbars, inline editing, side panels, SVG/PNG/PDF export, voice-to-sticky, and offline Yjs caching. |

---

## 2. Data Model

### Entity-Relationship Diagram (PostgreSQL)

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o{ workspaces : owns
    users ||--o{ workspace_members : joins
    workspaces ||--o{ workspace_members : has
    workspaces ||--o{ boards : contains
    boards ||--o{ board_members : grants
    users ||--o{ board_members : holds
    boards ||--o{ share_links : exposes
    boards ||--|| board_snapshots : compacts_to
    boards ||--o{ board_updates : logs
    boards ||--o{ board_versions : checkpoints
    boards ||--o{ comments : hosts
    comments ||--o{ comment_replies : contains
    users ||--o{ notifications : receives
    boards ||--o{ ai_jobs : queues

    users {
        text id PK
        text email UK
        text name
        text password_hash
        text avatar_color
        timestamptz created_at
    }
    sessions {
        text id PK
        text user_id FK
        timestamptz expires_at
        timestamptz revoked_at
    }
    workspaces {
        text id PK
        text name
        text slug
        text owner_id FK
    }
    boards {
        text id PK
        text workspace_id FK
        text title
        text description
        boolean is_eval
        timestamptz updated_at
    }
    board_members {
        text board_id PK,FK
        text user_id PK,FK
        text role "owner|editor|commenter|viewer"
    }
    share_links {
        text id PK
        text board_id FK
        text token UK
        text permission "editor|commenter|viewer"
        timestamptz expires_at
        timestamptz revoked_at
    }
    board_snapshots {
        text board_id PK,FK
        bytea snapshot "Compacted binary Yjs state"
        bigint last_seq "Sequence watermark"
        int object_count
        timestamptz updated_at
    }
    board_updates {
        bigserial seq PK
        text board_id FK
        bytea update_data "Incremental binary Yjs update"
        text author_id
        text source
        timestamptz created_at
    }
    board_versions {
        text id PK
        text board_id FK
        text label
        bytea snapshot
        bigint seq
        int object_count
        int byte_size
        text author_name
        timestamptz created_at
    }
    comments {
        text id PK
        text board_id FK
        text object_id "Nullable for board-level thread"
        text author_id
        text body
        jsonb mentions
        boolean resolved
        boolean is_ai
    }
    comment_replies {
        text id PK
        text comment_id FK
        text author_id
        text body
        jsonb mentions
    }
    notifications {
        text id PK
        text user_id FK
        text board_id FK
        text comment_id
        text type "mention|reply|ai_complete|share"
        timestamptz read_at
    }
    ai_jobs {
        text id PK
        text board_id FK
        text type "cluster|diagram|summary|critique"
        text status "queued|running|completed|failed"
        int progress
        text provider
        text prompt
        jsonb selected_object_ids
        text initiating_user_id
        jsonb operations
        jsonb inverse "Exact rollback snapshot"
        timestamptz undone_at
    }
```

### Authoritative Yjs CRDT Document Schema

Each board maps to one `Y.Doc`:
- `objects`: `Y.Map<Y.Map<unknown>>` keyed by immutable object `id`.
  - Fields stored independently inside each nested `Y.Map`: `id`, `type` (`sticky | rect | ellipse | text | connector | frame`), `x`, `y`, `w`, `h`, `text`, `color`, `fill`, `stroke`, `strokeWidth`, `fontSize`, `zIndex`, `fromId`, `toId`, `fromX`, `fromY`, `toX`, `toY`, `locked`, `rotation`, `createdBy`, `updatedBy`, `createdAt`, `updatedAt`, `aiJobId`, `meta`.
- `meta`: `Y.Map<unknown>` for future board-level CRDT metadata.

### WebSocket Binary Wire Protocol (`/ws`)

- Binary frames use a 1-byte tag prefix:
  - `0x01` + stateVector: client sync step 1
  - `0x02` + yjsUpdate: server authoritative state or incremental CRDT update
  - `0x03` + yjsUpdate: client CRDT edit (server re-checks `canEdit(role)` on every frame)
  - `0x04` + stateVector: client reconnect diff request (offline merge)
- UTF-8 JSON text frames carry `connected`, `cursor`, `cursor_leave`, `event`, `error`, `ping`, and `pong`.

---

## 3. Key Engineering Trade-offs

| Decision | Chosen Approach | Alternative Considered | Rationale & Trade-off |
| --- | --- | --- | --- |
| **Canvas Renderer** | Direct HTML5 Canvas 2D with `requestAnimationFrame` dirty flag + viewport culling outside React state | DOM / SVG elements or heavy canvas framework (Konva/Fabric) | Handles 2,000+ objects smoothly (1.06 ms culling pass per 60 frames) with minimal bundle size and zero React re-render storms during drag/pan/zoom. Trade-off: requires custom hit-testing and inline textarea overlay for editing. |
| **CRDT Object Granularity** | `Y.Map<Y.Map<unknown>>` (per-field registers) | Flat JSON object strings inside `Y.Map` | Concurrent edits to different fields of the same object (e.g., move + text edit + recolor) merge without clobbering. Trade-off: slightly larger encoded snapshot (~853 KB for 2,000 objects) vs JSON strings. |
| **Persistence & Compaction** | Binary snapshot + append-only `board_updates` log with DB-transaction `MAX(seq)` watermark compaction | Overwriting full snapshot on every edit | Fast durable appends, safe restart recovery, and zero lost concurrent edits during compaction. Trade-off: replay cost grows linearly until compaction runs (mitigated by `COMPACT_EVERY_UPDATES=50` and timer). |
| **AI Undo Mechanism** | Single atomic CRDT tx with initiating user origin + persisted `inverse` JSONB snapshot | Snapshot-only rollback | Both direct Yjs `UndoManager.undo()` and post-reload REST `POST /ai/jobs/:id/undo` cleanly revert only the AI operation without reverting collaborators' unrelated edits. Trade-off: stores inverse object snapshots in `ai_jobs` table. |
| **AI Provider Strategy** | Provider-agnostic JSON mode (Gemini / OpenAI) + Zod validation + deterministic fallback | Hard dependency on a single LLM API | Never exposes API keys to browsers, never fails evaluation when no LLM key is configured, and validates every structured payload before mutating the CRDT. Trade-off: deterministic fallback is rule-based rather than generative. |
| **Auth & Permissions** | Built-in `node:crypto` `scrypt` + HS256 JWT + DB `sessions` revocation + per-frame WS RBAC | External Auth0/Clerk or stateless-only JWT | Zero native addon issues, zero third-party auth lock-in, immediate logout revocation, and airtight server-side enforcement across REST, WS, and share links. Trade-off: requires a lightweight DB lookup per request for session revocation. |
| **Hosting Topology (Free Tier)** | Single Render Docker web service (`EMBEDDED_REALTIME=true`, `EMBEDDED_WORKER=true`) backed by managed Postgres + Redis | Separate Render paid worker + multiple WS replicas | Eliminates paid worker plans while keeping the exact same `MessageBus` + `BoardDocManager` architecture used by `docker-compose.yml` for horizontal scaling. Trade-off: free tier sleeps after 15 min idle and runs a single API/WS process. |
| **Local Dev / Test Database** | `pg.Pool` in production + `@electric-sql/pglite` (WASM PostgreSQL) fallback when `DATABASE_URL` is unset | SQLite mock or requiring Docker everywhere | Runs **real PostgreSQL SQL** (`BYTEA`, `JSONB`, `BIGSERIAL`, transactions) locally and in CI with zero Docker dependency. Trade-off: WASM PGlite is single-process only; production always uses PostgreSQL. |
| **Offline Persistence** | `localStorage` Yjs binary cache (capped at ~3 MB/board) + reconnect state-vector diff | IndexedDB (`y-indexeddb`) | Zero extra runtime dependency, instant cold hydrate, simple reconnect merge. Trade-off: ~3 MB cap suits typical boards but very large boards would benefit from IndexedDB. |

---

## 4. Deep Dive

See [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) for step-by-step walkthroughs of CRDT conflict resolution, offline merging, compaction safety, undoable AI transactions, RBAC enforcement, and multi-instance scaling.
