# Mirro — Technical Walkthrough

This document explains the core distributed-systems and collaborative-editing mechanics implemented in Mirro.

---

## 1. How Yjs Resolves Concurrent Conflicts

Every board's authoritative state is stored in a single `Y.Doc` containing a top-level `Y.Map<Y.Map<unknown>>` named `objects` (plus a `meta` map). Each whiteboard object (`sticky`, `rect`, `ellipse`, `text`, `connector`, `frame`) is its own nested `Y.Map` keyed by its immutable object `id`.

Because every property (`x`, `y`, `w`, `h`, `text`, `fill`, `stroke`, `zIndex`, `fromId`, `toId`) is an independent CRDT register inside that object's `Y.Map`:

- **Disjoint property edits merge without conflict**: If Alice moves sticky `s1` (`x`, `y`) while Bob concurrently edits `s1`'s text (`text`) and Carol changes its color (`fill`), all three updates commute and converge to the exact same state containing Alice's coordinates, Bob's text, and Carol's color.
- **Same-property concurrent edits converge deterministically**: Yjs uses Lamport-style logical clocks `(clientID, clock)` with deterministic tie-breaking so every replica reaches bit-identical state regardless of message arrival order.
- **Concurrent object creation**: Different object IDs inserted simultaneously never overwrite one another.
- **Unified write path**: Canvas WebSocket frames, REST API mutations (`POST`/`PATCH`/`DELETE /api/boards/:id/objects`), template insertions, AI facilitator outputs, and version restores ALL mutate the exact same `Y.Doc` through `BoardDocManager` (`services/core/src/board-store.ts`).

---

## 2. How Offline Edits Merge

Each browser client maintains its own `Y.Doc` inside `BoardSessionController` (`apps/web/src/store/boardSession.ts`) and periodically caches the encoded binary Yjs state (`Y.encodeStateAsUpdate(doc)`) in `localStorage` (up to ~3 MB per board).

When a client goes offline:
1. Local edits continue applying immediately to the in-memory `Y.Doc` with the user's `userOrigin`, updating the HTML5 canvas at 60 FPS and saving to the local cache.
2. When the WebSocket reconnects:
   - The client sends a `WS_MSG_REQUEST_DIFF` (`0x04`) frame containing its `Y.encodeStateVector(doc)`.
   - The server computes `Y.encodeStateAsUpdate(serverDoc, clientStateVector)` and replies with only the missing remote operations (`0x02`).
   - If the user has edit permission (`canEdit(role)`), the client sends its own `WS_MSG_CLIENT_UPDATE` (`0x03`) update back to the server.
3. Because Yjs updates are idempotent, commutative, and associative, both client and server merge offline changes cleanly with zero lost unrelated edits.

---

## 3. How Snapshots and Incremental Updates Are Stored

Persistence uses two PostgreSQL tables defined in `services/core/src/migrations.ts`:

- **`board_snapshots`** — stores the latest compacted binary Yjs snapshot (`BYTEA`), the monotonic sequence watermark `last_seq` (`BIGINT`), `object_count`, and `updated_at`.
- **`board_updates`** — append-only log storing every incremental binary Yjs update (`update_data BYTEA`) with a globally monotonic `seq BIGSERIAL PRIMARY KEY`, `board_id`, `author_id`, `source`, and `created_at`.

Recovery after a server restart (`BoardDocManager.loadBoard`):
1. Read `board_snapshots` for `board_id` (if present), apply `snapshot` with origin `'hydrate'`, and initialize `lastSeq = snapshot.last_seq`.
2. Query `SELECT seq, update_data FROM board_updates WHERE board_id = $1 AND seq > $2 ORDER BY seq ASC` and apply every subsequent update in order.
3. Because snapshot + tail replay reproduces the exact CRDT state, no committed mutation is ever lost on crash or restart.

