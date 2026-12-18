# Excalidraw Realtime Clone (React + Hono + Cloudflare Workers)

![App screenshot](./screen-shot.png)

## Overview

This project is a lightweight, production‑grade example of a collaborative whiteboard built on top of Excalidraw with true realtime sync. It uses Cloudflare Workers and Durable Objects to host a stateful WebSocket server per “room,” and a React SPA for the client UI. Each drawing room is identified by `:drawId` and maps to a single Durable Object instance that maintains the canonical scene and broadcasts live updates to connected clients.

Use this as a reference for building low‑latency, globally available realtime apps (whiteboards, multiplayer canvases, cursors, and shared documents) without running your own servers.

## Key features

- Realtime collaboration over WebSockets (live cursors, scene elements, embedded image files)
- Room-per-drawing via Durable Objects (`idFromName(drawId)`) for isolated state
- Authoritative, per-element server merge using Excalidraw's conflict rule (converges concurrent edits, deletes/tombstones, undo/redo, and text/style changes)
- Initial state sync on connect from DO storage ("cold start" resume) with legacy `"elements"` storage migration
- Client‑side scene diffing + throttling, event buffering, and reconnect with bounded exponential backoff
- Connection status badge (Connecting / Connected / Reconnecting) and non-blocking notices for oversized images (kept local) and sync errors (auto-retry/clear on recovery)
- Friendly remote cursors: deterministic `Guest XXXX` display names derived from the per-tab user id, deterministic colors, and 15s cursor expiry
- SPA routing with URL rooms: `/excalidraw/:drawId`
- Type‑safe message contracts with Zod and strict payload validation/limits

## Architecture

- Client: React app (Vite + TanStack Router) renders Excalidraw and opens a WebSocket to `/api/ws/:drawingId` (same-origin `ws:`/`wss:` by default; optional `VITE_API` override).
- Edge runtime: Cloudflare Worker (Hono) serves `/api/ws/:drawingId`. `assets.run_worker_first` routes `/api/*` to the Worker before static assets, so API requests never fall through to the SPA fallback; non-upgrade requests get `400` text (`Expected Upgrade: websocket`) instead of `index.html`.
- Room id validation: the decoded `:drawingId` must be 1–256 characters (same limit as protocol ids) and may contain URL-encoded special characters; invalid ids get `400` text. The Worker requires a case-insensitive `Upgrade: websocket` header and forwards the upgrade to the Durable Object identified by `idFromName(drawingId)`.
- Durable Object: Holds the authoritative scene (elements including tombstones + image files), validates and merges incoming changes per element id, persists before broadcasting the canonical snapshot to every socket (including the sender).

Request/flow

1. Client connects → sends a raw `"setup"` message (re-sent on every reconnect).
2. Durable Object replies to the requester with the canonical snapshot `{ type: "elementChange", data: [...], files: {...}, revision }`.
3. Clients send two kinds of events:
   - `pointer` (live cursor), not persisted and not validated into room state; relayed to peers except the sender.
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
- `src/react-app/hooks/socket.tsx` – Reconnecting WebSocket client, URL resolution, buffered sends (`ws://localhost:5173/api/ws/:id` in dev)
- `src/react-app/routes/excalidraw/$drawId.tsx` – Route that mounts a fresh component (keyed by `drawId`) per room
- `src/types/event.schema.ts` – Zod schemas, protocol limits, and `parseClientMessage` validation
- `src/types/scene.ts` – Per-element/file merge rules, storage load/migration, client diff helpers
- `src/worker/index.ts` – Hono app and `/api/ws/:drawingId` upgrade endpoint (case-insensitive `Upgrade` check)
- `src/worker/room-id.ts` – Room id validation helper (1–256 decoded characters)
- `src/worker/durable-object.ts` – `ExcalidrawWebSocketServer` DO: validate → merge → persist → broadcast
- `tests/unit/` – `bun test` unit tests; `scripts/integration-test.ts` – end-to-end WebSocket, API routing, and persistence suite against the dev server
- `wrangler.json` – Worker, Durable Object binding, and assets config (`run_worker_first` for `/api/*`)
- `vite.config.ts` – Vite + Cloudflare + TanStack Router plugins
- `.env.example` – Documents the optional `VITE_API` override (no `.env` required)
- `.github/workflows/ci.yml` – CI: lint, unit tests, integration tests, and `bun run check`

