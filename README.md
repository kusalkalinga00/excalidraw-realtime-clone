# Excalidraw Realtime Clone (React + Hono + Cloudflare Workers)

![App screenshot](./screen-shot.png)

## Overview

This project is a lightweight, production‑grade example of a collaborative whiteboard built on top of Excalidraw with true realtime sync. It uses Cloudflare Workers and Durable Objects to host a stateful WebSocket server per “room,” and a React SPA for the client UI. Each drawing room is identified by `:drawId` and maps to a single Durable Object instance that maintains the canonical scene and broadcasts live updates to connected clients.

Use this as a reference for building low‑latency, globally available realtime apps (whiteboards, multiplayer canvases, cursors, and shared documents) without running your own servers.

## Key features

- Realtime collaboration over WebSockets (live cursors, scene elements, embedded image files)
- Optional room edit passphrase: open viewing/downloads by default, authenticated editing (PBKDF2-SHA256 hash only; any passphrase holder can edit, change, or remove it; no recovery)
- Excalidraw+-style share links: rotatable/revocable edit and view link tokens plus link-only (`viewAccess: "link"`) rooms where no snapshot, pointer/follow/viewport relay, meta, or file download is available without a valid credential
- Persisted editable room name ("room metadata") via `GET`/`PUT /api/rooms/:roomId/meta` (80 code point max, control chars rejected, protected rooms require Bearer), broadcast as `{ type: "meta", name, updatedAt }` to connected sockets
- Server-side version history snapshots (`auto`, `manual`, and `pre-restore`) with list/create/get/rename/delete/restore HTTP endpoints under `/api/rooms/:roomId/snapshots`, automatic capture on first edit / interval / last disconnect, retention caps and pruning, scene-cap enforcement, and convergent versioned restore broadcast to authorized sockets
- Hybrid large-image storage: small images stay inline dataURLs, large images upload to Cloudflare R2 via `/api/rooms/:roomId/files/:fileId` and sync as validated `fileRefs`
- Per-socket message/byte token-bucket rate limits, authentication-attempt throttles, upload rate limits, and a 50-connection-per-room cap
- Room cleanup after 90 days without connections via Durable Object alarm, plus `/api/health` and structured JSON logs
- Room-per-drawing via Durable Objects (`idFromName(drawId)`) for isolated state
- Authoritative, per-element server merge using Excalidraw's conflict rule (converges concurrent edits, deletes/tombstones, undo/redo, and text/style changes)
- Initial state sync on connect from DO storage ("cold start" resume) with legacy `"elements"` storage migration
- Client‑side scene diffing + throttling, event buffering, and reconnect with bounded exponential backoff
- Connection status badge (Connecting / Connected / Reconnecting) beside interactive room name, room access, display name, and Share chips; inline room rename for editors, a display-name dialog ("You: …"), a passphrase dialog for unlocking, setting, changing, and removing the room passphrase, a loading card until the first snapshot, and a Share dialog with view/edit link management
- Room page polish: Share opens a dialog to copy the room URL or manage link-only access, view links, and edit links (with a manual-copy fallback input), tab title and recent-room entries track the live room name, invalid room links get a friendly page, root route has not-found/error pages (devtools only in dev), and a personal shape library persists in `localStorage` per browser
- Hybrid image sync: small images inline, large images uploaded to R2 and fetched by peers/late joiners, with non-blocking notices for upload/download progress, blocked local-only images, access changes, and sync errors
- Friendly remote cursors: deterministic `Guest XXXX` display names derived from the per-tab user id (overridable with a local display name), deterministic colors, and 15s cursor expiry
- SPA routing with URL rooms: `/excalidraw/:drawId`
- Landing page to create or join rooms by ID or link, with a device-local list of recently visited rooms (last 20)
- Type‑safe message contracts with Zod and strict payload validation/limits

## Architecture

- Client: React app (Vite + TanStack Router) renders Excalidraw and opens a WebSocket to `/api/ws/:drawingId` (same-origin `ws:`/`wss:` by default; optional `VITE_API` override for both WS and HTTP API requests). It sends the stored room passphrase before `setup` on every open, renders `viewModeEnabled` until an editor role is confirmed, handles `auth` role broadcasts, syncs large images through the R2 file endpoints, and reads/updates room metadata through the typed client in `room-meta-api.ts`.
- Edge runtime: Cloudflare Worker (Hono) serves `/api/ws/:drawingId`, `/api/health`, `/api/rooms/:roomId/auth`, `/api/rooms/:roomId/meta`, `/api/rooms/:roomId/links`, `/api/rooms/:roomId/links/:kind`, `/api/rooms/:roomId/access`, `/api/rooms/:roomId/snapshots`, `/api/rooms/:roomId/snapshots/:snapshotId`, `/api/rooms/:roomId/snapshots/:snapshotId/restore`, and `/api/rooms/:roomId/files/:fileId`; `/api/*` is routed to the Worker before static assets (`run_worker_first`), so API requests never fall through to the SPA fallback; non-upgrade `/api/ws` requests get `400` text (`Expected Upgrade: websocket`) instead of `index.html`. The Worker validates room ids, overwrites the internal `x-room-client-ip` header from `CF-Connecting-IP` (fallback `local`), enforces a same-origin + optional `ALLOWED_ORIGINS` CORS allow-list (including rejecting disallowed cross-origin WebSocket upgrades before they reach the Durable Object), and forwards the request to the room's Durable Object.
- Room id validation: the decoded `:drawingId` must be 1–256 characters (same limit as protocol ids) and may contain URL-encoded special characters; invalid ids get `400` text on `/api/ws` and `400` JSON `{ code: "INVALID_ROOM_ID" }` on `/api/rooms`. The Worker requires a case-insensitive `Upgrade: websocket` header and forwards the upgrade to the Durable Object identified by `idFromName(drawingId)`.
- Durable Object: Holds the authoritative scene (elements including tombstones, inline files, R2 file refs), auth record, room meta record, room links/access record, and snapshot history (summary index plus captured scenes); validates and merges incoming changes, persists before broadcasting the canonical snapshot to authorized sockets, captures/prunes auto snapshots, restores snapshots with bumped versions, and enforces connection/rate/auth/link-only/scene-size limits.
- R2 (optional): `ROOM_FILES` binding stores uploaded images under `rooms/<sha256(roomId)>/files/<encodeURIComponent(fileId)>`; scene sync carries only validated `StoredFileRef` metadata.

Request/flow

1. Client connects → sends a raw `"setup"` message (re-sent on every reconnect).
2. Durable Object replies to the requester with the canonical snapshot `{ type: "elementChange", data: [...], files: {...}, revision }`.
3. Clients send two kinds of events:
   - `pointer` (live cursor), Zod-validated then relayed to peers except the sender; never persisted or merged into room state.
   - `elementChange` (changed/new elements including tombstones + new files), validated, merged per element id, persisted, then broadcast canonically to all sockets including the sender.
4. Local scene changes are sent from Excalidraw's `onChange` (not pointer up) with a short throttle, only sending elements/files that differ from the last server-known state and skipping remote-applied updates.
5. Remote/initial snapshots are applied via `restoreElements` + `reconcileElements(local, remote, appState)` + `updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER })`; incoming files are added with `addFiles`. Hydration and remote updates never enter local undo history, and local in-progress/pre-hydration edits are preserved and sent once hydrated.

## Tech stack

- React 19, Vite 6, TanStack Router 1.x
- Excalidraw UI (`@excalidraw/excalidraw`)
- Hono (HTTP router) on Cloudflare Workers
- Cloudflare Durable Objects for stateful, per‑room coordination
- Zod for runtime validation of socket messages

## Project structure (high‑level)