All local writes for a board are serialized through a per-board `persistChain` promise so database sequence numbers remain consistent and writes are never dropped under bursts.

---

## 4. How Compaction Works (Without Losing Concurrent Edits)

Compaction (`BoardDocManager.compactBoard`) runs automatically every `COMPACT_EVERY_UPDATES` updates (default `50`) and on a periodic timer (`COMPACT_INTERVAL_MS`, default `60000` ms), or explicitly via `POST /api/boards/:boardId/compact`.

The watermark-safe algorithm prevents losing concurrent writes during compaction:
1. Flush the current board's `persistChain`.
2. Open a PostgreSQL transaction.
3. Read the current `board_snapshots` row (`baseDoc`, `baseSeq`).
4. Read `watermarkSeq = MAX(seq)` from `board_updates` for this `board_id`.
5. Replay **strictly** the updates with `baseSeq < seq <= watermarkSeq` onto `baseDoc` — never encoding an arbitrary in-memory state whose sequence watermark might be stale relative to another instance's concurrent writes.
6. Encode `compacted = Y.encodeStateAsUpdate(baseDoc)` and upsert `board_snapshots` with `last_seq = watermarkSeq`.
7. Delete only rows matching `WHERE board_id = $1 AND seq <= $2` (`watermarkSeq`). Any concurrent update inserted with `seq > watermarkSeq` remains untouched in `board_updates` and will be replayed on recovery or folded into the next compaction cycle.

---

## 5. How AI Results Remain Undoable

Every canvas-mutating AI operation (`cluster`, `diagram`, `summary`) produces a Zod-validated list of `AIOperation` records (`create`, `patch`, `delete`) with deterministic object IDs. (The bonus `critique` action generates anchored AI comment threads stored in PostgreSQL with `is_ai = true` rather than mutating canvas objects, so it stores `inverse = null` and is not a canvas undo entry.)

When the AI worker completes a job (`services/core/src/ai-processor.ts`):
1. `applyAiOperations()` executes **every** operation in the batch inside a **single atomic Yjs transaction** tagged with `origin = user:<initiatingUserId>:ai:<jobId>`.
2. Before mutating or creating each object, it captures an exact `AIOperationInverse` record:
   - `createdIds`: objects newly inserted by the AI job (deleted on undo)
   - `previousObjects`: full prior snapshots of any modified objects (e.g., clustered sticky notes moved/recolored — restored on undo)
   - `deletedObjects`: full prior snapshots of any deleted objects (restored on undo)
3. Because the AI batch runs with the initiating user's origin:
   - In direct CRDT/Yjs usage with `createUserUndoManager(doc, origin)`, calling `undoManager.undo()` rolls back the entire AI operation in one step without affecting other users' edits.
   - Across page reloads and server restarts, `inverse` is persisted in PostgreSQL (`ai_jobs.inverse JSONB`). Clicking **Undo AI** in the AI panel always calls `POST /api/boards/:boardId/ai/jobs/:jobId/undo`. Pressing `Ctrl+Z` first calls `undoManager.undo()` for local canvas edits and falls back to the AI undo endpoint when the local undo stack is empty. Both enforce initiating-user/owner authorization, call `revertAiOperations()` inside a single Yjs transaction, persist the undo update, and broadcast it to all connected collaborators immediately.

---

## 6. How Permissions Are Enforced

Permissions are enforced **strictly server-side** across both HTTP and WebSocket paths — client-side button disabling is strictly UX.

Roles (hierarchical): `viewer (1) < commenter (2) < editor (3) < owner (4)`.