## How it works (contract)

Wire messages (room WebSocket `/api/ws/:drawingId`). All client frames are validated before any state mutation or broadcast; invalid frames get an error to the sender only and the socket stays connected.

Client → server

- `"setup"` (raw string) or `{ "type": "setup" }` – request the canonical snapshot for this socket only.
- Pointer:
  - Shape: `{ "type": "pointer", "data": { "userId": string, "x": number, "y": number } }`
  - Behavior: ephemeral cursor relay; broadcast to every other socket in the room (never echoed to the sender) and never persisted or merged into room state.
- Element change:
  - Shape: `{ "type": "elementChange", "data": Element[], "files"?: Record<string, BinaryFileData> }`
  - Legacy shape `{ "type": "elementChange", "data": Element[] }` (no `files`) is still accepted.
  - `Element` requires `id`, `type`, `version`, `versionNonce`, `isDeleted` (extra Excalidraw fields are preserved). Deleted elements are tombstones and are sent/persisted like any other element.
  - Behavior: merged into canonical room state per element `id`; files merged by file `id`; persisted with `await storage.put`; then broadcast as the canonical snapshot to ALL sockets including the sender.
- Practical limits: 512 KiB max UTF-8 message (oversized frames are rejected with `MESSAGE_TOO_LARGE`), 5000 elements per message, 100 files per message, 380 KiB max dataURL chars per file. The client skips image files over the dataURL limit locally (and omits elements referencing them from sync), so oversized images stay local and are never sent.

Server → client

- Setup reply (requester only): `{ "type": "elementChange", "data": canonicalElements, "files": filesMap, "revision": number }`
- Accepted scene change (all sockets): same shape as setup reply; `data` is the full canonical array (including tombstones), `files` is the full files map, and `revision` increments monotonically only when canonical state actually changed. No-op updates produce no write and no broadcast. This shape remains readable by older clients that only parse `{ type: "elementChange", data: [...] }`.
- Pointer relay (other sockets): `{ "type": "pointer", "data": { "userId", "x", "y" } }`
- Error (sender only): `{ "type": "error", "code": string, "message": string }` with codes such as `INVALID_JSON`, `INVALID_MESSAGE`, `UNKNOWN_MESSAGE_TYPE`, `INVALID_PAYLOAD`, `MESSAGE_TOO_LARGE`, `BINARY_NOT_SUPPORTED`, `PERSISTENCE_FAILED`.

Merge rule