- `src/react-app/components/ExcalidrawComponent.tsx` – Canvas UI, hydration/reconciliation, scene diffing, files, presence, socket integration
- `src/react-app/components/ShareDialog.tsx` – HUD Share chip + accessible share dialog (copy link, access toggle, view/edit link management, manual-copy fallback)
- `src/react-app/components/PrivateRoomCard.tsx` – full-page "This room is private" gate with share-link/passphrase field and Go home
- `src/react-app/link-tokens.ts` – URL `#link=` parsing/stripping, room share URL builder, `localStorage` maps for active room link tokens and cached created-link tokens (Zod-validated, capped)
- `src/react-app/links-api.ts` – typed client for `GET /links`, `POST`/`DELETE /links/:kind`, and `PUT /access` with optional Bearer credential
- `src/react-app/share-links-ui.ts` – pure share-dialog logic: role matrix copy, manager/member mode, link row/cached-token state, token reconciliation, error mapping
- `src/react-app/components/RoomLoading.tsx` – centered non-blocking "Loading room…" overlay until hydration
- `src/react-app/components/client-feedback.ts`, `client-feedback.css` – HUD badges/chips/popovers, toast notices and builders, loading indicator, route message page styles
- `src/react-app/room-title.ts` – `formatRoomTitle(roomId, name?)` pure tab-title formatter
- `src/react-app/room-name.ts` – pure room metadata merge (`mergeRoomMeta`) and rename error-to-message mapping
- `src/react-app/components/RoomName.tsx` – HUD room name chip with inline rename (editors) or read-only label (viewers)
- `src/react-app/components/DisplayNameControl.tsx` – HUD "You: …" chip and display-name popover
- `src/react-app/library-storage.ts` – `localStorage` adapter (key `excalidraw-library`) for the personal shape library
- `src/react-app/room-router.ts` – URL rewrite pair, room id param decoding, and client-side `isValidRoomId` (1–256 chars)
- `src/react-app/hooks/socket.tsx` – Reconnecting WebSocket client, URL resolution, buffered sends (`ws://localhost:5173/api/ws/:id` in dev)
- `src/react-app/routes/__root.tsx` – root layout, not-found and error pages, dev-only TanStack Router devtools
- `src/react-app/routes/excalidraw/$drawId.tsx` – Route that validates the decoded room id and mounts a fresh component (keyed by `drawId`) per room
- `src/types/event.schema.ts` – Zod schemas, protocol/security/rate-limit constants, auth state schema, `RoomMetaSchema`/`RoomMetaMessageSchema`, `RoomLinksStateSchema`/`RoomLinksMessageSchema`, snapshot constants (`MAX_AUTO_SNAPSHOTS`, `MAX_MANUAL_SNAPSHOTS`, `AUTO_SNAPSHOT_INTERVAL_MS`, `MAX_SNAPSHOT_NAME_LENGTH`), `SnapshotKindSchema`/`SnapshotSummarySchema`/`SnapshotsMessageSchema`, `StoredFileRef`, `WS_ERROR_CODES` (including `LINK_REQUIRED`/`INVALID_LINK`/`SNAPSHOT_NOT_FOUND`/`SNAPSHOT_LIMIT`/`INVALID_SNAPSHOT_ID`), and `parseClientMessage` validation
- `src/types/scene.ts` – Per-element/file/fileRef merge rules (including cross-map inline vs R2 refs), storage load/migration, client diff helpers
- `src/worker/index.ts` – Hono app, health, `/api/ws/:drawingId`, `/api/rooms/:roomId/auth`, `/api/rooms/:roomId/meta`, `/api/rooms/:roomId/links`, `/api/rooms/:roomId/links/:kind`, `/api/rooms/:roomId/access`, `/api/rooms/:roomId/snapshots`, `/api/rooms/:roomId/snapshots/:snapshotId`, `/api/rooms/:roomId/snapshots/:snapshotId/restore`, `/api/rooms/:roomId/files/:fileId`, room id validation, CORS, internal IP header
- `src/worker/room-id.ts` – Room id validation helper (1–256 decoded characters)
- `src/worker/cors.ts` – Pure CORS allow-list helpers (`parseAllowedOrigins`, `isOriginAllowed`, `buildCorsHeaders`): exact scheme+host+port matching, same-origin always allowed, optional `*`, `Origin: null` rejected unless `*`
- `src/worker/durable-object.ts` – `ExcalidrawWebSocketServer` DO: auth/roles, share link/access management, link-only enforcement, rate limiting, connection caps, room metadata, validate → merge → persist → broadcast, snapshot endpoints/auto capture/restore, R2 file endpoints, alarm cleanup
- `src/worker/auth.ts` – PBKDF2-SHA256 passphrase hashing/verification, constant-time compare, auth record sanitization/transitions, Bearer parsing
- `src/worker/share-links.ts` – Share link token generation/hash/constant-time verify, per-kind versioned links state sanitization/transitions, credential resolution and role/access matrix helpers, management-auth rules
- `src/worker/room-meta.ts` – Room name validation/normalization, meta update body validation, stored meta schema/sanitization, and storage key helpers
- `src/worker/snapshots.ts` – Pure snapshot logic: id generation/validation, index sanitize/prune, auto-snapshot decision, capture/strip (live elements and referenced files only), restore scene builder (version bumps, tombstones, files union), snapshot name/actor and request body validation, snapshot storage key helpers
- `src/react-app/room-meta-api.ts` – Typed client for `GET`/`PUT` room metadata (`fetchRoomMeta`, `updateRoomMeta`, `RoomMetaApiError`) and client-side room name validation
- `src/worker/rate-limit.ts` – Pure token-bucket and fixed-window throttle helpers (injected clock) plus socket attachment state
- `src/worker/file-store.ts` – R2 key derivation, file id validation, quota evaluation, upload metadata/download headers, head validation, paginated cleanup delete
- `src/worker/http.ts`, `src/worker/log.ts`, `src/worker/env.d.ts` – JSON response/body-drain helpers, structured JSON logger, `ROOM_FILES` binding and `ALLOWED_ORIGINS` env types
- `tests/unit/` – `bun test` unit tests; `scripts/integration-test.ts` – end-to-end WebSocket, auth, file/R2, rate-limit, cap, cleanup-coverage, and persistence suite against the dev server
- `wrangler.json` – Worker, Durable Object binding, and assets config (`run_worker_first` for `/api/*`); `wrangler.r2.json` – same plus the optional R2 bucket binding `ROOM_FILES` (selected with `ENABLE_R2=1`)
- `vite.config.ts` – Vite + Cloudflare + TanStack Router plugins; dev `server.cors: false` lets the Worker own `/api/*` CORS/preflight in dev
- `.env.example` – Documents the optional `VITE_API` override and the Worker-side `ALLOWED_ORIGINS` requirement for cross-origin APIs (no `.env` required)
- `.github/workflows/ci.yml` – CI: lint, unit tests, integration tests, and `bun run check`

## How it works (contract)

Wire messages (room WebSocket `/api/ws/:drawingId`). All client frames are validated before any state mutation or broadcast; invalid frames get an error to the sender only and the socket stays connected.

Client → server

- `"setup"` (raw string) or `{ "type": "setup" }` – request the canonical snapshot for this socket only.
- Auth:
  - Shape: `{ "type": "auth", "token": string }` (passphrase) **or** `{ "type": "auth", "linkToken": string }` (share link token), never both.
  - Failure codes: wrong/malformed passphrase returns `INVALID_TOKEN` / `INVALID_PASSPHRASE`; wrong link token returns `INVALID_LINK`; attempts are throttled per socket (5/60s) and per IP+room (10/5min) and return `RATE_LIMITED` with `retryAfterMs`. Tokens are never echoed in errors/logs.
  - Success replies `{ type: "auth", protected, role, viewAccess? }` with the socket's resolved role (editor/viewer; see the role matrix below). On an unprotected public room a passphrase-style auth still succeeds as editor for backward compatibility.
  - On a link-only room the socket starts unauthorized: before a successful auth it may only send `auth`, `setup` (sender-only `LINK_REQUIRED` error instead of a snapshot), or other frames which are rejected/dropped; it receives no broadcasts and is closed with WS code `4403` after a 10s auth deadline.
- Pointer:
  - Shape: `{ "type": "pointer", "data": { "userId": string, "x": number, "y": number } }`
  - Behavior: ephemeral cursor relay; broadcast to every other socket in the room (never echoed to the sender) and never persisted or merged into room state. Allowed for viewers.
- Element change:
  - Shape: `{ "type": "elementChange", "data": Element[], "files"?: Record<string, BinaryFileData>, "fileRefs"?: Record<string, StoredFileRef> }`
  - Legacy shape `{ "type": "elementChange", "data": Element[] }` (no `files`/`fileRefs`) is still accepted.
  - `Element` requires `id`, `type`, `version`, `versionNonce`, `isDeleted` (extra Excalidraw fields are preserved). Deleted elements are tombstones and are sent/persisted like any other element.
  - `StoredFileRef` is a loose object (no `dataURL` allowed): `{ id, mimeType (allowed image MIME), created, version?, size (int 0..10 MiB), storage: "r2" }`. `fileRefs` max 100/message; an id cannot appear in both `files` and `fileRefs` in one payload.
  - Server validates every incoming `fileRef` against `ROOM_FILES.head(key)`: object must exist, `size` must match, `httpMetadata.contentType` must equal `mimeType`, and `customMetadata.fileId` (when present) must match. Failure returns sender-only `INVALID_FILE_REF` with no mutation/broadcast/persistence.
  - Behavior: viewers on a protected room get sender-only `{ type: "error", code: "READ_ONLY", message: "Editing requires the room passphrase" }` and no mutation/broadcast/persistence. Editors' changes are merged into canonical room state per element `id`; inline files + R2 refs are merged per `id`; persisted with `await storage.put`; then broadcast as the canonical snapshot to ALL sockets including the sender.
- Scene size cap: the persisted scene (`JSON.stringify({ version, revision, elements, files, fileRefs })` as UTF-8 bytes) is capped at `MAX_SCENE_BYTES` = 6 MiB (headroom under the 8 MB SQLite Durable Object key+value entry limit). After merge and before persist, if the merged scene exceeds the cap AND is larger than the current scene, the server rejects the change sender-only with `{ type: "error", code: "SCENE_TOO_LARGE", message }` (no state change, no broadcast) and logs `scene.too_large` with `roomHash`, `currentBytes`, `nextBytes`, and `maxBytes`. Changes that shrink or keep the scene size — such as deleting an element or replacing an image with a smaller version — remain accepted even when the room is already over the cap, so editors can recover. The client remembers the rejected element/file signatures and does not automatically re-send the same payload; deleting the offending content sends a tombstone (or nothing when undo removes it locally), clears the warning, and resumes sync without a reload.
- Practical limits: 512 KiB max UTF-8 message (oversized frames are rejected with `MESSAGE_TOO_LARGE`), 5000 elements per message, 100 inline files + 100 fileRefs per message, 380 KiB max dataURL chars per inline file, 10 MiB max uploaded file, 6 MiB max persisted scene JSON (UTF-8 bytes), room R2 quota 200 files / 100 MiB. The client classifies files: dataURLs ≤ 380 KiB stay inline; larger valid allowed images (decoded bytes ≤ 10 MiB) upload to R2 via the HTTP endpoints; oversized (> 10 MiB), malformed, or unsupported images stay local with a notice and referencing elements are omitted from sync. Note Excalidraw 0.18 itself resizes inserted images to a 1440px maximum dimension and rejects files over 4 MB at insertion, so the 10 MiB guard is defense-in-depth for direct/non-UI payloads (server 413 responses are still enforced and mapped to the same local-only notice).

