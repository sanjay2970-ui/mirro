# Mirro API Reference

All authenticated endpoints accept:

```
Authorization: Bearer <token>
```

Share-link access is also supported via `X-Share-Token: <shareToken>` or `?shareToken=<shareToken>`.

## Health

- `GET /health` — Service health, DB backend, bus backend, `evalMode`, and AI provider status.

## Authentication

- `POST /api/auth/register` — `{ email, password, name }` → `201 { token, user, defaultWorkspace, starterBoardId }`
- `POST /api/auth/login` — `{ email, password }` → `200 { token, user }`
- `POST /api/auth/logout` — Revokes current session
- `GET /api/auth/me` — Returns current user

## Workspaces & Boards

- `GET /api/workspaces` / `POST /api/workspaces`
- `GET /api/boards?workspaceId=...` / `POST /api/boards`
- `GET /api/boards/:boardId` / `PATCH /api/boards/:boardId` / `DELETE /api/boards/:boardId`
- `POST /api/boards/:boardId/members` / `DELETE /api/boards/:boardId/members/:userId`
- `GET /api/boards/:boardId/share-links` / `POST /api/boards/:boardId/share-links` / `DELETE /api/boards/:boardId/share-links/:linkId`
- `POST /api/boards/:boardId/template` — Insert template objects

## Evaluation Endpoints (requires `EVAL_MODE=true`)

Returns `404` when `EVAL_MODE` is not `true`.

### `POST /api/eval/session`

Creates a fresh board with four users (`owner`, `editor`, `commenter`, `viewer`).

```json
{
  "board_id": "brd_...",
  "owner_token": "...",
  "editor_token": "...",
  "commenter_token": "...",
  "viewer_token": "..."
}
```

To open an evaluation board directly in the web client:

```
<APP_URL>/#/board/<board_id>?token=<owner_token>
```

### `GET /api/boards/:board_id/objects`

```json
{
  "objects": [
    {
      "id": "obj_...",
      "type": "sticky",
      "x": 100,
      "y": 100,
      "w": 200,
      "h": 150,
      "text": "Example"
    }
  ]
}
```

### `POST /api/boards/:board_id/objects`

Requires `owner` or `editor`. Returns `403` for `commenter` and `viewer`.

```json
{
  "type": "sticky",
  "x": 100,
  "y": 100,
  "w": 200,
  "h": 150,
  "text": "Example"
}
```

Response (`201`):

```json
{ "id": "obj_..." }
```

### `PATCH /api/boards/:board_id/objects/:id`

Requires `owner` or `editor`. Updates only the supplied fields and broadcasts immediately via CRDT to connected WebSocket clients.

### `DELETE /api/boards/:board_id/objects/:id`

Requires `owner` or `editor`.

## Persistence & Version History

- `GET /api/boards/:boardId/versions`
- `POST /api/boards/:boardId/versions` — `{ label }`
- `POST /api/boards/:boardId/versions/:versionId/restore` — Restores as live CRDT transaction
- `POST /api/boards/:boardId/compact` — Triggers watermark-safe snapshot compaction

## Comments & Notifications

- `GET /api/boards/:boardId/comments`
- `POST /api/boards/:boardId/comments` — `{ objectId, body }` (supports `@mentions`)
- `POST /api/boards/:boardId/comments/:commentId/replies` — `{ body }`
- `PATCH /api/boards/:boardId/comments/:commentId` — `{ resolved: boolean }`
- `GET /api/notifications` — `{ items, unreadCount }`
- `POST /api/notifications/read` — `{ id? }`

## AI Facilitator

- `GET /api/boards/:boardId/ai/jobs`
- `GET /api/boards/:boardId/ai/jobs/:jobId`
- `POST /api/boards/:boardId/ai/jobs` — `{ type: "cluster|diagram|summary|critique", prompt?, selectedObjectIds? }` → `202 { job }`
- `POST /api/boards/:boardId/ai/jobs/:jobId/undo` — Reverts AI CRDT transaction for initiating user (or owner)

## WebSocket Sync Protocol (`/ws?boardId=...&token=...`)

Binary frames (1-byte tag prefix):
- `0x01` + stateVector — Client sync step 1
- `0x02` + yjsUpdate — Server authoritative state / incremental update
- `0x03` + yjsUpdate — Client CRDT edit (rejected server-side for `viewer` and `commenter`)
- `0x04` + stateVector — Client reconnect diff request (offline merge)

Text JSON frames:
- `connected`, `cursor`, `cursor_leave`, `event`, `error`, `ping`, `pong`