- Server is authoritative and convergent. For the same element `id`, the incoming element wins when its `version` is higher; if versions are equal, the one with the lowest `versionNonce` wins (matching `@excalidraw/excalidraw`'s `reconcileElements`). Equal version + nonce is a no-op (idempotent).
- Existing elements absent from an incoming (partial/stale) payload are kept. Tombstones are never dropped, so stale non-deleted sends cannot resurrect deleted elements.
- Files are keyed by `id`: missing files are added, existing files are only replaced by a strictly higher `version`.
- If persistence fails, the in-memory canonical state is not advanced and the sender receives a `PERSISTENCE_FAILED` error; no uncommitted state is broadcast.

Storage layout and migration (Durable Object storage)

- Canonical state is persisted under key `"scene"` as `{ version: 1, revision, elements, files }`.
- Legacy rooms stored only the elements array under key `"elements"`. When `"scene"` is absent, the DO loads `"elements"` into memory without deleting or rewriting the legacy key, so existing drawings (for example `/excalidraw/1`) keep loading. The next accepted change persists the new `"scene"` record.

Buffering, reconnect, and presence

- The client buffers outgoing events for ~10ms; pointer events are keyed per user and merged, scene events merge per element id.
- The socket effect is keyed only on the room id, reconnects with bounded exponential backoff + jitter, sends `"setup"` on every open, and clears sent tracking/re-sends unsynced local edits after reconnect. Parsing of incoming messages is guarded with `try/catch`.
- Per-tab identity is stored in `sessionStorage`/lazily initialized (never null in pointer events). Remote cursors show a deterministic `Guest XXXX` label and deterministic color derived from the remote user id, and expire after a 15s TTL. Collaborator updates use `CaptureUpdateAction.NEVER`.
- A passive `role="status"` connection badge (`pointer-events: none`) reflects `connecting` / `connected` / `reconnecting`; it moves into the top strip on narrow viewports so it never covers the Excalidraw toolbar.
- Non-blocking toasts report oversized images (over the 380 KiB dataURL limit, kept local only) with dismiss + ~8s auto-dismiss, transient `PERSISTENCE_FAILED` retries, and rejected server changes (dismiss + ~10s auto-dismiss); server notices clear on the next snapshot or reconnect.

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

The integration test uses persisted DO state under `.wrangler/` (removed afterwards if it did not exist before the run) and exercises concurrent edits, conflicts, tombstones, malformed/binary/oversized frames, pointer relay, no-op updates, legacy `"elements"` migration, restart persistence, API/SPA routing, room id validation, and encoded special-character room ids.

CI runs the same checks in `.github/workflows/ci.yml` on pull requests to `main` and pushes to `main`: `bun install --frozen-lockfile`, then `bun run lint`, `bun run test`, `bun run test:integration`, and `bun run check` (typecheck + production build + `wrangler deploy --dry-run`). No secrets or deploy steps are involved.

## Deploy to Cloudflare

This project ships with `wrangler` configured locally.

```bash
bun run deploy
```

Notes

- The Durable Object is bound as `DURABLE_OBJECT` and class `ExcalidrawWebSocketServer`.
- The current migration in `wrangler.json` uses tag `v2` with `new_sqlite_classes` for the Durable Object class (do not change the existing migration tag; it is already applied on deployments).
- Static assets are served from `./dist/client` with SPA fallback. `"run_worker_first": ["/api/*"]` ensures `/api/*` (including WebSocket upgrades and non-upgrade API requests) always reaches the Worker instead of returning the SPA `index.html`.
- No `.env` is needed for local dev or production: the client derives its WebSocket URL from the current origin. Set `VITE_API` only when the API lives on another host; copy `.env.example` to `.env.local` and use a bare host, protocol-relative, or full http/https/ws/wss URL (only the host is used; the path is always `/api/ws/:drawingId`). Invalid values fall back to same-origin. `.env*` files are ignored except `.env.example`.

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
  "assets": {
    "directory": "./dist/client",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*"],
  },
}
```

## Limitations and next steps

- No authentication or access control (all users can join with a URL)
- Per-element merge uses Excalidraw `version`/`versionNonce` rather than a server-side operation log/CRDT; tombstones are retained forever and the canonical payload is bounded by the message size limits
- Practical bounds: 512 KiB max WebSocket message, 380 KiB max dataURL chars per image; oversized images stay local to the importing client and are not synced
- No persistence history or snapshots beyond the latest canonical room state
- Cloudflare observability is enabled in `wrangler.json`, but there is no app-level analytics or structured error reporting; socket and storage errors are logged with `console` only
- Production hardening: rate limiting, room limits, and per-user quotas

Potential enhancements

- Presence roster with custom avatars and editable display names
- Element‑level deltas/journal, undo/redo across clients
- Persist large assets to R2 instead of inline dataURLs
- Share links with tokens and permissions

## Acknowledgements

- Built with [Excalidraw](https://github.com/excalidraw/excalidraw), [Hono](https://hono.dev/), and [Cloudflare Workers](https://developers.cloudflare.com/workers/).

## License

This repository does not currently include a license. Consider adding one (e.g., MIT) if you intend others to use or modify this code.