Server → client

- Setup reply (requester only): `{ "type": "elementChange", "data": canonicalElements, "files": filesMap, "fileRefs"?: fileRefsMap, "revision": number, "auth": { "protected": boolean, "role": "editor" | "viewer" } }`
- Accepted scene change (all authorized sockets): same shape as setup reply; `data` is the full canonical array (including tombstones), `files` is the full files map, `fileRefs` is included only when non-empty, `auth` is per-recipient, and `revision` increments monotonically only when canonical state actually changed. No-op updates produce no write and no broadcast. Older clients that only parse `{ type: "elementChange", data: [...] }` keep working; auth/fileRefs fields are ignored/stripped as unknown fields.
- Auth state reply/broadcast: `{ "type": "auth", "protected": boolean, "role": "editor" | "viewer", "viewAccess"?: "public" | "link", "grant"?: "passphrase" | "edit-link" | "view-link" | "public" }` after a successful WS `auth` message and to authorized sockets when passphrase or links/access state changes. `grant` identifies how that socket's access is currently granted (used by the client to learn which stored link kind is active and to drop a revoked/rotated token). Passphrase changes re-evaluate grants (passphrase grants are tied to `authVersion`; link grants keep working if still active), so set/change downgrades unauthenticated/public sockets to viewer and remove promotes public sockets to editor. Parsed by the client as part of `ServerMessageSchema` via `AuthStateMessageSchema`.
- Room links update (authorized sockets): `{ "type": "links", "viewAccess": "public" | "link", "links": { "view": { "active": boolean, "createdAt": number | null }, "edit": { "active": boolean, "createdAt": number | null } } }` after every links/access change. Parsed as part of `ServerMessageSchema` via `RoomLinksMessageSchema`; never contains tokens or hashes.
- Room metadata update (authorized sockets): `{ "type": "meta", "name": string | null, "updatedAt": number | null }` after a successful `PUT /api/rooms/:roomId/meta` that changes the name. Parsed as part of `ServerMessageSchema` via `RoomMetaMessageSchema`; current metadata is also available from `GET /api/rooms/:roomId/meta`.
- Snapshot history update (authorized sockets only; never unauthorized link-only sockets): `{ "type": "snapshots", "reason": "created" | "renamed" | "deleted" | "restored", "snapshotId": string, "by": string | null }` after successful HTTP create/rename/delete/restore. `by` carries the display name for `"created"` (the creation `createdBy`) and `"restored"` (the restore `by`), and is `null` otherwise. Parsed as part of `ServerMessageSchema` via `SnapshotsMessageSchema`; automatic captures do not emit this broadcast.
- Pointer relay (other sockets): `{ "type": "pointer", "data": { "userId", "x", "y" } }`
- Error (sender only): `{ "type": "error", "code": string, "message": string, "retryAfterMs"?: number }` with codes `INVALID_JSON`, `INVALID_MESSAGE`, `UNKNOWN_MESSAGE_TYPE`, `INVALID_PAYLOAD`, `MESSAGE_TOO_LARGE`, `BINARY_NOT_SUPPORTED`, `PERSISTENCE_FAILED`, `SCENE_TOO_LARGE`, `READ_ONLY`, `INVALID_TOKEN`, `RATE_LIMITED`, `INVALID_PASSPHRASE`, `INVALID_LINK`, `LINK_REQUIRED`, `INVALID_FILE_REF` (plus `SNAPSHOT_NOT_FOUND`, `SNAPSHOT_LIMIT`, `INVALID_SNAPSHOT_ID` exported for the snapshot HTTP endpoints). Also exported as `WS_ERROR_CODES` in `src/types/event.schema.ts`.

Merge rule