- **REST API (`services/api/src/server.ts`)**: Every route calls `requireBoardAccess(req, reply, boardId, checkFn)`, which:
  1. Verifies the HS256 JWT signature (`timingSafeEqual`) and expiration, and checks the DB `sessions` table for revocation.
  2. Resolves role server-side via `repo.resolveBoardAccess()` from `board_members`, `workspace_members`, eval-scoped board claims (strictly matching `boardId`), or valid non-revoked, non-expired `share_links`.
  3. Rejects `viewer` and `commenter` with `403 Forbidden` on `POST`/`PATCH`/`DELETE /objects`, version writes/restores, snapshot compaction (`POST /compact`), canvas AI edits, and template inserts.
  4. Rejects `viewer` with `403 Forbidden` on comments, replies, resolve/reopen actions, and AI critique jobs.
  5. Restricts board settings, member management, share link creation/revocation, and board deletion to `owner`.
- **WebSocket (`services/realtime/src/server.ts`)**:
  1. Upgrade verifies JWT / share token and board access before admitting the socket (closing with `4401`/`4403` otherwise).
  2. Every incoming binary `WS_MSG_CLIENT_UPDATE` (`0x03`) frame re-checks `canEdit(client.role)`. Read-only roles (`viewer`, `commenter`) receive an error frame and their bytes are **dropped** before reaching `Y.applyUpdate` or PostgreSQL.

---

## 7. How the System Scales Across Realtime Instances

Mirro supports horizontal scaling of stateless API and WebSocket realtime instances behind a load balancer:

- **Shared durable state**: PostgreSQL is the single source of truth for metadata, binary snapshots, incremental updates, comments, notifications, versions, and AI job state.
- **Cross-instance CRDT fan-out**: Every realtime instance generates a unique `instanceId`. When an instance persists a Yjs update to PostgreSQL, it publishes `{ boardId, updateBase64, instanceId, seq }` to Redis pub/sub channel `mirro:board:<boardId>:updates`.
  - All other instances subscribed to that board receive the message, skip if `msg.instanceId === this.instanceId`, apply the binary update to their local `Y.Doc` with origin `'remote-bus'` (preventing re-persistence/echo loops), and immediately broadcast the frame to their connected WebSocket clients.
- **Cross-instance cursor presence**: Cursor positions and leave events fan out over Redis channel `mirro:board:<boardId>:presence`.
- **Cross-instance events**: Comment updates, AI job progress transitions, and version restores broadcast over `mirro:board:<boardId>:events`.
- **Decoupled AI workers**: Background AI jobs are pushed to Redis list queue `mirro:ai:jobs` (`RPUSH` / `BLPOP`) so any number of worker replicas can process jobs concurrently without blocking API or WebSocket event loops.
- **Zero-dependency testability**: Both `BoardDocManager` and `AiJobProcessor` depend only on the `MessageBus` interface, allowing `InMemoryMessageBus` in local dev and automated multi-instance integration tests.

### Verification Scope (Live vs Local)

- **Live Render deployment** (`mirro-api` with `db: "postgres"`, `bus: "redis"`, `EMBEDDED_REALTIME=true`, `EMBEDDED_WORKER=true`): verified 6 simultaneous WebSocket editors, offline reconnect merge, version restore, 4-role REST + WS RBAC, comments/replies/resolve/reopen/`@mentions`/notifications, and async AI `cluster`/`diagram`/`summary` + undo + `critique` comments.
- **Local integration tests**: verified 10 simultaneous WebSocket editors, snapshot compaction & restart recovery, per-user `Y.UndoManager` isolation, 2,000-object cold DB load (`129.5 ms`), and cross-instance sync across two `BoardDocManager` instances sharing `InMemoryMessageBus`.
- **Two live Redis-backed server instances**: implemented in `RedisMessageBus` (`services/core/src/bus.ts`) using `mirro:board:<boardId>:updates` and `mirro:board:<boardId>:presence`, but **not verified live against two separate Render instances** because Render's free tier runs a single `mirro-api` instance (no paid infrastructure was provisioned).
- **Voice-to-sticky**: implemented in `apps/web/src/components/BoardPage.tsx` via the browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) with graceful unsupported fallback; **not verified with a live microphone** in automated headless tests.