- Server is authoritative and convergent. For the same element `id`, the incoming element wins when its `version` is higher; if versions are equal, the one with the lowest `versionNonce` wins (matching `@excalidraw/excalidraw`'s `reconcileElements`). Equal version + nonce is a no-op (idempotent).
- Existing elements absent from an incoming (partial/stale) payload are kept. Tombstones are never dropped, so stale non-deleted sends cannot resurrect deleted elements.
- Files and file refs are keyed by `id`, merged with the same strict version rule (existing entry is kept unless incoming `version` is strictly higher). Inline files and R2 refs share one id space: the higher version wins across maps, ties keep the existing entry, and the losing entry is removed. Missing entries are added. Accepted files/refs are not deleted by element tombstones (they remain available for undo until replaced or overwritten); the client only attaches inline files/refs on outgoing changes when they are referenced by live (non-deleted) elements, so deleting an image never re-sends its orphaned file data.
- If persistence fails, the in-memory canonical state is not advanced and the sender receives a `PERSISTENCE_FAILED` error; no uncommitted state is broadcast.
- If the merged scene would grow past `MAX_SCENE_BYTES`, the merged state is discarded, the sender receives `SCENE_TOO_LARGE` (no persist, no state advance, no broadcast), and `scene.too_large` is logged. Shrinking/same-size updates are accepted even if the stored scene is already above the cap.

### Room edit passphrase / share links / trust model

- **Unprotected room** (default, backward compatible): every socket is an `editor`; while the room is fully open (no passphrase, `viewAccess: "public"`, no active edit link) anyone may claim/set a passphrase via `PUT /api/rooms/:roomId/auth`, manage links/access, or authenticate over WS (which just replies editor). Once protected, link-only, or carrying an active edit link, management and auth mutations require an editor-resolving credential (in an unprotected room both edit and view links resolve to editor). When `viewAccess` stays `"public"`, links do not restrict access; a view link holder is still an editor in an unprotected room.
- **Protected room, public viewing** (`viewAccess: "public"`, default): anyone can connect, view the scene, relay cursors, fetch `GET /auth`/`GET /links`/`GET /meta`, and download files by URL without a passphrase. Only passphrase or edit-link holders get `editor` and may send `elementChange`, upload files (`PUT .../files/...`), or update meta; a protected room view-link holder is a `viewer`.
- **Link-only viewing** (`viewAccess: "link"`): a socket/HTTP caller without a valid credential (passphrase, edit-link token, or view-link token) cannot see the room at all — no snapshot, no pointer/follow/viewport relay in either direction, no meta, no links broadcasts, no file downloads. `GET /links` and `GET /auth` stay open (they reveal only booleans/timestamps). `GET /meta` and `GET`/`HEAD` files require `Authorization: Bearer <credential>` (`401 LINK_REQUIRED` when missing, `401 INVALID_LINK` when wrong, sharing the per-IP failure throttle → `429 RATE_LIMITED` + `Retry-After`). WS upgrades are accepted but the socket starts unauthorized, may only send `auth` (and `setup`, which gets sender-only `LINK_REQUIRED`), receives no broadcasts, has pointer/follow/viewport frames dropped, and is closed with `4403` after a 10s auth deadline. Live uncredentialed sockets are closed when switching to link-only: they get `{ type: "error", code: "LINK_REQUIRED" }` and WS close `4403` reason `"LINK_REQUIRED"`.
- **Share link model**: tokens are 32 random bytes encoded as 43 base64url characters (`crypto.getRandomValues`), designed to be shared as URL fragments. Only the SHA-256 hex hash, `createdAt`, and a per-kind monotonic `version` counter are stored under DO storage key `"links"` as `{ version: 1, viewAccess, view: { hash, createdAt, version } | null, edit: { ... } | null, counters: { view, edit } }` (Zod-sanitized on load; corrupt/missing records load as `{ version: 1, viewAccess: "public", view: null, edit: null, counters: { view: 0, edit: 0 } }`). Plaintext tokens are returned only once from `POST /links/:kind`. Hashes are compared in constant time. Creating/rotating increments that kind's version; deleting clears the record (idempotent) while preserving the counter so stale socket grants can never be revalidated.
- **Socket grant reconciliation (hibernation-safe)**: the WS attachment stores `role`, `authVersion`, `grant: "passphrase" | "edit-link" | "view-link" | "public" | null` (`null` = unauthorized/link-only pending auth), the per-kind `grantVersion` for link grants, and `authDeadlineAt` for unauthorized sockets. `readSocketState` re-validates passphrase grants against `authVersion`, link grants against the active link record + current version counter, and public grants against `viewAccess === "public"`. Sockets that lose their grant fall back to public access if allowed; otherwise they are closed with `4403 LINK_REQUIRED`. An edit-link editor on a public-role room downgrades to `viewer` on rotation/revocation; on a link-only room it loses view access and is closed.
- **Role / credential matrix**:

  | Room | viewAccess | Credential | Result |
  |---|---|---|---|
  | unprotected | public | none / wrong / passphrase-style | editor (`public`) |
  | unprotected | public | edit link | editor (`edit-link`) |
  | unprotected | public | view link | editor (`view-link`) — open rooms let viewers edit |
  | unprotected | link | none | denied `LINK_REQUIRED` |
  | unprotected | link | wrong (including passphrase) | denied `INVALID_LINK` |
  | unprotected | link | edit link | editor (`edit-link`) |
  | unprotected | link | view link | editor (`view-link`) — unprotected room rule |
  | protected | public | none / wrong | viewer (`public`) |
  | protected | public | passphrase | editor (`passphrase`) |
  | protected | public | edit link | editor (`edit-link`) |
  | protected | public | view link | viewer (`view-link`) |
  | protected | link | none | denied `LINK_REQUIRED` |
  | protected | link | wrong | denied `INVALID_LINK` |
  | protected | link | passphrase | editor (`passphrase`) |
  | protected | link | edit link | editor (`edit-link`) |
  | protected | link | view link | viewer (`view-link`) |

  Resolution order for a raw Bearer/credential is passphrase (only when protected) → edit link → view link, using one shared helper in `src/worker/share-links.ts`.
- **Trust caveat**: there are no accounts or ownership records. Anyone who knows the passphrase can edit, change the passphrase, or remove it, and there is no recovery mechanism. Viewing/downloading is open to anyone with the room URL only while `viewAccess` is `"public"`; link-only rooms require a valid credential, and link tokens grant access until rotated/revoked. The passphrase is never stored in plaintext: the DO stores a PBKDF2-SHA256 record (100,000 iterations, 16-byte random salt, 32-byte derived key, base64) under storage key `"auth"` and verifies with constant-time comparison (`crypto.subtle.timingSafeEqual` with a constant-time fallback). Every set/change/remove increments `authVersion` and is persisted with `await` before broadcast/reconciliation.
- **HTTP auth endpoints**:
  - `GET /api/rooms/:roomId/auth` → `200 { protected: boolean }` (no secret).
  - `PUT /api/rooms/:roomId/auth` body `{ token: string }` — when the room is not fully open requires a Bearer credential that resolves to the `editor` role under the current room state (see management authorization below); fully open rooms allow anonymous set/change. Validates new passphrase (trimmed 8–128 chars, rejects control chars/whitespace-only → `400 INVALID_PASSPHRASE`), hashes new salt, bumps `authVersion`, persists awaited, downgrades all sockets to viewer + broadcasts auth state, returns `200 { protected: true, authVersion }`. Missing/invalid/wrong-role Bearer → `401 INVALID_TOKEN`; throttled → `429 RATE_LIMITED` + `Retry-After`.
  - `DELETE /api/rooms/:roomId/auth` — when the room is not fully open requires a Bearer credential that resolves to the `editor` role under the current room state (same rule as `PUT /auth`); clears token, protected=false, bumps `authVersion`, persists awaited, promotes all sockets to editor + broadcasts auth state, returns `200 { protected: false, authVersion }`. Idempotent `200` when already unprotected (after the management auth check when the room is not fully open).
  - Editor actions (`PUT /meta`, `PUT` files) on protected rooms accept `Authorization: Bearer <passphrase or edit-link token>`; view-link credentials are not editor credentials on protected rooms (in unprotected rooms a view link resolves to editor).

### Share links and access endpoints

- `GET /api/rooms/:roomId/links` — open to everyone → `200 RoomLinksState` (`{ viewAccess, links: { view: { active, createdAt }, edit: { active, createdAt } } }`); never returns tokens or hashes.
- `POST /api/rooms/:roomId/links/:kind` (`kind` = `view` | `edit`) — creates or **rotates** that link token, returns `200 { kind, token, state: RoomLinksState }`. The plaintext token is returned only here. Invalid kind → `400 INVALID_LINK_KIND`.
- `DELETE /api/rooms/:roomId/links/:kind` — revokes that link → `200 RoomLinksState`; idempotent when already inactive.
- `PUT /api/rooms/:roomId/access` — body `{ "viewAccess": "public" | "link" }` → `200 RoomLinksState`; malformed JSON/shape/value → `400 INVALID_BODY`. Same value is a no-op `200`.
- **Management and auth-mutation authorization** for `PUT`/`DELETE /auth`, `POST`/`DELETE /links/:kind`, and `PUT /access` (all share one helper): if the room is fully open (no passphrase, `viewAccess: "public"`, no active edit link) anyone may make the request without a credential. Otherwise the request requires `Authorization: Bearer <credential>` that resolves to the `editor` role under the current room state (see role matrix): `401 INVALID_TOKEN` when missing, invalid, or resolving to `viewer`/denied, and `429 RATE_LIMITED` + `Retry-After` through the shared per-IP failure throttle. In protected rooms only the passphrase or edit-link token qualifies (a view link is a viewer); in unprotected rooms any valid link token qualifies because view links resolve to editor — including unprotected link-only rooms, where a view link can manage links/access and set a passphrase.
- Every successful links/access change persists under `"links"` with a single awaited `storage.put` **before** mutating memory/broadcasting (`500 PERSISTENCE_FAILED` with no state change on failure), logs `room.links_change` `{ roomHash, kind }` or `room.access_change` `{ roomHash, viewAccess }` (never tokens), broadcasts `{ type: "links", ...state }` to authorized sockets, re-evaluates every socket, and closes sockets that no longer have view access with `{ type: "error", code: "LINK_REQUIRED" }` + WS close `4403` reason `"LINK_REQUIRED"`. Sockets whose role/grant changed receive an updated `{ type: "auth", protected, role, viewAccess }`.
- Other methods → `405 METHOD_NOT_ALLOWED` with `Allow: GET` / `POST, DELETE` / `PUT`; invalid room id → `400 INVALID_ROOM_ID`; CORS/preflight inherited from `/api/*`.

### Room metadata endpoint

- Persisted under DO storage key `"meta"` as `{ version: 1, name: string | null, updatedAt: number | null }` (Zod-sanitized on load; missing/corrupt records load as `{ name: null, updatedAt: null }`).
- `GET /api/rooms/:roomId/meta` — open to everyone in public viewing mode (including viewers on protected rooms) → `200 { name: string | null, updatedAt: number | null }`. On link-only rooms requires `Authorization: Bearer <passphrase | edit-link | view-link>` (`401 LINK_REQUIRED` missing, `401 INVALID_LINK` wrong, `429 RATE_LIMITED` + `Retry-After` after throttling).
- `PUT /api/rooms/:roomId/meta` — body `{ "name": string | null }` (JSON, ≤ 4 KiB; malformed JSON/shape or oversized body → `400 INVALID_BODY`). `name` is trimmed; `null` or empty after trimming clears it to `null`; control chars (`<= 0x1f`, `0x7f`) and names over 80 code points (counted by code points, so emoji count once) → `400 INVALID_ROOM_NAME`. On protected rooms requires an editor credential (`Authorization: Bearer <passphrase | edit-link>`) through the shared auth helper/throttle (`401 INVALID_TOKEN`, `429 RATE_LIMITED` + `Retry-After`); on unprotected link-only rooms requires any valid link credential (a view-link holder is an editor there; missing → `LINK_REQUIRED`, wrong → `INVALID_LINK`); otherwise open rooms allow anyone. Per-IP+room limit of 30 meta updates / 60 s with a bounded in-memory map (`429 RATE_LIMITED` + `Retry-After`). Persists under `"meta"` with `updatedAt = Date.now()` awaited before mutating memory; write failures return `500 PERSISTENCE_FAILED` with no state change. Success returns `200 { name, updatedAt }`, broadcasts `{ type: "meta", name, updatedAt }` to every connected socket, and logs `room.meta_change` with `roomHash` only (never the name text). An idempotent same-name PUT still returns `200` without a new write or broadcast. A successful PUT on a room with no connected sockets and no scheduled alarm arms the 90-day retention alarm so meta-only rooms are cleaned up.
- Other methods → `405 METHOD_NOT_ALLOWED` with `Allow: GET, PUT`; invalid room id → `400 INVALID_ROOM_ID`. CORS headers and `OPTIONS` `204` preflight are inherited from `/api/*` (GET/PUT allowed).

### Version history (snapshots)

- **Storage**: the snapshot index is persisted under DO key `"snapshots"` as a Zod-sanitized array of `SnapshotSummary` records (newest first, invalid/duplicate entries dropped on load); each captured scene is stored under `"snapshot:<id>"` as a `PersistedScene` with tombstones stripped and only inline files / R2 file refs referenced by live elements kept. Snapshot ids use `${createdAt base36}-${8 random base36 chars}` (max 64 chars, validated against `^[0-9a-z]+-[0-9a-z]{8}$`). Summary shape: `{ id, createdAt, kind: "auto" | "manual" | "pre-restore", name: string | null, createdBy: string | null, revision, elementCount, bytes }`, where `elementCount` counts non-deleted elements and `bytes` is the UTF-8 byte length of the captured persisted scene JSON. Snapshot state loads in the DO constructor's `blockConcurrencyWhile` alongside scene/auth/meta/links.
- **Auto snapshots**: after an accepted `elementChange` is persisted, an `auto` snapshot is captured when (there is no `auto` snapshot yet and the scene has at least one live element) OR `AUTO_SNAPSHOT_INTERVAL_MS` (10 minutes) elapsed since the newest `auto` snapshot, AND the scene revision differs from the newest snapshot of any kind. When the last socket disconnects, an `auto` snapshot is also captured if the revision changed since the newest snapshot of any kind. Snapshotting runs after the canonical broadcast and never fails the elementChange: capture errors are logged as `persistence.failed` (`operation: "snapshot.auto"`) and ignored. Automatic captures are silent on the wire (no `snapshots` broadcast); they appear in list/get responses and broadcasts are emitted for HTTP create/rename/delete/restore.
- **Retention**: manual snapshots are capped at `MAX_MANUAL_SNAPSHOTS` = 50 (creating #51 returns `409 SNAPSHOT_LIMIT`); `auto` and `pre-restore` snapshots share a pool capped at `MAX_AUTO_SNAPSHOTS` = 50. Whenever a snapshot is added, oldest overflow entries in each pool are pruned and their `snapshot:<id>` scene keys are deleted in the same storage transaction (logged as `snapshot.prune`). HTTP snapshot mutations on a room with no connected sockets arm the 90-day retention alarm (mirroring meta PUT); `alarm()` cleanup (`storage.deleteAll()`) also resets the in-memory snapshot index, snapshot rate-limit map, and other in-memory state.
- **Endpoints** (JSON; Bearer credentials via `Authorization: Bearer <passphrase | link token>`; body limit 4 KiB; "view" auth follows `GET /meta`, "edit" auth follows `PUT /meta`):
  - `GET /api/rooms/:roomId/snapshots` (view) → `200 { snapshots: SnapshotSummary[] }` newest first.
  - `POST /api/rooms/:roomId/snapshots` (edit) body `{ name?: string | null, createdBy?: string | null }` → `201 { snapshot }` with kind `"manual"`. Name/createdBy are trimmed; empty/whitespace becomes `null`; name > 80 chars or createdBy > 64 chars → `400 INVALID_BODY`. At 50 manual snapshots → `409 SNAPSHOT_LIMIT`. Broadcasts `snapshots` `created` with `by = createdBy`.
  - `GET /api/rooms/:roomId/snapshots/:snapshotId` (view) → `200 { snapshot, scene: { elements, files, fileRefs } }` (captured scene; tombstones excluded).
  - `PATCH /api/rooms/:roomId/snapshots/:snapshotId` (edit) body `{ name: string | null }` → `200 { snapshot }`. Patching an `auto`/`pre-restore` snapshot converts it to `manual` (pins it; counts toward the manual limit and returns `409 SNAPSHOT_LIMIT` when 50 manual snapshots exist). Same-name manual patch is an idempotent `200` without a write or broadcast. Broadcasts `snapshots` `renamed` with `by = null`.
  - `DELETE /api/rooms/:roomId/snapshots/:snapshotId` (edit) → `204` (no body); deletes the index entry and captured scene key. Broadcasts `snapshots` `deleted` with `by = null`.
  - `POST /api/rooms/:roomId/snapshots/:snapshotId/restore` (edit) body `{ by?: string | null }` → `200 { preRestore: SnapshotSummary, revision: number }`.
  - Create/rename/delete/restore share a per-IP+room fixed-window limit of 30 operations / 60 s (`429 RATE_LIMITED` + `Retry-After` and `retryAfterSeconds`). Malformed snapshot id → `400 INVALID_SNAPSHOT_ID`; unknown snapshot → `404 SNAPSHOT_NOT_FOUND`; wrong method → `405 METHOD_NOT_ALLOWED` with `Allow: GET, POST` / `GET, PATCH, DELETE` / `POST`; invalid room id → `400 INVALID_ROOM_ID`; malformed/oversized JSON body → `400 INVALID_BODY`; persistence failures → `500 PERSISTENCE_FAILED` with no in-memory change.
  - Authorization follows the existing role matrix: in protected public-viewing rooms anyone may list/get snapshots and only passphrase/edit-link holders may create/rename/delete/restore (view links → `401 INVALID_TOKEN`); in link-only rooms list/get require any valid credential (`401 LINK_REQUIRED` missing, `401 INVALID_LINK` wrong) and edits require an editor credential (on an unprotected link-only room a view link resolves to editor). `snapshots` broadcasts go only to authorized sockets and never to unauthorized link-only sockets.
- **Restore semantics**: restoring first captures the current canonical scene as a `pre-restore` snapshot (`createdBy = by`, name `null`, counts in the auto/pre-restore pool), then builds the restored scene via the pure `buildRestoredScene(current, snapshotScene, now, randomNonce)` helper in `src/worker/snapshots.ts`: every snapshot element gets `version = max(currentVersionOfId ?? 0, snapshotVersion) + 1`, a fresh random `versionNonce`, and `updated = now`; every current live element absent from the snapshot becomes a tombstone with bumped version/nonce/updated; existing tombstones are kept; inline files and R2 file refs are the union of current live-referenced entries and snapshot entries with snapshot entries winning on id conflicts across both maps; elements deleted since the snapshot come back as live elements. If the restored scene is larger than `MAX_SCENE_BYTES` (respecting the existing env override) AND larger than the current scene, restore is rejected with `413 SCENE_TOO_LARGE` and no state change, pre-restore capture, or broadcast. Otherwise the restored scene, pre-restore captured scene, new index, and pruned scene-key deletes are persisted in one storage transaction, the revision increments, the full canonical `elementChange` snapshot is broadcast to every authorized socket using the accepted-edit path (per-socket `auth`), then `{ type: "snapshots", reason: "restored", snapshotId, by }` is broadcast. Restored versions are strictly higher than both current and snapshot versions, so stale clients sending old element versions lose the `elementWins` merge rule and converge; the response returns `{ preRestore, revision }`.
- **Logs**: `snapshot.create` with `{ roomHash, kind, bytes }`, `snapshot.restore` with `{ roomHash }`, `snapshot.delete` with `{ roomHash }`, `snapshot.prune` with `{ roomHash }`, and `snapshot.rate_limited` with `{ roomHash, retryAfterSeconds }`. Snapshot names and display names are never logged.

### Client access and large-image UX

- **HUD access chip**: sits beside the passive connection badge in `.excal-client-hud` (no overlap at desktop/tablet/mobile widths; narrow viewports keep both in the top strip above the Excalidraw toolbar and the dialog becomes a fixed sheet below it). The chip is a button with `aria-haspopup="dialog"`; the popover has `role="dialog"`, `aria-labelledby`/`aria-describedby`, `aria-busy` while pending, a labelled password input (16px font; show/hide toggle), inline `role="alert"` errors that keep the field content, Escape/outside-click close that returns focus to the chip, and reduced-motion-safe styles.
- **States/actions**: locked viewer (`View only`, amber lock) unlocks with the room passphrase; locked editor (`Editing`, protected) can change the passphrase or remove it via an inline confirmation; open-room editor (`Editing`) can set a passphrase. Passphrase helper copy explains sharing the room link for viewing and the passphrase separately for editing.
- **Passphrase storage/state**: the token lives only in `sessionStorage` under `excalidraw-room-access:<drawId>` (storage access is guarded) and only after the server confirms `editor` over WS. It is never put in URLs, logs, notices, or error messages, and is cleared on invalid/expired saved tokens (one-time notice), external editor→viewer downgrades (force-refreshes the canonical scene and shows "You now have view-only access."), passphrase removal, or explicit invalidation. Own set/change/remove mutations swallow the transient server role broadcast while completing HTTP + WS re-auth; 400/401/429 errors stay inline in the dialog. While the initial role is unknown or on viewer sockets `viewModeEnabled` is true; viewers can still pan/zoom/export/receive pointers and files.
- **Large image sync**: files ≤ `maxFileDataUrlChars` (380 KiB) stay inline dataURLs. Larger valid images (allowed image MIME, valid fileId, decoded bytes ≤ 10 MiB) upload raw bytes via `PUT /api/rooms/:roomId/files/:fileId` before the client announces the image element plus its `fileRefs` entry in the same `elementChange`; uploads are concurrency-limited (3), retried up to 5 attempts on network/408/429/5xx with jittered backoff honoring `Retry-After`, and stop on 401/403 or terminal 4xx. Peers and late joiners receive `fileRefs` in snapshots, fetch missing refs with `GET /api/rooms/:roomId/files/:fileId`, convert bytes to dataURLs, and add them to Excalidraw; downloads dedupe by id, retry bounded 404s/transient failures, and abort on unmount. Oversized (>10 MiB), malformed, or unsupported images stay local with a concise notice; network-failed uploads that exhaust their attempts are requeued on browser online/socket reconnect, while server/HTTP terminal failures stay local-only; downloaded/known `fileRefs` ids are never re-uploaded or inlined. Outgoing `elementChange` payloads only include inline files/refs referenced by at least one live (non-deleted) image element; Excalidraw keeps image files after element deletion for undo, so without this filter a tombstone would re-attach the orphaned dataURL and prevent shrinking. If undo restores an image whose file the server never accepted, the file is sent again with the restored live element.
- **Flow control**: outgoing pointer frames are throttled client-side to ≤30/s with a trailing final position; elementChange batching merges elements by id and unions inline files + fileRefs by id (including ref-only frames). `PERSISTENCE_FAILED` keeps its automatic retry; `READ_ONLY`, `INVALID_FILE_REF`, `FILE_NOT_FOUND`, `ROOM_STORAGE_LIMIT`, `FILE_TOO_LARGE`, `SCENE_TOO_LARGE`, auth, and rate-limit errors map to non-blocking notices or inline dialog errors. On `SCENE_TOO_LARGE` the client records the exact rejected element signatures and files/refs, clears optimistic sent markers, and does not enter the persistence retry loop; repeated `onChange`/sync triggers skip the rejected payload, and the persistent warning ("This room is full (scene too large). Remove images or elements to keep syncing — your latest changes aren't saved.") clears on the next accepted snapshot/reconnect or when removing the rejected content locally (for example undo of the paste) leaves the scene matching the server again. A genuinely new local change — deleting the image (tombstone without orphaned files), moving/editing it, or undo/redo — gets a new signature and is sent; once accepted, later edits sync without a reload.

### Client share links

- **Share URLs and fragments**: share links are `<origin>/excalidraw/<encoded room id>#link=<43-char base64url token>` (`buildShareUrl`, same room-path encoding as the router). On room load the client reads `#link=`, validates the exact 43-character `[A-Za-z0-9_-]` format, stores valid tokens in `localStorage` under `excalidraw-room-links` (`{ [roomId]: token }`, Zod-validated, capped at ~100 entries), and removes the fragment with `history.replaceState` while keeping path and query. Invalid `#link=` fragments are stripped without storing; unrelated fragments are untouched. The home page's Join field also stores a valid `#link=` token when a share URL is pasted, and `parseShareLinkInput` lets the private-room gate store a pasted link (links for another room store the token and navigate there). Recent-room links open link-only rooms because the component reads the stored token from `excalidraw-room-links` on mount. The token's kind (`view`/`edit`) is remembered per room in `localStorage` under `excalidraw-room-link-kinds` (cleared whenever the token is replaced/removed): known from the share dialog when this browser creates/rotates a link, or learned from the WS `auth` reply `grant` (`view-link`/`edit-link`). When a `links` update shows the stored token's kind became inactive or its `createdAt` changed (revoked/rotated), or an auto-auth reply falls back to `grant: "public"` for a stored link, the client drops the cached token so a connected client's Share "Copy link" no longer includes the dead `#link=` fragment without needing a reload.
- **Credentials**: `getRoomCredential()` is the single resolver: stored passphrase (sessionStorage) first, else the stored link token. WS opens send `{ "type": "auth", "token" }` or `{ "type": "auth", "linkToken" }` before `"setup"` on every (re)connect; `authenticateLink` sends link auth manually. HTTP meta GET/PUT, file GET/PUT, auth management, and links/access requests send `Authorization: Bearer <credential>` when available.
- **Terminal close and private gate**: `socket-terminal.ts` treats WebSocket close code `4403` as terminal; the socket hook stops reconnecting and exposes `terminalReason`, `stop()`, and `reconnect()`. `LINK_REQUIRED`/`INVALID_LINK` errors also stop the socket; invalid stored link tokens are cleared. If a link token for the room is already stored (for example an owner switching to link-only in an open room), the client reconnects with it once before giving up. Losing access unmounts the canvas and shows the full-page `PrivateRoomCard` ("This room is private" / "Ask the owner for a link to open it.") with a field for a pasted `#link=` share link (stored for the room) or plain passphrase (validated over WS `auth`), inline `role="alert"` errors, and Go home. Reconnecting only happens after a credential is supplied.
- **Created-link cache**: tokens are only returned by `POST /links/:kind`, so tokens created or rotated in this browser are cached in `localStorage` under `excalidraw-room-created-links` (`{ [roomId]: { view?, edit? } }`, Zod-validated, capped). Entries are dropped when a link is revoked or its `createdAt` changes on another client; active links without a cached token show "Active — reset to get a copyable link". In an open room the first created link token is also kept as the browser's own credential so management keeps working once an edit link makes credentials mandatory.
- **Share dialog**: `ShareDialog.tsx` with pure logic in `share-links-ui.ts`. Viewers and non-managers get Copy link for the current room URL (including their own link token when present) plus a line explaining who can open it. Editors who can manage links (fully open room, or holding an editor-resolving credential) can switch between "Anyone with the room URL can view" and "Only people with a link can open" (`PUT /access`); switching to link-only shows the inline confirm "People without a link will be disconnected." and auto-creates a view link when none exists (before the access change, so an uncredentialed owner keeps a credential and reconnects). View link and Edit link rows offer Create, Copy, Reset link (confirm "The old link will stop working.") and Turn off, with role explanations from the server matrix (including the unprotected-room note that view links can edit unless a passphrase is set). State stays live via `links` WS messages and `auth` replies. Errors show inline with `role="alert"`: `INVALID_TOKEN` → "Unlock editing to manage links.", `RATE_LIMITED` includes Retry-After seconds, plus network failures. The dialog mirrors `AccessControl` (role=dialog, focus move on open, Escape/outside close returning focus to the chip, `aria-busy`) and uses a scrollable sheet-style layout that fits a 375px viewport. Copying uses `navigator.clipboard.writeText` with an `execCommand` fallback, shows the `Link copied` success toast (`createShareLinkCopiedNotice`, auto-dismiss 3 s), and falls back to a selected manual-copy input if automatic copying fails.

### Room page UX and personal library

- **Share link**: the `Share` chip in `.excal-client-hud` opens `ShareDialog` (see "Client share links" above). Success shows a `Link copied` toast; if automatic copying fails, the URL appears selected for manual copying inside the dialog; Escape/outside click or the chip closes the dialog and returns focus to the chip.
- **Loading state**: a centered, non-blocking (`pointer-events: none`, `role="status"`) card reading "Loading room…" is shown until the first server snapshot is applied, then fades out (no fade/spinner animation under `prefers-reduced-motion`). It never covers the HUD's pointer events.
- **Routing fallbacks**: the root route renders friendly not-found and error pages (link home; error page also offers Reload) and mounts TanStack Router devtools only when `import.meta.env.DEV` (tree-shaken from production builds). `/excalidraw/$drawId` decodes the param and validates it with the server's 1–256 character rule (`isValidRoomId`); out-of-range ids render an "Invalid room link" page instead of mounting Excalidraw.
- **Tab title**: `formatRoomTitle(roomId, name?)` uses a non-empty room name when available (otherwise the room id), truncates the label to 60 characters with `…`, and appends `· Excalidraw Realtime`. The room sets `document.title` and restores the previous title on unmount.
- **Room name**: the HUD chip shows the persisted room name (or a muted "Untitled room"), truncated with the full value in `title`. Editors click (or Enter/Space) to rename inline: Enter/blur saves, Escape cancels, empty clears, with `validateRoomNameInput` inline errors and optimistic update/rollback. Viewers get a non-focusable read-only label. Initial `GET /meta`, live `{ type: "meta" }` broadcasts (newest `updatedAt` wins), and `PUT /meta` responses merge via `mergeRoomMeta`; the live name feeds the tab title and `recordRecentRoom`, and protected rooms send the stored passphrase as Bearer.
- **Display name**: the HUD "You: <name>" chip (falling back to the deterministic `Guest XXXX` name) opens an accessible dialog to set or clear the local display name via `validateDisplayName` + `setDisplayName`, available to viewers as well. Clearing reverts peers to the guest name.
- **Personal shape library**: `useHandleLibrary` with the `library-storage.ts` adapter persists the library in `localStorage` under `excalidraw-library`; storage access is wrapped in `try/catch` and corrupt/unknown stored data is ignored. The library is personal to the browser and is not synced to the room.
- **AI actions hidden**: `<Excalidraw aiEnabled={false}>` hides the non-functional Generate/text-to-diagram/AI entries; Mermaid-to-Excalidraw remains available as its own item in the extra-tools menu. Excalidraw 0.18 still renders the "Generate" section heading unconditionally, so a small CSS rule hides that orphan label.

### Large-file HTTP endpoints

- All under `/api/rooms/:roomId/...`; Worker validates room id (`400 JSON { code: "INVALID_ROOM_ID" }`), overwrites internal `x-room-client-ip`, and forwards to the room DO.
- **CORS (`/api/*`)**: same-origin requests (`Origin` equal to the request URL origin) and requests without an `Origin` header (curl, server-to-server) are always allowed; requests without `Origin` get no CORS headers unless `ALLOWED_ORIGINS` is `*` (then `Access-Control-Allow-Origin: *`). Cross-origin requests are allowed only when the normalized origin (scheme + host + non-default port) matches an entry in `ALLOWED_ORIGINS`, or when `ALLOWED_ORIGINS` contains `*`; `Origin: null` is rejected unless `*`. Allowed origins are echoed in `Access-Control-Allow-Origin` with `Vary: Origin`, methods `GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS`, headers `Authorization, Content-Type, X-File-Created, X-File-Version`, and max-age `86400`; allowed preflight `OPTIONS` returns `204`. Disallowed preflight `OPTIONS` returns `403 JSON { code: "ORIGIN_NOT_ALLOWED", message }` with no CORS headers; disallowed actual HTTP requests still proceed without CORS headers, while disallowed WebSocket upgrades are rejected with `403 ORIGIN_NOT_ALLOWED` before reaching the Durable Object. `ALLOWED_ORIGINS` is an optional comma-separated Worker env var (whitespace trimmed, empty/invalid entries ignored, trailing slashes normalized away, default unset = same-origin only).
- R2 key layout: `rooms/<sha256(roomId) hex>/files/<encodeURIComponent(fileId)>`. `fileId` is validated as 1–256 chars matching `[A-Za-z0-9._~-]+` (`.`/`..` rejected) → `400 INVALID_FILE_ID`.
- `PUT /api/rooms/:roomId/files/:fileId` (201 `{ fileRef }`): protected rooms require an editor Bearer (passphrase or edit-link token; 401/429), unprotected link-only rooms require any valid link credential (view link is an editor there; 401 `LINK_REQUIRED`/`INVALID_LINK`); `Content-Type` must be an allowed image MIME (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/svg+xml`, `image/bmp`, `image/x-icon`, `image/vnd.microsoft.icon`, `image/avif`, `image/jfif`) else `415 UNSUPPORTED_MEDIA_TYPE`; `Content-Length` must be a positive integer (`411 LENGTH_REQUIRED`) ≤ 10 MiB (`413 FILE_TOO_LARGE`); `X-File-Created` is required and optional `X-File-Version` must be finite non-negative numbers (`400 INVALID_FILE_METADATA`); per-IP+room upload limit 30/min (`429 RATE_LIMITED` + `Retry-After`); actual `request.arrayBuffer()` byte length must match `Content-Length`; room R2 quota 200 files / 100 MiB enforced via `ROOM_FILES.list({ prefix, limit: 1000 })` with same-key overwrite subtracting its existing size, else `413 ROOM_STORAGE_LIMIT`; stores bytes with `httpMetadata.contentType` + `customMetadata` (`roomHash`, `fileId`, `created`, `version?`, `mimeType`); returns `201 { fileRef: { id, mimeType, created, version?, size, storage: "r2" } }`. Upload alone does not mutate the scene — the client announces the returned ref via `elementChange.fileRefs`.
- `GET`/`HEAD /api/rooms/:roomId/files/:fileId`: open in public viewing mode; on link-only rooms requires `Authorization: Bearer <passphrase | edit-link | view-link>` (`401 LINK_REQUIRED` missing, `401 INVALID_LINK` wrong, `429 RATE_LIMITED` + `Retry-After` after throttling); `200` streams the R2 object with `Content-Type` from `httpMetadata`, `Content-Length`, `ETag` (when present), `Cache-Control: private, max-age=3600`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: attachment`; missing → `404 JSON { code: "FILE_NOT_FOUND" }`.
- `GET /api/health` (Worker) → `200 { status: "ok", fileStorage: boolean }` (`fileStorage` is true when the optional `ROOM_FILES` binding is configured).

### Rate limiting, connection caps, cleanup, logs

- **WS token buckets** (per socket, in attachment, checked before parsing/validation/mutation for every text/binary frame; insufficient budget drops the frame and sends sender-only `RATE_LIMITED` with `retryAfterMs`): message tokens capacity 300, refill 200/s, base cost 1, `elementChange` cost 5, `auth` cost 5; byte tokens capacity 4 MiB, refill 1 MiB/s, cost UTF-8 bytes (or binary byte length). Viewers' frames also consume tokens.
- **Connection cap**: max 50 sockets per room; accept past cap returns `503 JSON { code: "ROOM_FULL", message: "Room is full", retryAfterSeconds: 5 }` + `Retry-After: 5`.
- **Auth throttles**: per-socket 5 failures/60 s (kept in attachment; reset on successful WS auth); per-IP+room 10 failures/5 min in DO memory fixed-window map keyed by SHA-256 hash of `x-room-client-ip` (pruned/capped, no raw IP stored or logged); HTTP management/editor-action failures return `401 INVALID_TOKEN`, link-only access failures return `401 LINK_REQUIRED` (missing, not counted) / `401 INVALID_LINK` (wrong, counted), and both share the IP map, returning `429 RATE_LIMITED` + `Retry-After` once throttled. WS link-token failures return `INVALID_LINK` and share the same per-socket/per-IP throttles as passphrase failures. Upload rate limit is 30 uploads/min per IP+room; room metadata updates are limited to 30 updates/60 s per IP+room; snapshot create/rename/delete/restore operations are limited to 30/60 s per IP+room using a bounded fixed-window map keyed by the same IP hash (`429 RATE_LIMITED` + `Retry-After`).
- **Retention/cleanup**: WS close schedules the DO alarm at `Date.now() + 90 days` (or the earliest unauthorized-socket auth deadline); accepting a socket schedules the earliest 10s auth deadline for link-only unauthenticated sockets or clears stale alarms. A successful room meta/links PUT or snapshot HTTP mutation when no sockets are connected and no alarm is scheduled also sets the retention alarm at `Date.now() + 90 days`. `alarm()` closes expired unauthorized sockets with `4403`, reschedules the next auth deadline or retention alarm while any socket is still connected, otherwise pages through `ROOM_FILES.list({ prefix: "rooms/<roomHash>/files/", limit: ≤1000 })` deleting all keys in ≤1000-key batches, calls `storage.deleteAll()`, resets in-memory scene/auth/meta/links/snapshots and rate-limit maps, and logs `scene.too_large`, `room.cleanup`. Rooms are not deleted while anyone stays connected; they are removed only 90 days after the last disconnect. The integration suite does not wait 90 days; cleanup helpers are unit-tested.
- **Structured logs**: JSON lines via `console.log`/`console.error` with `{ event, ...fields }` using event names `ws.connect`, `ws.close`, `ws.room_full`, `ws.rate_limited`, `auth.failure`, `auth.change`, `room.links_change`, `room.access_change`, `file.upload`, `file.quota_exceeded`, `file.missing`, `room.meta_change`, `room.meta_rate_limited`, `snapshot.create`, `snapshot.restore`, `snapshot.delete`, `snapshot.prune`, `snapshot.rate_limited`, `room.cleanup`, `persistence.failed`, `invalid_message` (plus a few helper events). Fields include room hash/counts/roles/kind; tokens, token hashes, passphrases, raw IPs, room name text, snapshot names/display names, dataURLs, and file bytes are never logged.

Storage layout and migration (Durable Object storage)

- Canonical state is persisted under key `"scene"` as `{ version: 1, revision, elements, files, fileRefs }`. Older scene records without `fileRefs` load with `fileRefs: {}`. The serialized record is bounded by `MAX_SCENE_BYTES` (6 MiB UTF-8), leaving headroom under the SQLite Durable Object 8 MB key+value entry limit; the cap defaults to `MAX_SCENE_BYTES` and only the integration suite overrides it through a temporary `.dev.vars` `MAX_SCENE_BYTES` env binding (never set in wrangler configs).
- Auth is persisted under key `"auth"` as `{ protected, authVersion, token?: { algorithm: "PBKDF2-SHA256", iterations, salt, hash }, updatedAt }` (hash only; token omitted when unprotected). `"roomHash"` stores the SHA-256 room hash for alarm cleanup.
- Room metadata is persisted under key `"meta"` as `{ version: 1, name: string | null, updatedAt: number | null }`; `storage.deleteAll()` on cleanup removes it.
- Room links/access are persisted under key `"links"` as `{ version: 1, viewAccess, view: { hash, createdAt, version } | null, edit: { hash, createdAt, version } | null, counters: { view, edit } }` (SHA-256 hex hashes only, Zod-sanitized on load); `storage.deleteAll()` on cleanup removes it and resets in-memory links state.
- Snapshot history is persisted under key `"snapshots"` (array of `SnapshotSummary` records, Zod-sanitized on load, newest first) and one persisted scene per snapshot under `"snapshot:<id>"` (`PersistedScene` with tombstones stripped and only live-referenced files/fileRefs); snapshot scene keys are deleted when pruned or deleted, and `storage.deleteAll()` on cleanup removes them and resets the in-memory index.
- Legacy rooms stored only the elements array under key `"elements"`. When `"scene"` is absent, the DO loads `"elements"` into memory without deleting or rewriting the legacy key, so existing drawings (for example `/excalidraw/1`) keep loading. The next accepted change persists the new `"scene"` record.
- `ROOM_FILES` is an optional R2 bucket named `excalidraw-room-files` (only bound with `ENABLE_R2=1`); local dev/tests use Miniflare's local R2 so no real bucket is required to run tests.

Buffering, reconnect, and presence

- The client buffers outgoing events for ~10ms; pointer events are keyed per user and merged, scene events merge per element id.
- The socket effect is keyed only on the room id, reconnects with bounded exponential backoff + jitter, sends `"setup"` on every open, and clears sent tracking/re-sends unsynced local edits after reconnect. Parsing of incoming messages is guarded with `try/catch`.
- Per-tab identity is stored in `sessionStorage`/lazily initialized (never null in pointer events). Remote cursors show a deterministic `Guest XXXX` label and deterministic color derived from the remote user id, and expire after a 15s TTL. Collaborator updates use `CaptureUpdateAction.NEVER`.
- A passive `role="status"` connection badge (`pointer-events: none`) reflects `connecting` / `connected` / `reconnecting`; it moves into the top strip on narrow viewports so it never covers the Excalidraw toolbar.
- Non-blocking toasts report oversized images (over the 380 KiB dataURL limit, kept local only) with dismiss + ~8s auto-dismiss, transient `PERSISTENCE_FAILED` retries, a persistent `SCENE_TOO_LARGE` room-full warning (no auto-dismiss, no retry loop), and rejected server changes (dismiss + ~10s auto-dismiss); server notices clear on the next snapshot or reconnect.

## Getting started

Prerequisites

- Bun 1.4+ installed (CI pins Bun 1.4.0)
- Node.js 20+ (used by the integration test to serialize the legacy storage fixture; CI pins Node 22)
- A Cloudflare account for deployment

Install

```bash
bun install
```

Run locally

```bash
bun run dev
```

Then open: http://localhost:5173/excalidraw/my-room-id

Open the same URL in a second tab or device to see realtime collaboration.

Build & preview (production bundle)

```bash
bun run build
bun run preview
```

Quality checks and tests

```bash
bun run lint             # eslint
bun run test             # unit tests (bun test)
bun run test:integration # starts dev server on a free port, raw WebSocket scenario suite
bun run build            # typecheck + production bundle
bun run check            # typecheck + build + wrangler deploy dry-run
```

The integration test uses persisted DO + local R2 state under `.wrangler/` (removed afterwards if it did not exist before the run) and a temporary `.dev.vars` cap override for the scene-size test (restored/removed afterwards), and exercises concurrent edits, conflicts, tombstones, malformed/binary/oversized frames, pointer relay, no-op updates, legacy `"elements"` migration, restart persistence, API/SPA routing, room id validation, encoded special-character room ids, health and CORS origin enforcement (no-Origin, same-origin, disallowed preflight, disallowed WebSocket upgrade), R2 upload/download/HEAD/validation/upload-rate-limit, fileRef announce/validate/merge/invalid-ref rejection, auth set/change/remove + WS roles + `READ_ONLY`, auth throttles (socket/IP/HTTP), room metadata GET/PUT + WS `meta` broadcasts + validation + auth + method handling + update rate limit, share link create/rotate/revoke + access switching + management auth + validation/method handling, editor-role management auth for auth/link/access endpoints (unprotected link-only rejects anonymous PUT /auth and allows view-token management, protected link-only rejects view-token management, fully open rooms keep anonymous access), edit-link WS editing and HTTP meta/file unlock, link-only WS/HTTP enforcement (no snapshot/broadcasts, LINK_REQUIRED/INVALID_LINK, 4403 close on access switch and link revocation), view-token read-only on protected rooms, unprotected link-only view-token editor rule, link/access persistence across restart, 401/429 throttling for wrong management/link credentials on HTTP and WS, snapshot create/list/get/rename/delete + validation + 400/404/405 paths, auto snapshot after first edit and last-disconnect capture, restore pre-restore capture/convergence/stale-version rejection/deleted-element resurrection, 50-manual limit 409 + auto pin conversion 409 + per-IP rate limit 429, restore scene-cap 413, snapshot view/edit auth in protected and link-only rooms including unauthorized-socket broadcast exclusion, snapshot persistence across restart, WS burst rate limiting, the scene size cap (`SCENE_TOO_LARGE` rejection without broadcast + accepted shrink), the 50-connection cap, and auth/meta/links/fileRef/file/snapshot persistence across restart.

CI runs the same checks in `.github/workflows/ci.yml` on pull requests to `main` and pushes to `main`: `bun install --frozen-lockfile`, then `bun run lint`, `bun run test`, `bun run test:integration`, and `bun run check` (typecheck + production build + `wrangler deploy --dry-run`). No secrets or deploy steps are involved.

## Deploy to Cloudflare

R2 large-image storage is **optional**. The default deploy needs only Workers + Durable Objects (no R2, no payment method):

```bash
bun run deploy           # builds with wrangler.json (no R2) and deploys
```

Without R2, images up to 380 KiB still sync inline. Larger images stay local to the device that added them: `PUT /api/rooms/:roomId/files/:fileId` returns `501 FILE_STORAGE_UNAVAILABLE`, the client shows a "Large images aren't supported on this server" notice once and stops trying to upload them, and `GET /api/health` reports `fileStorage: false`.

To turn on large-image storage, enable R2 in the Cloudflare dashboard, create the bucket, and deploy with the R2 config:

```bash
bunx wrangler r2 bucket create excalidraw-room-files
bun run deploy:r2        # ENABLE_R2=1: builds with wrangler.r2.json (adds the ROOM_FILES binding)
```

`ENABLE_R2=1` also switches `bun run dev` to the R2 config, using Miniflare's local R2. The integration suite runs with local R2 for the main tests and then once more without R2. Neither needs a real bucket or account. `wrangler.r2.json` must stay identical to `wrangler.json` apart from `r2_buckets`, and `tests/unit/wrangler-config.test.ts` enforces that.

### Cross-origin API (optional)

By default the Worker allows only same-origin API and WebSocket requests, which is all the default same-origin deploy needs. No `vars` entry is required in `wrangler.json` / `wrangler.r2.json`.

If the client is served from another origin (for example via `VITE_API`), allow it explicitly with the optional Worker env var `ALLOWED_ORIGINS`: a comma-separated list of exact origins (`scheme://host[:port]`, no path) or `*` to allow any origin (restores permissive reflection, including `Origin: null`). Whitespace is trimmed, empty/invalid entries are ignored, trailing slashes are stripped, and matching is exact on scheme + host + non-default port (host case-insensitive). Same-origin is always allowed; unset means same-origin only.

```bash
# Recommended for deployment-specific values (stored as a Worker secret):
bunx wrangler secret put ALLOWED_ORIGINS
# then enter e.g. https://app.example.com,https://staging.example.com

# Or add a plain, non-secret var to wrangler.json (and wrangler.r2.json to keep parity):
# "vars": { "ALLOWED_ORIGINS": "https://app.example.com" }
```

When using `VITE_API` to point the client at a different API host, set `VITE_API` for the client build (see `.env.example`) and set `ALLOWED_ORIGINS` on the Worker to include the page origin serving the client; otherwise cross-origin HTTP requests get no CORS headers and cross-origin WebSocket upgrades are rejected with `403 ORIGIN_NOT_ALLOWED`. For local cross-origin development, put `ALLOWED_ORIGINS=...` in a gitignored `.dev.vars` file (the Cloudflare Vite plugin does not forward arbitrary process environment variables to the dev Worker); never commit `.dev.vars`.

Notes

- The Durable Object is bound as `DURABLE_OBJECT` and class `ExcalidrawWebSocketServer`.
- With `ENABLE_R2=1`, the R2 bucket is bound as `ROOM_FILES` to bucket `excalidraw-room-files`; keys are `rooms/<sha256(roomId)>/files/<encodeURIComponent(fileId)>`.
- The current migration in `wrangler.json` uses tag `v2` with `new_sqlite_classes` for the Durable Object class (do not change the existing migration tag; it is already applied on deployments).
- Static assets are served from `./dist/client` with SPA fallback. `"run_worker_first": ["/api/*"]` ensures `/api/*` (including WebSocket upgrades, auth/file endpoints, and health) always reaches the Worker instead of returning the SPA `index.html`.
- No `.env` is needed for local dev or production: the client derives its WebSocket URL from the current origin. Set `VITE_API` only when the API lives on another host; copy `.env.example` to `.env.local` and use a bare host, protocol-relative, or full http/https/ws/wss URL (only the host is used; the path is always `/api/ws/:drawingId`). Invalid values fall back to same-origin. When `VITE_API` is cross-origin, also set `ALLOWED_ORIGINS` on the Worker to the client page origin (or `*`) or HTTP CORS and WebSocket upgrades from the page are blocked. `.env*` files are ignored except `.env.example`.

Key `wrangler.json` entries

```jsonc
{
  "main": "./src/worker/index.ts",
  "durable_objects": {
    "bindings": [
      { "class_name": "ExcalidrawWebSocketServer", "name": "DURABLE_OBJECT" },
    ],
  },
  "migrations": [{ "tag": "v2", "new_sqlite_classes": ["ExcalidrawWebSocketServer"] }],
  // wrangler.r2.json only: "r2_buckets": [{ "binding": "ROOM_FILES", "bucket_name": "excalidraw-room-files" }],
  "assets": {
    "directory": "./dist/client",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*"],
  },
}
```

## Limitations and next steps

- Auth is a single room edit passphrase plus two room-wide share link tokens, not user accounts: anyone with the passphrase or an edit link can edit/change credentials (no recovery), view/downloads are open with the room URL only while `viewAccess` is `"public"`, and link-only rooms require a valid credential. Share link tokens are room-wide and revocable/rotatable rather than per-user; PBKDF2-SHA256 at 100,000 iterations adds CPU cost per auth attempt and auth/upload/link throttles bound abuse.
- On an unprotected room the view-link token resolves to `editor` (matching today's open-room editing) and therefore shares link/access management and passphrase-setting rights with edit-link tokens; in a protected room only the passphrase or edit-link token can manage, and a view-link token is read-only.
- Client passphrase access is per-tab (`sessionStorage`), so a reload in the same tab keeps editing unlocked in a protected room while a new tab/device needs the passphrase entered again; there is no owner account or passphrase recovery.
- The personal shape library lives only in this browser's `localStorage` (`excalidraw-library`); it is not synced to rooms or across devices, and clearing site data removes it.
- Uploads that finished writing to R2 but were never announced in an `elementChange` (for example the tab closed mid-flow) may remain orphaned in R2 until the room's 90-day cleanup; the server has no per-file delete endpoint yet.
- Upload retries are bounded per file; network-caused failures are requeued when the browser comes online or the socket reconnects, while server/HTTP terminal failures (for example 401/413/quota) leave the image local-only until the file changes or the room reloads. Download retries use the next canonical snapshot/reconnect to start a fresh attempt after a terminal failure.
- Per-element merge uses Excalidraw `version`/`versionNonce` rather than a server-side operation log/CRDT; tombstones are retained forever and the canonical payload is bounded by the 6 MiB persisted scene cap (`MAX_SCENE_BYTES`)
- Practical bounds: 512 KiB max WebSocket message, 380 KiB max inline dataURL chars per image, 10 MiB max R2 uploaded file, 6 MiB max persisted scene JSON, 200 files / 100 MiB per room; oversized inline images stay local to the importing client and are not synced, and rooms that reach the scene cap reject further growth with `SCENE_TOO_LARGE` until content is removed (deletes/shrinks stay accepted)
- Room metadata (editable room name) is stored server-side and fetched via `GET /api/rooms/:roomId/meta`; updates do not appear in the WebSocket `setup` snapshot, so clients fetch it over HTTP and listen for `{ type: "meta" }` broadcasts.
- Version history stores whole-scene snapshots (no per-element operation log/diff), capped at 50 manual + 50 auto/pre-restore snapshots per room; auto captures are silent (fetch the list/detail or react to restore/HTTP broadcast messages), restored scenes must respect the 6 MiB persisted scene cap (`413 SCENE_TOO_LARGE`), and snapshot storage counts toward the room's Durable Object storage until pruned/deleted or room cleanup.
- Room cleanup runs via DO alarm 90 days after the last WebSocket disconnect; it is not exercised by waiting in integration tests (paging helpers are unit-tested). A room with someone continuously connected is never auto-deleted.
- Structured JSON logs are emitted with `console` (`ws.connect`, `ws.close`, `ws.room_full`, `ws.rate_limited`, `auth.failure`, `auth.change`, `file.upload`, `file.quota_exceeded`, `file.missing`, `scene.too_large`, `room.cleanup`, `persistence.failed`, `invalid_message`, etc.); Cloudflare observability is enabled in `wrangler.json`.
- In dev, `vite.config.ts` sets `server.cors: false` so Vite does not intercept `/api/*` OPTIONS preflights before the Worker; both dev and production CORS (including WebSocket Origin checks) are handled by the Worker's same-origin + `ALLOWED_ORIGINS` allow-list.

Potential enhancements

- Presence roster with custom avatars
- Element‑level deltas/journal, undo/redo across clients
- Per-user permissions beyond room-wide edit/view link tokens
- Passphrase recovery/ownership or per-user roles

## Acknowledgements

- Built with [Excalidraw](https://github.com/excalidraw/excalidraw), [Hono](https://hono.dev/), and [Cloudflare Workers](https://developers.cloudflare.com/workers/).

## License

This repository does not currently include a license. Consider adding one (e.g., MIT) if you intend others to use or modify this code.
