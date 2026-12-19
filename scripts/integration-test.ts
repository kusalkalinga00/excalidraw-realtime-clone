import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type {
  AccountUser,
  DashboardRoom,
} from "../src/types/account.schema";
import {
  computePkceChallenge,
  verifyOAuthState,
} from "../src/worker/accounts/google";
import {
  MAX_COMMENTS_PER_THREAD,
  MAX_COMMENT_THREADS,
  type CommentThread,
  type CommentsMessage,
} from "../src/types/comment.schema";
import {
  AUTO_SNAPSHOT_QUIET_MS,
  MAX_CONNECTIONS_PER_ROOM,
  MAX_ROOM_NAME_LENGTH,
  MAX_UPLOAD_FILE_BYTES,
  PASSPHRASE_MAX_LENGTH,
  PROTOCOL_LIMITS,
  type AuthStateMessage,
  type ServerMessage,
  type SnapshotSummary,
  type SnapshotsMessage,
  type StoredFileRef,
  type SyncElement,
} from "../src/types/event.schema";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerDir = resolve(repoRoot, ".wrangler");
const doStateDir = resolve(
  wranglerDir,
  "state/v3/do/excalidraw-demo-ExcalidrawWebSocketServer"
);
const wranglerExistedBefore = existsSync(wranglerDir);

// The local Miniflare/workerd SQLite backend rejects persisted values well
// below 6 MiB, so the integration suite injects a smaller scene cap through
// the test-only MAX_SCENE_BYTES env binding (via a temporary .dev.vars; not
// configured in wrangler.json). The default stays MAX_SCENE_BYTES.
const TEST_SCENE_CAP_BYTES = 512 * 1024;
const TEST_GOOGLE_CLIENT_ID =
  "test-google-client-id.apps.googleusercontent.com";
const TEST_GOOGLE_CLIENT_SECRET = "test-google-client-secret";
const devVarsPath = resolve(repoRoot, ".dev.vars");
const originalDevVars = existsSync(devVarsPath)
  ? readFileSync(devVarsPath, "utf8")
  : null;
// Local Google OAuth stub origin for the accounts scenario. When set, the
// temporary .dev.vars enables Google sign-in against that stub.
let googleOAuthTestBaseUrl: string | null = null;
const installTestSceneCapEnv = (): void => {
  const lines = (originalDevVars ?? "")
    .split(/\r?\n/)
    .filter(
      (line) =>
        !/^\s*MAX_SCENE_BYTES\s*=/.test(line) &&
        !/^\s*AUTH_DEV_LINKS\s*=/.test(line) &&
        !/^\s*GOOGLE_CLIENT_ID\s*=/.test(line) &&
        !/^\s*GOOGLE_CLIENT_SECRET\s*=/.test(line) &&
        !/^\s*GOOGLE_OAUTH_TEST_BASE_URL\s*=/.test(line)
    );
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  lines.push(`MAX_SCENE_BYTES=${TEST_SCENE_CAP_BYTES}`);
  lines.push("AUTH_DEV_LINKS=1");
  if (googleOAuthTestBaseUrl !== null) {
    lines.push(`GOOGLE_CLIENT_ID=${TEST_GOOGLE_CLIENT_ID}`);
    lines.push(`GOOGLE_CLIENT_SECRET=${TEST_GOOGLE_CLIENT_SECRET}`);
    lines.push(`GOOGLE_OAUTH_TEST_BASE_URL=${googleOAuthTestBaseUrl}`);
  }
  writeFileSync(devVarsPath, `${lines.join("\n")}\n`);
};
const restoreDevVars = (): void => {
  if (originalDevVars === null) {
    rmSync(devVarsPath, { force: true });
  } else {
    writeFileSync(devVarsPath, originalDevVars);
  }
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

// Wait a little past the settled auto-snapshot quiet window for tests that
// open History (GET /snapshots) after editing.
const AUTO_SNAPSHOT_SETTLE_WAIT_MS = AUTO_SNAPSHOT_QUIET_MS + 150;

const getFreePort = (): Promise<number> =>
  new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.on("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "object" && address !== null) {
        const { port } = address;
        server.close(() => resolvePort(port));
      } else {
        server.close(() => rejectPort(new Error("Unable to allocate a port")));
      }
    });
  });

interface DevServer {
  port: number;
  stop: () => Promise<void>;
  output: () => string;
}

const waitForExit = (child: ChildProcess, timeoutMs: number): Promise<void> =>
  new Promise((resolveExit) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolveExit();
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolveExit();
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolveExit();
    });
  });

const startDevServer = async (
  port: number,
  options: { r2?: boolean; accounts?: boolean } = {}
): Promise<DevServer> => {
  const r2 = options.r2 ?? true;
  const accounts = options.accounts ?? false;
  const child = spawn(
    "bun",
    [
      "run",
      "dev",
      "--",
      "--port",
      String(port),
      "--strictPort",
      "--host",
      "127.0.0.1",
    ],
    {
      cwd: repoRoot,
      detached: true,
      env: {
        ...process.env,
        BROWSER: "none",
        CI: "1",
        ENABLE_R2: r2 ? "1" : "",
        ENABLE_ACCOUNTS: accounts ? "1" : "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });

  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  const stop = async () => {
    if (exited) {
      return;
    }
    const pid = child.pid;
    if (pid === undefined) {
      return;
    }
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        // already stopped
      }
    }
    await waitForExit(child, 5000);
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // already stopped
      }
    }
  };

  const deadline = Date.now() + 45000;
  let ready = false;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`Dev server exited early:\n${output}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (response.status < 500) {
        ready = true;
        break;
      }
    } catch {
      // not listening yet
    }
    await sleep(200);
  }

  if (!ready) {
    await stop();
    throw new Error(`Dev server did not become ready:\n${output}`);
  }

  return { port, stop, output: () => output };
};

const wranglerBin = resolve(repoRoot, "node_modules/.bin/wrangler");

const runWranglerD1 = (args: string[], label: string): void => {
  const result = spawnSync(wranglerBin, args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, CI: "1" },
  });
  if (result.status !== 0) {
    throw new Error(
      `${label} failed (${result.status}):\n${result.stdout}\n${result.stderr}`
    );
  }
};

const queryLocalD1 = (
  sql: string,
  label: string
): Array<Record<string, unknown>> => {
  const result = spawnSync(
    wranglerBin,
    [
      "d1",
      "execute",
      "DB",
      "--local",
      "--config",
      "wrangler.accounts.json",
      "--command",
      sql,
      "--json",
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, CI: "1" },
    }
  );
  if (result.status !== 0) {
    throw new Error(
      `${label} failed (${result.status}):\n${result.stdout}\n${result.stderr}`
    );
  }
  const parsed = JSON.parse(result.stdout) as Array<{
    results?: Array<Record<string, unknown>>;
  }>;
  return parsed.flatMap((entry) => entry.results ?? []);
};

const startWranglerAccountsServer = async (
  port: number
): Promise<DevServer> => {
  const child = spawn(
    wranglerBin,
    [
      "dev",
      "--config",
      "wrangler.accounts.json",
      // The default config points at ./dist/client, which is not built before
      // the integration suite in CI; any existing assets dir is sufficient to
      // serve the scheduled test endpoint.
      "--assets",
      "public",
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--test-scheduled",
      "--show-interactive-dev-session=false",
      "--log-level",
      "error",
    ],
    {
      cwd: repoRoot,
      detached: true,
      env: { ...process.env, BROWSER: "none", CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });

  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  const stop = async () => {
    if (exited) {
      return;
    }
    const pid = child.pid;
    if (pid === undefined) {
      return;
    }
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        // already stopped
      }
    }
    await waitForExit(child, 5000);
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // already stopped
      }
    }
  };

  const deadline = Date.now() + 45000;
  let ready = false;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`Wrangler dev server exited early:\n${output}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.status < 500) {
        ready = true;
        break;
      }
    } catch {
      // not listening yet
    }
    await sleep(200);
  }

  if (!ready) {
    await stop();
    throw new Error(`Wrangler dev server did not become ready:\n${output}`);
  }

  return { port, stop, output: () => output };
};

const applyAccountsMigrations = (): void =>
  runWranglerD1(
    [
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--config",
      "wrangler.accounts.json",
    ],
    "D1 local migrations"
  );

const sha256Hex = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const expireLoginToken = (token: string): void =>
  runWranglerD1(
    [
      "d1",
      "execute",
      "DB",
      "--local",
      "--config",
      "wrangler.accounts.json",
      "--command",
      `UPDATE login_tokens SET expires_at = 0 WHERE token_hash = '${sha256Hex(token)}'`,
    ],
    "D1 expire login token"
  );

type WireServerMessage = ServerMessage | AuthStateMessage;

interface Waiter {
  predicate: (message: WireServerMessage) => boolean;
  deliver: (message: WireServerMessage) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

interface SocketCloseInfo {
  code: number;
  reason: string;
}

class TestSocket {
  private readonly messages: WireServerMessage[] = [];
  private readonly waiters: Waiter[] = [];
  private readonly ws: WebSocket;
  private closeInfo: SocketCloseInfo | null = null;
  private readonly closeWaiters: Array<{
    resolve: (info: SocketCloseInfo) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        return;
      }
      try {
        const parsed = JSON.parse(event.data) as WireServerMessage;
        this.onMessage(parsed);
      } catch {
        // ignore unparseable frames
      }
    });
    ws.addEventListener("close", (event) => {
      const info: SocketCloseInfo = { code: event.code, reason: event.reason };
      this.closeInfo = info;
      for (const waiter of this.closeWaiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.resolve(info);
      }
    });
  }

  waitForClose(timeoutMs = 3000): Promise<SocketCloseInfo> {
    if (this.closeInfo) {
      return Promise.resolve(this.closeInfo);
    }
    return new Promise<SocketCloseInfo>((resolveClose, rejectClose) => {
      const waiter = {
        resolve: resolveClose,
        timer: setTimeout(() => {
          const index = this.closeWaiters.indexOf(waiter);
          if (index >= 0) {
            this.closeWaiters.splice(index, 1);
          }
          rejectClose(new Error("Timed out waiting for WebSocket close"));
        }, timeoutMs),
      };
      this.closeWaiters.push(waiter);
    });
  }

  private onMessage(message: WireServerMessage): void {
    const waiterIndex = this.waiters.findIndex((waiter) =>
      waiter.predicate(message)
    );
    if (waiterIndex >= 0) {
      const [waiter] = this.waiters.splice(waiterIndex, 1);
      if (waiter.timer !== null) {
        clearTimeout(waiter.timer);
      }
      waiter.deliver(message);
      return;
    }
    this.messages.push(message);
  }

  sendRaw(data: string | ArrayBuffer | Uint8Array): void {
    this.ws.send(data);
  }

  sendJson(value: unknown): void {
    this.ws.send(JSON.stringify(value));
  }

  nextMessage(
    predicate: (message: WireServerMessage) => boolean = () => true,
    timeoutMs = 3000
  ): Promise<WireServerMessage> {
    const existingIndex = this.messages.findIndex(predicate);
    if (existingIndex >= 0) {
      const [message] = this.messages.splice(existingIndex, 1);
      return Promise.resolve(message);
    }
    return new Promise((resolveMessage, rejectMessage) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const waiter: Waiter = {
        predicate,
        deliver: (message) => resolveMessage(message),
        timer: null,
      };
      timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) {
          this.waiters.splice(index, 1);
        }
        rejectMessage(new Error("Timed out waiting for WebSocket message"));
      }, timeoutMs);
      waiter.timer = timer;
      this.waiters.push(waiter);
    });
  }

  async expectNoMessage(
    predicate: (message: WireServerMessage) => boolean = () => true,
    timeoutMs = 300
  ): Promise<void> {
    const queued = this.messages.find(predicate);
    if (queued) {
      throw new Error(
        `Unexpected WebSocket message: ${JSON.stringify(queued)}`
      );
    }
    await new Promise<void>((resolveWait, rejectWait) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const waiter: Waiter = {
        predicate,
        deliver: (message) => {
          rejectWait(
            new Error(
              `Unexpected WebSocket message: ${JSON.stringify(message)}`
            )
          );
        },
        timer: null,
      };
      timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) {
          this.waiters.splice(index, 1);
        }
        resolveWait();
      }, timeoutMs);
      waiter.timer = timer;
      this.waiters.push(waiter);
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

const connect = async (
  port: number,
  roomId: string,
  origin?: string
): Promise<TestSocket> => {
  const url = `ws://127.0.0.1:${port}/api/ws/${encodeURIComponent(roomId)}`;
  // Bun's WebSocket accepts extra connection options (headers) as the second
  // argument; the DOM typings only know about `protocols`.
  const ws =
    origin === undefined
      ? new WebSocket(url)
      : new WebSocket(url, {
          headers: { Origin: origin },
        } as unknown as string[]);
  await new Promise<void>((resolveOpen, rejectOpen) => {
    const timer = setTimeout(
      () => rejectOpen(new Error("Timed out opening WebSocket")),
      5000
    );
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolveOpen();
      },
      { once: true }
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        rejectOpen(new Error("WebSocket connection error"));
      },
      { once: true }
    );
  });
  return new TestSocket(ws);
};

/**
 * Assert that a WebSocket connection attempt with the given `Origin` header
 * is rejected before opening. Bun's WebSocket accepts extra connection
 * options (headers) as the second argument; the DOM typings only know about
 * `protocols`.
 */
const expectWebSocketRejected = (
  port: number,
  roomId: string,
  origin: string
): Promise<void> =>
  new Promise((resolveRejected, rejectRejected) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/api/ws/${encodeURIComponent(roomId)}`,
      { headers: { Origin: origin } } as unknown as string[]
    );
    const timer = setTimeout(() => {
      ws.close();
      rejectRejected(new Error("Timed out waiting for rejected WebSocket"));
    }, 3000);
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        ws.close();
        rejectRejected(new Error("WebSocket unexpectedly opened"));
      },
      { once: true }
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        resolveRejected();
      },
      { once: true }
    );
  });

type ElementChangeMessage = Extract<
  ServerMessage,
  { type: "elementChange" }
>;
type MetaMessage = Extract<ServerMessage, { type: "meta" }>;
type LinksMessage = Extract<ServerMessage, { type: "links" }>;
type ErrorMessage = Extract<ServerMessage, { type: "error" }>;

const requestSetup = async (
  socket: TestSocket
): Promise<ElementChangeMessage> => {
  socket.sendRaw("setup");
  const message = await socket.nextMessage(
    (candidate) => candidate.type === "elementChange"
  );
  assert.equal(message.type, "elementChange");
  return message as ElementChangeMessage;
};

const nextAuthState = async (
  socket: TestSocket,
  expected?: { protected: boolean; role: "editor" | "viewer" }
): Promise<AuthStateMessage> => {
  const message = await socket.nextMessage(
    (candidate) =>
      candidate.type === "auth" &&
      (!expected ||
        (candidate.protected === expected.protected &&
          candidate.role === expected.role))
  );
  assert.equal(message.type, "auth");
  return message as AuthStateMessage;
};

const nextError = async (socket: TestSocket): Promise<ErrorMessage> => {
  const message = await socket.nextMessage(
    (candidate) => candidate.type === "error"
  );
  assert.equal(message.type, "error");
  return message as ErrorMessage;
};

const nextLinks = async (socket: TestSocket): Promise<LinksMessage> => {
  const message = await socket.nextMessage(
    (candidate) => candidate.type === "links"
  );
  assert.equal(message.type, "links");
  return message as LinksMessage;
};

const expectErrorCode = async (
  socket: TestSocket,
  code: string
): Promise<ErrorMessage> => {
  const message = await nextError(socket);
  assert.equal(message.code, code);
  return message;
};

const baseUrl = (): string => `http://127.0.0.1:${port}`;

const roomAuthUrl = (roomId: string): string =>
  `${baseUrl()}/api/rooms/${encodeURIComponent(roomId)}/auth`;

const roomMetaUrl = (roomId: string): string =>
  `${baseUrl()}/api/rooms/${encodeURIComponent(roomId)}/meta`;

const roomFileUrl = (roomId: string, fileId: string): string =>
  `${baseUrl()}/api/rooms/${encodeURIComponent(roomId)}/files/${encodeURIComponent(fileId)}`;

const roomSnapshotsUrl = (roomId: string): string =>
  `${baseUrl()}/api/rooms/${encodeURIComponent(roomId)}/snapshots`;

const roomSnapshotUrl = (roomId: string, snapshotId: string): string =>
  `${roomSnapshotsUrl(roomId)}/${encodeURIComponent(snapshotId)}`;

const roomSnapshotRestoreUrl = (roomId: string, snapshotId: string): string =>
  `${roomSnapshotUrl(roomId, snapshotId)}/restore`;

const roomLinksUrl = (roomId: string): string =>
  `${baseUrl()}/api/rooms/${encodeURIComponent(roomId)}/links`;

const roomLinkKindUrl = (
  roomId: string,
  kind: string
): string =>
  `${baseUrl()}/api/rooms/${encodeURIComponent(roomId)}/links/${encodeURIComponent(kind)}`;

const roomAccessUrl = (roomId: string): string =>
  `${baseUrl()}/api/rooms/${encodeURIComponent(roomId)}/access`;

const readJson = async <T = Record<string, unknown>>(
  response: Response
): Promise<T> => {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Expected JSON response, got: ${text}`);
  }
};

const setAuth = (
  roomId: string,
  token: string,
  bearer?: string
): Promise<Response> => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (bearer !== undefined) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return fetch(roomAuthUrl(roomId), {
    method: "PUT",
    headers,
    body: JSON.stringify({ token }),
  });
};

const deleteAuth = (roomId: string, bearer?: string): Promise<Response> => {
  const headers: Record<string, string> = {};
  if (bearer !== undefined) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return fetch(roomAuthUrl(roomId), { method: "DELETE", headers });
};

const getAuth = (roomId: string): Promise<Response> =>
  fetch(roomAuthUrl(roomId));

const getMeta = (roomId: string, bearer?: string): Promise<Response> => {
  const headers: Record<string, string> = {};
  if (bearer !== undefined) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return fetch(roomMetaUrl(roomId), { headers });
};

const getLinks = (roomId: string): Promise<Response> =>
  fetch(roomLinksUrl(roomId));

const createLink = (
  roomId: string,
  kind: string,
  bearer?: string
): Promise<Response> => {
  const headers: Record<string, string> = {};
  if (bearer !== undefined) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return fetch(roomLinkKindUrl(roomId, kind), { method: "POST", headers });
};

const deleteLink = (
  roomId: string,
  kind: string,
  bearer?: string
): Promise<Response> => {
  const headers: Record<string, string> = {};
  if (bearer !== undefined) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return fetch(roomLinkKindUrl(roomId, kind), {
    method: "DELETE",
    headers,
  });
};

const setViewAccess = (
  roomId: string,
  viewAccess: string,
  bearer?: string
): Promise<Response> => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (bearer !== undefined) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return fetch(roomAccessUrl(roomId), {
    method: "PUT",
    headers,
    body: JSON.stringify({ viewAccess }),
  });
};

const setMeta = (
  roomId: string,
  name: string | null,
  bearer?: string
): Promise<Response> => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (bearer !== undefined) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return fetch(roomMetaUrl(roomId), {
    method: "PUT",
    headers,
    body: JSON.stringify({ name }),
  });
};

interface SnapshotRequestOptions {
  bearer?: string;
  clientIp?: string;
}

const snapshotHeaders = (
  options: SnapshotRequestOptions = {}
): Record<string, string> => {
  const headers: Record<string, string> = {};
  if (options.bearer !== undefined) {
    headers.Authorization = `Bearer ${options.bearer}`;
  }
  if (options.clientIp !== undefined) {
    headers["CF-Connecting-IP"] = options.clientIp;
  }
  return headers;
};

const createSnapshot = (
  roomId: string,
  body: Record<string, unknown> = {},
  options: SnapshotRequestOptions = {}
): Promise<Response> =>
  fetch(roomSnapshotsUrl(roomId), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...snapshotHeaders(options),
    },
    body: JSON.stringify(body),
  });

const listSnapshots = (
  roomId: string,
  options: SnapshotRequestOptions = {}
): Promise<Response> =>
  fetch(roomSnapshotsUrl(roomId), {
    headers: snapshotHeaders(options),
  });

const getSnapshot = (
  roomId: string,
  snapshotId: string,
  options: SnapshotRequestOptions = {}
): Promise<Response> =>
  fetch(roomSnapshotUrl(roomId, snapshotId), {
    headers: snapshotHeaders(options),
  });

const renameSnapshot = (
  roomId: string,
  snapshotId: string,
  name: string | null,
  options: SnapshotRequestOptions = {}
): Promise<Response> =>
  fetch(roomSnapshotUrl(roomId, snapshotId), {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...snapshotHeaders(options),
    },
    body: JSON.stringify({ name }),
  });

const deleteSnapshot = (
  roomId: string,
  snapshotId: string,
  options: SnapshotRequestOptions = {}
): Promise<Response> =>
  fetch(roomSnapshotUrl(roomId, snapshotId), {
    method: "DELETE",
    headers: snapshotHeaders(options),
  });

const restoreSnapshot = (
  roomId: string,
  snapshotId: string,
  body: Record<string, unknown> = {},
  options: SnapshotRequestOptions = {}
): Promise<Response> =>
  fetch(roomSnapshotRestoreUrl(roomId, snapshotId), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...snapshotHeaders(options),
    },
    body: JSON.stringify(body),
  });

const nextSnapshotsMessage = async (
  socket: TestSocket,
  predicate: (message: SnapshotsMessage) => boolean = () => true
): Promise<SnapshotsMessage> => {
  const message = await socket.nextMessage(
    (candidate) =>
      candidate.type === "snapshots" && predicate(candidate as SnapshotsMessage)
  );
  assert.equal(message.type, "snapshots");
  return message as SnapshotsMessage;
};

interface SnapshotListBody {
  snapshots: SnapshotSummary[];
}

interface SnapshotCreateBody {
  snapshot: SnapshotSummary;
}

interface SnapshotDetailBody {
  snapshot: SnapshotSummary;
  scene: {
    elements: SyncElement[];
    files: Record<string, unknown>;
    fileRefs: Record<string, unknown>;
  };
}

interface SnapshotRestoreBody {
  preRestore: SnapshotSummary;
  revision: number;
}

const roomCommentsUrl = (roomId: string): string =>
  `${baseUrl()}/api/rooms/${encodeURIComponent(roomId)}/comments`;

const roomCommentThreadUrl = (roomId: string, threadId: string): string =>
  `${roomCommentsUrl(roomId)}/${encodeURIComponent(threadId)}`;

const roomCommentReplyUrl = (roomId: string, threadId: string): string =>
  `${roomCommentThreadUrl(roomId, threadId)}/replies`;

const roomCommentItemUrl = (
  roomId: string,
  threadId: string,
  commentId: string
): string =>
  `${roomCommentThreadUrl(roomId, threadId)}/${encodeURIComponent(commentId)}`;

interface CommentRequestOptions {
  bearer?: string;
  commentKey?: string;
  clientIp?: string;
  cookie?: string;
  headers?: Record<string, string>;
}

const commentHeaders = (
  options: CommentRequestOptions = {},
  includeContentType = false
): Record<string, string> => {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (includeContentType) {
    headers["Content-Type"] = "application/json";
  }
  if (options.bearer !== undefined) {
    headers.Authorization = `Bearer ${options.bearer}`;
  }
  if (options.commentKey !== undefined) {
    headers["X-Comment-Key"] = options.commentKey;
  }
  if (options.clientIp !== undefined) {
    headers["CF-Connecting-IP"] = options.clientIp;
  }
  if (options.cookie !== undefined) {
    headers.Cookie = options.cookie;
  }
  return headers;
};

const listComments = (
  roomId: string,
  options: CommentRequestOptions = {}
): Promise<Response> =>
  fetch(roomCommentsUrl(roomId), { headers: commentHeaders(options) });

const createComment = (
  roomId: string,
  body: Record<string, unknown>,
  options: CommentRequestOptions = {}
): Promise<Response> =>
  fetch(roomCommentsUrl(roomId), {
    method: "POST",
    headers: commentHeaders(options, true),
    body: JSON.stringify(body),
  });

const replyComment = (
  roomId: string,
  threadId: string,
  body: Record<string, unknown>,
  options: CommentRequestOptions = {}
): Promise<Response> =>
  fetch(roomCommentReplyUrl(roomId, threadId), {
    method: "POST",
    headers: commentHeaders(options, true),
    body: JSON.stringify(body),
  });

const patchCommentThread = (
  roomId: string,
  threadId: string,
  body: Record<string, unknown>,
  options: CommentRequestOptions = {}
): Promise<Response> =>
  fetch(roomCommentThreadUrl(roomId, threadId), {
    method: "PATCH",
    headers: commentHeaders(options, true),
    body: JSON.stringify(body),
  });

const patchComment = (
  roomId: string,
  threadId: string,
  commentId: string,
  body: Record<string, unknown>,
  options: CommentRequestOptions = {}
): Promise<Response> =>
  fetch(roomCommentItemUrl(roomId, threadId, commentId), {
    method: "PATCH",
    headers: commentHeaders(options, true),
    body: JSON.stringify(body),
  });

const deleteComment = (
  roomId: string,
  threadId: string,
  commentId: string,
  options: CommentRequestOptions = {}
): Promise<Response> =>
  fetch(roomCommentItemUrl(roomId, threadId, commentId), {
    method: "DELETE",
    headers: commentHeaders(options),
  });

const deleteCommentThread = (
  roomId: string,
  threadId: string,
  options: CommentRequestOptions = {}
): Promise<Response> =>
  fetch(roomCommentThreadUrl(roomId, threadId), {
    method: "DELETE",
    headers: commentHeaders(options),
  });

const nextCommentsMessage = async (
  socket: TestSocket,
  predicate: (message: CommentsMessage) => boolean = () => true
): Promise<CommentsMessage> => {
  const message = await socket.nextMessage(
    (candidate) =>
      candidate.type === "comments" && predicate(candidate as CommentsMessage)
  );
  assert.equal(message.type, "comments");
  return message as CommentsMessage;
};

let commentIpCounter = 0;
const nextCommentIp = (): string => {
  commentIpCounter += 1;
  const second = Math.floor(commentIpCounter / 250) + 1;
  const third = (commentIpCounter % 250) + 1;
  return `10.${second}.${third}.1`;
};

const COMMENT_KEY_A = "A".repeat(43);
const COMMENT_KEY_B = "B".repeat(43);

const commentAnchor = (
  overrides: Partial<CommentThread["anchor"]> = {}
): CommentThread["anchor"] => ({
  x: 10,
  y: 20,
  elementId: null,
  ...overrides,
});

const readCommentThread = async (
  response: Response
): Promise<CommentThread> => {
  const body = await readJson<{ thread: CommentThread }>(response);
  return body.thread;
};

const createTestCommentThread = async (
  roomId: string,
  options: {
    body?: string;
    authorName?: string;
    anchor?: CommentThread["anchor"];
    request?: CommentRequestOptions;
  } = {}
): Promise<CommentThread> => {
  const response = await createComment(
    roomId,
    {
      anchor: options.anchor ?? commentAnchor(),
      body: options.body ?? "First comment",
      authorName: options.authorName ?? "Alice",
    },
    {
      commentKey: COMMENT_KEY_A,
      clientIp: nextCommentIp(),
      ...(options.request ?? {}),
    }
  );
  assert.equal(response.status, 201);
  return readCommentThread(response);
};

const uploadFile = (
  roomId: string,
  fileId: string,
  bytes: Uint8Array,
  options: {
    mimeType?: string | null;
    created?: string | number | null;
    version?: string | number | null;
    bearer?: string;
    extraHeaders?: Record<string, string>;
  } = {}
): Promise<Response> => {
  const headers: Record<string, string> = {
    ...(options.extraHeaders ?? {}),
  };
  if (options.mimeType !== null) {
    headers["Content-Type"] = options.mimeType ?? "image/png";
  }
  if (options.created !== null) {
    headers["X-File-Created"] = String(
      options.created ?? 1700000000000
    );
  }
  if (options.version !== undefined && options.version !== null) {
    headers["X-File-Version"] = String(options.version);
  }
  if (options.bearer !== undefined) {
    headers.Authorization = `Bearer ${options.bearer}`;
  }
  return fetch(roomFileUrl(roomId, fileId), {
    method: "PUT",
    headers,
    body: bytes,
  });
};

const fetchFile = (
  roomId: string,
  fileId: string,
  method: "GET" | "HEAD" = "GET",
  bearer?: string
): Promise<Response> => {
  const headers: Record<string, string> = {};
  if (bearer !== undefined) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return fetch(roomFileUrl(roomId, fileId), { method, headers });
};

const sampleBytes = (seed: number, length = 32): Uint8Array => {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) {
    bytes[index] = (seed + index * 7) % 256;
  }
  return bytes;
};

const makeElement = (
  id: string,
  overrides: Partial<SyncElement> = {}
): SyncElement => ({
  id,
  type: "rectangle",
  version: 1,
  versionNonce: 100,
  isDeleted: false,
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  ...overrides,
});

const makeFile = (id: string) => ({
  id,
  mimeType: "image/png",
  dataURL: `data:image/png;base64,${id}`,
  created: 1700000000000,
});

const elementIds = (message: ElementChangeMessage): string[] =>
  message.data.map((element) => element.id).sort();

const uniqueRoom = (label: string): string =>
  `it-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface GoogleOAuthStub {
  baseUrl: string;
  registerCode: (code: string, claims: Record<string, unknown>) => void;
  tokenRequests: Array<Record<string, string>>;
  stop: () => void;
}

/**
 * Minimal local Google OAuth token endpoint for the integration suite.
 * Returns an unsigned JWT-shaped id_token with the claims registered for the
 * authorization code (the Worker validates claims, not the signature).
 */
const startGoogleOAuthStub = (): GoogleOAuthStub => {
  const pending = new Map<string, Record<string, unknown>>();
  const tokenRequests: Array<Record<string, string>> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== "/token" || request.method !== "POST") {
        return new Response("not found", { status: 404 });
      }
      const body = new URLSearchParams(await request.text());
      tokenRequests.push(Object.fromEntries(body.entries()));
      const code = body.get("code") ?? "";
      const claims = pending.get(code);
      if (!claims) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      pending.delete(code);
      const header = Buffer.from(
        JSON.stringify({ alg: "none", typ: "JWT" }),
        "utf8"
      ).toString("base64url");
      const payload = Buffer.from(JSON.stringify(claims), "utf8").toString(
        "base64url"
      );
      return Response.json({
        access_token: "stub-access-token",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: `${header}.${payload}.stub-signature`,
      });
    },
  });
  return {
    baseUrl: server.url.origin,
    registerCode(code, claims) {
      pending.set(code, claims);
    },
    tokenRequests,
    stop() {
      server.stop(true);
    },
  };
};

interface TestDefinition {
  name: string;
  run: () => Promise<void>;
}

installTestSceneCapEnv();
let port = await getFreePort();
let server = await startDevServer(port);
const sockets: TestSocket[] = [];

const track = (socket: TestSocket): TestSocket => {
  sockets.push(socket);
  return socket;
};

const closeAllSockets = (): void => {
  for (const socket of sockets.splice(0)) {
    socket.close();
  }
};

const restartServer = async (): Promise<void> => {
  closeAllSockets();
  await server.stop();
  await sleep(500);
  const nextPort = await getFreePort();
  server = await startDevServer(nextPort);
  port = nextPort;
};

const listSqliteFiles = (): string[] =>
  existsSync(doStateDir)
    ? readdirSync(doStateDir).filter((name) => name.endsWith(".sqlite"))
    : [];

/**
 * Workerd persists Durable Object storage in SQLite using V8's serialization
 * format (matching node:v8.serialize). Bun's node:v8 implementation differs,
 * so delegate serialization to Node.
 */
const serializeForWorkerd = (value: unknown): Uint8Array => {
  const result = spawnSync(
    "node",
    [
      "-e",
      'const { serialize } = require("node:v8"); process.stdout.write(Buffer.from(serialize(JSON.parse(process.argv[1]))).toString("hex"));',
      JSON.stringify(value),
    ],
    { encoding: "utf8" }
  );
  if (result.status !== 0) {
    throw new Error(`Failed to V8-serialize legacy fixture: ${result.stderr}`);
  }
  return Buffer.from(result.stdout.trim(), "hex");
};

const seedLegacyElements = async (
  sqlitePath: string,
  elements: SyncElement[]
): Promise<void> => {
  const { Database } = await import("bun:sqlite");
  const db = new Database(sqlitePath);
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS _cf_KV (key TEXT PRIMARY KEY, value BLOB) WITHOUT ROWID"
    );
    db.exec("DELETE FROM _cf_KV WHERE key = 'scene'");
    const serialized = serializeForWorkerd(elements);
    db.prepare(
      "INSERT INTO _cf_KV (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run("elements", serialized);
  } finally {
    db.close();
  }
};

const tests: TestDefinition[] = [
  {
    name: "concurrent disjoint elementChange converges for A, B, and late joiner C",
    run: async () => {
      const room = uniqueRoom("disjoint");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      a.sendJson({
        type: "elementChange",
        data: [makeElement("from-a", { x: 1 })],
      });
      b.sendJson({
        type: "elementChange",
        data: [makeElement("from-b", { x: 2 })],
      });

      const both = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        elementIds(message).join(",") === "from-a,from-b";

      const [aFinal, bFinal] = await Promise.all([
        a.nextMessage(both),
        b.nextMessage(both),
      ]);
      assert.equal(aFinal.type, "elementChange");
      assert.equal(bFinal.type, "elementChange");
      assert.ok(aFinal.type === "elementChange" && aFinal.revision >= 2);
      assert.ok(bFinal.type === "elementChange" && bFinal.revision === aFinal.revision);

      const c = track(await connect(port, room));
      const cSnapshot = await requestSetup(c);
      assert.deepEqual(elementIds(cSnapshot), ["from-a", "from-b"]);
      assert.equal(cSnapshot.revision, aFinal.revision);
    },
  },
  {
    name: "concurrent same-id conflict picks higher version then lowest versionNonce",
    run: async () => {
      const room = uniqueRoom("conflict");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("conflict", {
            version: 2,
            versionNonce: 80,
            x: 1,
          }),
        ],
      });
      b.sendJson({
        type: "elementChange",
        data: [
          makeElement("conflict", {
            version: 2,
            versionNonce: 20,
            x: 2,
          }),
        ],
      });

      const winner = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.length === 1 &&
        message.data[0].version === 2 &&
        message.data[0].versionNonce === 20;
      await Promise.all([a.nextMessage(winner), b.nextMessage(winner)]);

      // Higher version wins even with a higher (worse) versionNonce.
      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("conflict", {
            version: 3,
            versionNonce: 999,
            x: 3,
          }),
        ],
      });
      b.sendJson({
        type: "elementChange",
        data: [
          makeElement("conflict", {
            version: 2,
            versionNonce: 1,
            x: 4,
          }),
        ],
      });
      const versionWinner = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.length === 1 &&
        message.data[0].version === 3 &&
        message.data[0].versionNonce === 999;
      await Promise.all([
        a.nextMessage(versionWinner),
        b.nextMessage(versionWinner),
      ]);

      const c = track(await connect(port, room));
      const snapshot = await requestSetup(c);
      assert.equal(snapshot.data.length, 1);
      assert.equal(snapshot.data[0].version, 3);
      assert.equal(snapshot.data[0].x, 3);
    },
  },
  {
    name: "delete tombstone beats stale non-deleted send",
    run: async () => {
      const room = uniqueRoom("tombstone");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      a.sendJson({
        type: "elementChange",
        data: [makeElement("target", { version: 1, versionNonce: 50 })],
      });
      const created = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.length === 1 &&
        !message.data[0].isDeleted;
      await Promise.all([a.nextMessage(created), b.nextMessage(created)]);

      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("target", {
            version: 2,
            versionNonce: 999,
            isDeleted: true,
          }),
        ],
      });
      const deleted = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.length === 1 &&
        message.data[0].isDeleted === true &&
        message.data[0].version === 2;
      await Promise.all([a.nextMessage(deleted), b.nextMessage(deleted)]);

      // Stale non-deleted update with lower version and lower nonce must not
      // resurrect the tombstone or trigger a broadcast.
      b.sendJson({
        type: "elementChange",
        data: [
          makeElement("target", {
            version: 1,
            versionNonce: 1,
            isDeleted: false,
          }),
        ],
      });
      await Promise.all([a.expectNoMessage(), b.expectNoMessage()]);

      const c = track(await connect(port, room));
      const snapshot = await requestSetup(c);
      assert.equal(snapshot.data.length, 1);
      assert.equal(snapshot.data[0].isDeleted, true);
      assert.equal(snapshot.data[0].version, 2);
    },
  },
  {
    name: "malformed, binary, oversized, and invalid frames are rejected without broadcasting and keep the socket usable",
    run: async () => {
      const room = uniqueRoom("validation");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const expectError = async (code: string): Promise<void> => {
        const message = await a.nextMessage(
          (candidate) => candidate.type === "error"
        );
        assert.equal(message.type, "error");
        if (message.type === "error") {
          assert.equal(message.code, code);
        }
      };

      a.sendRaw("{not-json");
      await expectError("INVALID_JSON");

      a.sendJson({ type: "unknown-event", data: {} });
      await expectError("UNKNOWN_MESSAGE_TYPE");

      a.sendJson({
        type: "elementChange",
        data: [{ id: "missing-version", type: "rectangle" }],
      });
      await expectError("INVALID_PAYLOAD");

      a.sendJson({
        type: "pointer",
        data: { userId: "u1", x: "not-a-number", y: 0 },
      });
      await expectError("INVALID_PAYLOAD");

      a.sendRaw(new Uint8Array([1, 2, 3, 4]));
      await expectError("BINARY_NOT_SUPPORTED");

      const oversized = JSON.stringify({
        type: "pointer",
        data: { userId: "u1", x: 0, y: 0 },
        pad: "x".repeat(PROTOCOL_LIMITS.maxMessageBytes + 1024),
      });
      a.sendRaw(oversized);
      await expectError("MESSAGE_TOO_LARGE");

      await b.expectNoMessage();

      // Connection remains usable after all rejected frames.
      a.sendJson({
        type: "elementChange",
        data: [makeElement("after-errors")],
      });
      const broadcast = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        elementIds(message).join(",") === "after-errors";
      await Promise.all([a.nextMessage(broadcast), b.nextMessage(broadcast)]);
    },
  },
  {
    name: "pointer broadcasts to peers only and is not persisted",
    run: async () => {
      const room = uniqueRoom("pointer");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      a.sendJson({
        type: "pointer",
        data: { userId: "user-a", x: 12.5, y: -3.25 },
      });

      const pointer = await b.nextMessage(
        (message) => message.type === "pointer"
      );
      assert.equal(pointer.type, "pointer");
      if (pointer.type === "pointer") {
        assert.deepEqual(pointer.data, {
          userId: "user-a",
          x: 12.5,
          y: -3.25,
        });
      }
      await a.expectNoMessage();

      const c = track(await connect(port, room));
      const snapshot = await requestSetup(c);
      assert.deepEqual(snapshot.data, []);
      assert.deepEqual(snapshot.files, {});
      assert.equal(snapshot.revision, 0);
    },
  },
  {
    name: "pointer metadata (tool, button, username) relays intact",
    run: async () => {
      const room = uniqueRoom("pointer-meta");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const metadata = {
        userId: "user-a",
        x: 12.5,
        y: -3.25,
        tool: "laser",
        button: "down",
        username: "Alice",
      };
      a.sendJson({ type: "pointer", data: metadata });
      const pointer = await b.nextMessage(
        (message) => message.type === "pointer"
      );
      assert.equal(pointer.type, "pointer");
      if (pointer.type === "pointer") {
        assert.deepEqual(pointer.data, metadata);
      }
      await a.expectNoMessage();

      // Legacy frames without optional metadata remain valid and relay as-is.
      a.sendJson({
        type: "pointer",
        data: { userId: "user-a", x: 1, y: 2 },
      });
      const legacy = await b.nextMessage(
        (message) => message.type === "pointer"
      );
      if (legacy.type === "pointer") {
        assert.deepEqual(legacy.data, { userId: "user-a", x: 1, y: 2 });
      }
      await a.expectNoMessage();
    },
  },
  {
    name: "follow and viewport relay to peers only, reject invalid viewport bounds, and allow viewers",
    run: async () => {
      const room = uniqueRoom("follow-viewport");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      const c = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);
      await requestSetup(c);

      const pointerMetadata = {
        userId: "user-a",
        x: 1,
        y: 2,
        tool: "laser",
        button: "down",
        username: "Alice",
      };
      const followFrame = {
        type: "follow",
        data: { userId: "user-a", targetUserId: "user-b", action: "follow" },
      };
      a.sendJson(followFrame);
      const [bFollow, cFollow] = await Promise.all([
        b.nextMessage((message) => message.type === "follow"),
        c.nextMessage((message) => message.type === "follow"),
      ]);
      assert.deepEqual(bFollow, followFrame);
      assert.deepEqual(cFollow, followFrame);
      await a.expectNoMessage();

      const unfollowFrame = {
        type: "follow",
        data: {
          userId: "user-a",
          targetUserId: "user-b",
          action: "unfollow",
        },
      };
      a.sendJson(unfollowFrame);
      const [bUnfollow, cUnfollow] = await Promise.all([
        b.nextMessage((message) => message.type === "follow"),
        c.nextMessage((message) => message.type === "follow"),
      ]);
      assert.deepEqual(bUnfollow, unfollowFrame);
      assert.deepEqual(cUnfollow, unfollowFrame);
      await a.expectNoMessage();

      const viewportFrame = {
        type: "viewport",
        data: { userId: "user-b", bounds: [-100, -50, 300.5, 250] },
      };
      b.sendJson(viewportFrame);
      const [aViewport, cViewport] = await Promise.all([
        a.nextMessage((message) => message.type === "viewport"),
        c.nextMessage((message) => message.type === "viewport"),
      ]);
      assert.deepEqual(aViewport, viewportFrame);
      assert.deepEqual(cViewport, viewportFrame);
      await b.expectNoMessage();

      // Invalid viewport bounds return an error only to the sender.
      for (const bounds of [
        [10, 0, 5, 10],
        [0, 10, 10, 5],
        [0, 0, 10],
        [0, 0, "10", 10],
      ]) {
        b.sendJson({
          type: "viewport",
          data: { userId: "user-b", bounds },
        });
        await expectErrorCode(b, "INVALID_PAYLOAD");
      }
      await Promise.all([a.expectNoMessage(), c.expectNoMessage()]);

      // Ephemeral follow/viewport frames are never persisted in room state.
      const d = track(await connect(port, room));
      const snapshot = await requestSetup(d);
      assert.deepEqual(snapshot.data, []);
      assert.deepEqual(snapshot.files, {});
      assert.equal(snapshot.revision, 0);

      // Viewers on a protected room can still send pointer/follow/viewport.
      const viewerRoom = uniqueRoom("follow-viewer");
      const protect = await setAuth(viewerRoom, "viewer passphrase");
      assert.equal(protect.status, 200);
      const v1 = track(await connect(port, viewerRoom));
      const v2 = track(await connect(port, viewerRoom));
      const v1Snapshot = await requestSetup(v1);
      const v2Snapshot = await requestSetup(v2);
      assert.equal(v1Snapshot.auth?.role, "viewer");
      assert.equal(v2Snapshot.auth?.role, "viewer");

      v1.sendJson({ type: "pointer", data: pointerMetadata });
      const viewerPointer = await v2.nextMessage(
        (message) => message.type === "pointer"
      );
      if (viewerPointer.type === "pointer") {
        assert.deepEqual(viewerPointer.data, pointerMetadata);
      }
      await v1.expectNoMessage();

      v1.sendJson(followFrame);
      const viewerFollow = await v2.nextMessage(
        (message) => message.type === "follow"
      );
      assert.deepEqual(viewerFollow, followFrame);
      await v1.expectNoMessage();

      v1.sendJson(viewportFrame);
      const viewerViewport = await v2.nextMessage(
        (message) => message.type === "viewport"
      );
      assert.deepEqual(viewerViewport, viewportFrame);
      await v1.expectNoMessage();
    },
  },
  {
    name: "presentation relay to peers only, validates payloads, allows viewers, skips link-only outsiders, and is never persisted",
    run: async () => {
      const room = uniqueRoom("presentation-relay");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const startFrame = {
        type: "presentation",
        data: {
          userId: "user-a",
          action: "start",
          slideId: "frame-1",
          slideIndex: 0,
          slideCount: 3,
          username: "Alice",
        },
      };
      a.sendJson(startFrame);
      const bStart = await b.nextMessage(
        (message) => message.type === "presentation"
      );
      assert.deepEqual(bStart, startFrame);
      await a.expectNoMessage();

      const slideFrame = {
        type: "presentation",
        data: {
          userId: "user-a",
          action: "slide",
          slideId: "frame-2",
          slideIndex: 1,
          slideCount: 3,
        },
      };
      a.sendJson(slideFrame);
      const bSlide = await b.nextMessage(
        (message) => message.type === "presentation"
      );
      assert.deepEqual(bSlide, slideFrame);
      await a.expectNoMessage();

      // Invalid presentation payloads get sender-only errors.
      const badFrames = [
        {
          type: "presentation",
          data: { ...slideFrame.data, action: "pause" },
        },
        {
          type: "presentation",
          data: { ...slideFrame.data, slideIndex: -1 },
        },
        {
          type: "presentation",
          data: { ...slideFrame.data, slideIndex: 1.5 },
        },
        {
          type: "presentation",
          data: { ...slideFrame.data, slideCount: -1 },
        },
        {
          type: "presentation",
          data: { ...slideFrame.data, slideId: 42 },
        },
        {
          type: "presentation",
          data: { ...slideFrame.data, username: "Bad\u0007Name" },
        },
        {
          type: "presentation",
          data: { userId: "user-a", action: "stop", slideId: null },
        },
      ];
      for (const frame of badFrames) {
        a.sendJson(frame);
        await expectErrorCode(a, "INVALID_PAYLOAD");
      }
      await b.expectNoMessage(
        (message) => message.type === "presentation"
      );

      const stopFrame = {
        type: "presentation",
        data: {
          userId: "user-a",
          action: "stop",
          slideId: null,
          slideIndex: 1,
          slideCount: 3,
        },
      };
      a.sendJson(stopFrame);
      const bStop = await b.nextMessage(
        (message) => message.type === "presentation"
      );
      assert.deepEqual(bStop, stopFrame);
      await a.expectNoMessage();

      // Ephemeral: never persisted in room state.
      const c = track(await connect(port, room));
      const snapshot = await requestSetup(c);
      assert.deepEqual(snapshot.data, []);
      assert.deepEqual(snapshot.files, {});
      assert.equal(snapshot.revision, 0);

      // Viewers on a protected room can present and receive presentation frames.
      const viewerRoom = uniqueRoom("presentation-viewer");
      assert.equal((await setAuth(viewerRoom, "viewer passphrase")).status, 200);
      const v1 = track(await connect(port, viewerRoom));
      const v2 = track(await connect(port, viewerRoom));
      const v1Snapshot = await requestSetup(v1);
      const v2Snapshot = await requestSetup(v2);
      assert.equal(v1Snapshot.auth?.role, "viewer");
      assert.equal(v2Snapshot.auth?.role, "viewer");

      v1.sendJson(startFrame);
      const viewerStart = await v2.nextMessage(
        (message) => message.type === "presentation"
      );
      assert.deepEqual(viewerStart, startFrame);
      await v1.expectNoMessage();

      v2.sendJson({ ...slideFrame, data: { ...slideFrame.data, userId: "user-b" } });
      const viewerSlide = await v1.nextMessage(
        (message) => message.type === "presentation"
      );
      assert.equal(viewerSlide.type, "presentation");
      if (viewerSlide.type === "presentation") {
        assert.equal(viewerSlide.data.userId, "user-b");
      }
      await v2.expectNoMessage();

      // Link-only room: unauthorized link-only sockets never receive or relay.
      const linkRoom = uniqueRoom("presentation-link-only");
      const passphrase = "presentation link passphrase";
      assert.equal((await setAuth(linkRoom, passphrase)).status, 200);
      const viewCreate = await createLink(linkRoom, "view", passphrase);
      assert.equal(viewCreate.status, 200);
      const viewToken = (await readJson<{ token: string }>(viewCreate)).token;
      assert.equal((await setViewAccess(linkRoom, "link", passphrase)).status, 200);

      const insider = track(await connect(port, linkRoom));
      insider.sendJson({ type: "auth", linkToken: viewToken });
      await nextAuthState(insider, { protected: true, role: "viewer" });
      await requestSetup(insider);
      const peer = track(await connect(port, linkRoom));
      peer.sendJson({ type: "auth", token: passphrase });
      await nextAuthState(peer, { protected: true, role: "editor" });
      await requestSetup(peer);

      const outsider = track(await connect(port, linkRoom));
      outsider.sendRaw("setup");
      await expectErrorCode(outsider, "LINK_REQUIRED");

      insider.sendJson(startFrame);
      const peerPresentation = await peer.nextMessage(
        (message) => message.type === "presentation"
      );
      assert.deepEqual(peerPresentation, startFrame);
      await outsider.expectNoMessage(
        (message) => message.type === "presentation",
        350
      );

      outsider.sendJson({
        type: "presentation",
        data: {
          userId: "outsider",
          action: "start",
          slideId: "frame-1",
          slideIndex: 0,
          slideCount: 1,
        },
      });
      await Promise.all([
        insider.expectNoMessage(
          (message) =>
            message.type === "presentation" &&
            message.data.userId === "outsider",
          350
        ),
        peer.expectNoMessage(
          (message) =>
            message.type === "presentation" &&
            message.data.userId === "outsider",
          350
        ),
      ]);
    },
  },
  {
    name: "no-op updates produce no broadcast or revision change; files sync and persist",
    run: async () => {
      const room = uniqueRoom("noop");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const element = makeElement("stable", { version: 1, versionNonce: 42 });
      const file = makeFile("file-1");
      const payload = {
        type: "elementChange",
        data: [element],
        files: { [file.id]: file },
      };
      a.sendJson(payload);
      const first = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.length === 1 &&
        message.files?.["file-1"]?.id === "file-1";
      const [aFirst, bFirst] = await Promise.all([
        a.nextMessage(first),
        b.nextMessage(first),
      ]);
      assert.equal(aFirst.type, "elementChange");
      assert.equal(bFirst.type, "elementChange");
      assert.ok(aFirst.type === "elementChange");
      assert.equal(aFirst.revision, 1);

      // Identical update is a no-op: no broadcast, no persistence write.
      a.sendJson(payload);
      await Promise.all([a.expectNoMessage(), b.expectNoMessage()]);

      const c = track(await connect(port, room));
      const snapshot = await requestSetup(c);
      assert.equal(snapshot.revision, 1);
      assert.deepEqual(elementIds(snapshot), ["stable"]);
      assert.equal(snapshot.files?.["file-1"]?.dataURL, file.dataURL);
    },
  },
  {
    name: "legacy 'elements' storage migrates into setup snapshot",
    run: async () => {
      const room = uniqueRoom("legacy");
      const beforeFiles = new Set(listSqliteFiles());

      const setupSocket = track(await connect(port, room));
      await requestSetup(setupSocket);
      setupSocket.close();

      let newFile: string | undefined;
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !newFile) {
        const candidates = listSqliteFiles().filter(
          (name) => !beforeFiles.has(name)
        );
        if (candidates.length > 0) {
          newFile = candidates[0];
          break;
        }
        await sleep(100);
      }
      assert.ok(newFile, "Expected a new DO sqlite file for the legacy room");

      closeAllSockets();
      await server.stop();
      await sleep(500);

      const legacyElements = [
        makeElement("legacy-rect", { version: 4, versionNonce: 77, x: 5 }),
      ];
      await seedLegacyElements(resolve(doStateDir, newFile), legacyElements);

      const nextPort = await getFreePort();
      server = await startDevServer(nextPort);
      port = nextPort;

      const migrated = track(await connect(port, room));
      const snapshot = await requestSetup(migrated);
      assert.deepEqual(elementIds(snapshot), ["legacy-rect"]);
      assert.equal(snapshot.data[0].version, 4);
      assert.equal(snapshot.data[0].x, 5);
      assert.deepEqual(snapshot.files, {});
      assert.equal(snapshot.revision, 0);
    },
  },
  {
    name: "scene, files, revision, and migrated legacy data persist across server restart",
    run: async () => {
      await restartServer();
      const room = uniqueRoom("restart");
      const a = track(await connect(port, room));
      await requestSetup(a);

      const file = makeFile("persisted-file");
      a.sendJson({
        type: "elementChange",
        data: [makeElement("persisted-el", { version: 2, versionNonce: 9 })],
        files: { [file.id]: file },
      });
      const broadcast = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.length === 1 &&
          message.data[0].id === "persisted-el"
      );
      assert.equal(broadcast.type, "elementChange");
      assert.equal(broadcast.revision, 1);

      await restartServer();
      const b = track(await connect(port, room));
      const snapshot = await requestSetup(b);
      assert.deepEqual(elementIds(snapshot), ["persisted-el"]);
      assert.equal(snapshot.data[0].version, 2);
      assert.equal(snapshot.files?.["persisted-file"]?.dataURL, file.dataURL);
      assert.equal(snapshot.revision, 1);
    },
  },
  {
    name: "API routing, SPA navigation, room id validation, and encoded special room ids",
    run: async () => {
      const room = uniqueRoom("http");
      const base = `http://127.0.0.1:${port}`;

      // API routes reach the Worker (not SPA fallback) and require Upgrade.
      const apiResponse = await fetch(
        `${base}/api/ws/${encodeURIComponent(room)}`
      );
      assert.equal(apiResponse.status, 400);
      assert.match(
        apiResponse.headers.get("content-type") ?? "",
        /^text\/plain/
      );
      assert.equal(await apiResponse.text(), "Expected Upgrade: websocket");

      // Normal page navigation still serves the SPA HTML.
      const pageResponse = await fetch(
        `${base}/excalidraw/${encodeURIComponent(room)}`,
        {
          headers: {
            Accept: "text/html",
            "Sec-Fetch-Mode": "navigate",
          },
        }
      );
      assert.equal(pageResponse.status, 200);
      assert.match(pageResponse.headers.get("content-type") ?? "", /text\/html/);
      const html = await pageResponse.text();
      assert.match(html, /<!doctype html>/i);

      // Room ids longer than the protocol limit are rejected with 400 text,
      // both for plain HTTP and for WebSocket upgrade attempts.
      const longRoom = "a".repeat(PROTOCOL_LIMITS.maxIdLength + 1);
      const invalidResponse = await fetch(
        `${base}/api/ws/${encodeURIComponent(longRoom)}`
      );
      assert.equal(invalidResponse.status, 400);
      assert.match(
        invalidResponse.headers.get("content-type") ?? "",
        /^text\/plain/
      );
      assert.equal(
        await invalidResponse.text(),
        `Room id must be at most ${PROTOCOL_LIMITS.maxIdLength} characters`
      );

      const upgradeRejected = await new Promise<boolean>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${port}/api/ws/${encodeURIComponent(longRoom)}`
        );
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error("Timed out waiting for rejected WebSocket"));
        }, 3000);
        ws.addEventListener(
          "open",
          () => {
            clearTimeout(timer);
            ws.close();
            reject(new Error("Invalid room id WebSocket unexpectedly opened"));
          },
          { once: true }
        );
        ws.addEventListener(
          "error",
          () => {
            clearTimeout(timer);
            resolve(true);
          },
          { once: true }
        );
      });
      assert.equal(upgradeRejected, true);

      // Encoded special characters round-trip through the URL and reach one
      // shared room on the WebSocket endpoint.
      const specialRoom = `special room/${room}?x=1&y=2#café`;
      const special = track(await connect(port, specialRoom));
      const snapshot = await requestSetup(special);
      assert.deepEqual(snapshot.data, []);
      assert.deepEqual(snapshot.files, {});
      special.sendJson({
        type: "elementChange",
        data: [makeElement("special-room-element")],
      });
      const broadcast = await special.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          elementIds(message).join(",") === "special-room-element"
      );
      assert.equal(broadcast.type, "elementChange");
      special.close();
    },
  },
  {
    name: "health endpoint, CORS origin enforcement, and JSON room id validation for HTTP routes",
    run: async () => {
      const base = `http://127.0.0.1:${port}`;
      const sameOrigin = base;
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);
      assert.match(
        health.headers.get("content-type") ?? "",
        /application\/json/
      );
      assert.deepEqual(await readJson(health), {
        status: "ok",
        fileStorage: true,
        accounts: false,
        google: false,
        magicLink: false,
      });
      // Requests without Origin get no CORS headers by default (not "*").
      assert.equal(health.headers.get("access-control-allow-origin"), null);
      assert.equal(health.headers.get("access-control-allow-methods"), null);

      // OPTIONS without Origin is still handled by the Worker, with no CORS headers.
      const noOriginPreflight = await fetch(`${base}/api/rooms/some-room/auth`, {
        method: "OPTIONS",
      });
      assert.equal(noOriginPreflight.status, 204);
      assert.equal(
        noOriginPreflight.headers.get("access-control-allow-origin"),
        null
      );

      // Same-origin is always allowed and echoes the origin with Vary: Origin.
      const sameOriginPreflight = await fetch(`${base}/api/rooms/some-room/auth`, {
        method: "OPTIONS",
        headers: {
          Origin: sameOrigin,
          "Access-Control-Request-Method": "PUT",
        },
      });
      assert.equal(sameOriginPreflight.status, 204);
      assert.equal(
        sameOriginPreflight.headers.get("access-control-allow-origin"),
        sameOrigin
      );
      assert.equal(sameOriginPreflight.headers.get("vary"), "Origin");
      const allowedMethods =
        sameOriginPreflight.headers.get("access-control-allow-methods") ?? "";
      for (const method of ["GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS"]) {
        assert.match(allowedMethods, new RegExp(method));
      }
      const allowedHeaders =
        sameOriginPreflight.headers.get("access-control-allow-headers") ?? "";
      for (const header of [
        "Authorization",
        "Content-Type",
        "X-File-Created",
        "X-File-Version",
      ]) {
        assert.match(allowedHeaders, new RegExp(header, "i"));
      }

      const sameOriginHealth = await fetch(`${base}/api/health`, {
        headers: { Origin: sameOrigin },
      });
      assert.equal(sameOriginHealth.status, 200);
      assert.equal(
        sameOriginHealth.headers.get("access-control-allow-origin"),
        sameOrigin
      );
      assert.equal(sameOriginHealth.headers.get("vary"), "Origin");

      // Disallowed cross-origin preflights return JSON 403 with no CORS headers.
      const disallowedOrigin = "https://client.example";
      for (const origin of [disallowedOrigin, "null"]) {
        const preflight = await fetch(`${base}/api/rooms/some-room/auth`, {
          method: "OPTIONS",
          headers: { Origin: origin, "Access-Control-Request-Method": "PUT" },
        });
        assert.equal(preflight.status, 403);
        assert.equal(
          preflight.headers.get("access-control-allow-origin"),
          null
        );
        const body = await readJson<{ code: string; message: string }>(
          preflight
        );
        assert.equal(body.code, "ORIGIN_NOT_ALLOWED");
        assert.equal(typeof body.message, "string");
      }

      // Disallowed actual requests still proceed, but without CORS headers.
      const disallowedActual = await fetch(`${base}/api/health`, {
        headers: { Origin: disallowedOrigin },
      });
      assert.equal(disallowedActual.status, 200);
      assert.equal(
        disallowedActual.headers.get("access-control-allow-origin"),
        null
      );
      assert.equal(disallowedActual.headers.get("vary"), null);
      assert.deepEqual(await readJson(disallowedActual), {
        status: "ok",
        fileStorage: true,
        accounts: false,
        google: false,
        magicLink: false,
      });
      const nullOriginActual = await fetch(`${base}/api/health`, {
        headers: { Origin: "null" },
      });
      assert.equal(nullOriginActual.status, 200);
      assert.equal(
        nullOriginActual.headers.get("access-control-allow-origin"),
        null
      );

      // WebSocket upgrades: disallowed Origin gets 403 before the DO;
      // same-origin and no-Origin connections still open.
      const wsRoom = uniqueRoom("cors-ws");
      const wsPath = `${base}/api/ws/${encodeURIComponent(wsRoom)}`;
      // Vite's dev WebSocket bridge destroys the socket when the Worker
      // declines the upgrade, so assert the Worker's 403 response through the
      // HTTP handler and separately assert the live upgrade is rejected.
      const blockedUpgrade = await fetch(wsPath, {
        headers: { Origin: disallowedOrigin, Upgrade: "websocket" },
      });
      assert.equal(blockedUpgrade.status, 403);
      assert.equal(
        blockedUpgrade.headers.get("access-control-allow-origin"),
        null
      );
      const blockedUpgradeBody = await readJson<{
        code: string;
        message: string;
      }>(blockedUpgrade);
      assert.equal(blockedUpgradeBody.code, "ORIGIN_NOT_ALLOWED");
      assert.equal(typeof blockedUpgradeBody.message, "string");
      await expectWebSocketRejected(port, wsRoom, disallowedOrigin);
      await expectWebSocketRejected(port, wsRoom, "null");
      const sameOriginSocket = track(await connect(port, wsRoom, sameOrigin));
      const sameOriginSnapshot = await requestSetup(sameOriginSocket);
      assert.deepEqual(sameOriginSnapshot.data, []);
      sameOriginSocket.close();
      const noOriginSocket = track(await connect(port, wsRoom));
      const noOriginSnapshot = await requestSetup(noOriginSocket);
      assert.deepEqual(noOriginSnapshot.data, []);
      noOriginSocket.close();

      const longRoom = "a".repeat(PROTOCOL_LIMITS.maxIdLength + 1);
      const badAuth = await fetch(`${base}/api/rooms/${longRoom}/auth`);
      assert.equal(badAuth.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badAuth)).code,
        "INVALID_ROOM_ID"
      );
      const badFile = await fetch(
        `${base}/api/rooms/${longRoom}/files/file-1`
      );
      assert.equal(badFile.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badFile)).code,
        "INVALID_ROOM_ID"
      );

      const room = uniqueRoom("http-health");
      const unprotected = await getAuth(room);
      assert.equal(unprotected.status, 200);
      assert.deepEqual(await readJson(unprotected), { protected: false });
      const deleted = await deleteAuth(room);
      assert.equal(deleted.status, 200);
      assert.deepEqual(await readJson(deleted), {
        protected: false,
        authVersion: 0,
      });
    },
  },
  {
    name: "file upload, download, HEAD, headers, validation errors, and upload rate limit",
    run: async () => {
      const room = uniqueRoom("files");
      const bytes = sampleBytes(3, 48);
      const created = 1700000000123;

      const uploaded = await uploadFile(room, "upload-main", bytes, {
        mimeType: "image/png",
        created,
        version: 1,
      });
      assert.equal(uploaded.status, 201);
      const uploadBody = await readJson<{ fileRef: StoredFileRef }>(uploaded);
      assert.equal(uploadBody.fileRef.id, "upload-main");
      assert.equal(uploadBody.fileRef.mimeType, "image/png");
      assert.equal(uploadBody.fileRef.created, created);
      assert.equal(uploadBody.fileRef.version, 1);
      assert.equal(uploadBody.fileRef.size, bytes.length);
      assert.equal(uploadBody.fileRef.storage, "r2");

      const download = await fetchFile(room, "upload-main");
      assert.equal(download.status, 200);
      const downloadBytes = new Uint8Array(await download.arrayBuffer());
      assert.deepEqual(downloadBytes, bytes);
      assert.equal(download.headers.get("content-type"), "image/png");
      assert.equal(
        download.headers.get("content-length"),
        String(bytes.length)
      );
      assert.ok(download.headers.get("etag"));
      assert.equal(
        download.headers.get("cache-control"),
        "private, max-age=3600"
      );
      assert.equal(
        download.headers.get("x-content-type-options"),
        "nosniff"
      );
      assert.equal(
        download.headers.get("content-security-policy"),
        "default-src 'none'; sandbox"
      );
      assert.equal(
        download.headers.get("content-disposition"),
        "attachment"
      );

      const head = await fetchFile(room, "upload-main", "HEAD");
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");
      assert.equal(head.headers.get("content-type"), "image/png");
      assert.equal(head.headers.get("content-length"), String(bytes.length));
      assert.equal(head.headers.get("etag"), download.headers.get("etag"));
      assert.equal(
        head.headers.get("x-content-type-options"),
        "nosniff"
      );

      const missing = await fetchFile(room, "missing-file");
      assert.equal(missing.status, 404);
      assert.equal(
        (await readJson<{ code: string }>(missing)).code,
        "FILE_NOT_FOUND"
      );
      const missingHead = await fetchFile(room, "missing-file", "HEAD");
      assert.equal(missingHead.status, 404);

      const badFileId = await fetchFile(room, "bad id");
      assert.equal(badFileId.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badFileId)).code,
        "INVALID_FILE_ID"
      );

      const badMime = await uploadFile(room, "bad-mime", bytes, {
        mimeType: "text/plain",
      });
      assert.equal(badMime.status, 415);
      assert.equal(
        (await readJson<{ code: string }>(badMime)).code,
        "UNSUPPORTED_MEDIA_TYPE"
      );

      const emptyLength = await uploadFile(room, "empty-file", new Uint8Array(0));
      assert.equal(emptyLength.status, 411);
      assert.equal(
        (await readJson<{ code: string }>(emptyLength)).code,
        "LENGTH_REQUIRED"
      );

      const missingLength = await fetch(roomFileUrl(room, "missing-length"), {
        method: "PUT",
        headers: {
          "Content-Type": "image/png",
          "X-File-Created": String(created),
        },
      });
      assert.equal(missingLength.status, 411);
      assert.equal(
        (await readJson<{ code: string }>(missingLength)).code,
        "LENGTH_REQUIRED"
      );

      const missingCreated = await uploadFile(room, "no-created", bytes, {
        created: null,
      });
      assert.equal(missingCreated.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(missingCreated)).code,
        "INVALID_FILE_METADATA"
      );
      const badVersion = await uploadFile(room, "bad-version", bytes, {
        version: "not-a-number",
      });
      assert.equal(badVersion.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badVersion)).code,
        "INVALID_FILE_METADATA"
      );

      const tooLarge = await uploadFile(
        room,
        "too-large",
        new Uint8Array(MAX_UPLOAD_FILE_BYTES + 1)
      );
      assert.equal(tooLarge.status, 413);
      assert.equal(
        (await readJson<{ code: string }>(tooLarge)).code,
        "FILE_TOO_LARGE"
      );

      const bytesV2 = sampleBytes(9, 64);
      const overwrite = await uploadFile(room, "upload-main", bytesV2, {
        mimeType: "image/png",
        created: created + 1,
        version: 2,
      });
      assert.equal(overwrite.status, 201);
      const overwriteBody = await readJson<{ fileRef: StoredFileRef }>(
        overwrite
      );
      assert.equal(overwriteBody.fileRef.version, 2);
      assert.equal(overwriteBody.fileRef.size, bytesV2.length);
      const downloadV2 = await fetchFile(room, "upload-main");
      assert.equal(downloadV2.status, 200);
      assert.deepEqual(
        new Uint8Array(await downloadV2.arrayBuffer()),
        bytesV2
      );

      const rateRoom = uniqueRoom("upload-rate");
      for (let index = 0; index < 30; index += 1) {
        const response = await uploadFile(
          rateRoom,
          `rate-${index}`,
          sampleBytes(index, 4)
        );
        assert.equal(response.status, 201);
        await response.arrayBuffer();
      }
      const limited = await uploadFile(
        rateRoom,
        "rate-30",
        sampleBytes(1, 4)
      );
      assert.equal(limited.status, 429);
      const limitedBody = await readJson<{
        code: string;
        retryAfterSeconds: number;
      }>(limited);
      assert.equal(limitedBody.code, "RATE_LIMITED");
      assert.ok(limitedBody.retryAfterSeconds >= 1);
      assert.equal(
        limited.headers.get("retry-after"),
        String(limitedBody.retryAfterSeconds)
      );
    },
  },
  {
    name: "fileRefs announce, validate, merge, broadcast, late join, and reject invalid refs",
    run: async () => {
      const room = uniqueRoom("file-refs");
      const bytes = sampleBytes(21, 36);
      const upload = await uploadFile(room, "img-ref-1", bytes, {
        mimeType: "image/png",
        created: 1700000000200,
        version: 1,
      });
      assert.equal(upload.status, 201);
      const ref = (await readJson<{ fileRef: StoredFileRef }>(upload)).fileRef;

      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const imageElement = {
        ...makeElement("ref-image", { version: 1, versionNonce: 22 }),
        type: "image",
        fileId: "img-ref-1",
      };
      a.sendJson({
        type: "elementChange",
        data: [imageElement],
        fileRefs: { [ref.id]: ref },
      });
      const isRefBroadcast = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.some((element) => element.id === "ref-image") &&
        message.fileRefs?.["img-ref-1"]?.version === 1;
      const [aBroadcast, bBroadcast] = await Promise.all([
        a.nextMessage(isRefBroadcast),
        b.nextMessage(isRefBroadcast),
      ]);
      assert.equal(aBroadcast.type, "elementChange");
      assert.equal(bBroadcast.type, "elementChange");
      if (aBroadcast.type !== "elementChange" || bBroadcast.type !== "elementChange") {
        throw new Error("Expected elementChange broadcast");
      }
      assert.deepEqual(aBroadcast.fileRefs, { [ref.id]: ref });
      assert.deepEqual(aBroadcast.files, {});
      assert.deepEqual(aBroadcast.auth, {
        protected: false,
        role: "editor",
      });
      assert.equal(aBroadcast.revision, 1);
      assert.equal(bBroadcast.revision, 1);

      const c = track(await connect(port, room));
      const cSnapshot = await requestSetup(c);
      assert.equal(cSnapshot.revision, 1);
      assert.deepEqual(cSnapshot.fileRefs, { [ref.id]: ref });
      assert.ok(cSnapshot.data.some((element) => element.id === "ref-image"));

      const missingRef = { ...ref, id: "missing-ref" };
      a.sendJson({
        type: "elementChange",
        data: [makeElement("should-not-apply")],
        fileRefs: { "missing-ref": missingRef },
      });
      await expectErrorCode(a, "INVALID_FILE_REF");
      await b.expectNoMessage();

      a.sendJson({
        type: "elementChange",
        data: [makeElement("bad-size-el")],
        fileRefs: { [ref.id]: { ...ref, size: ref.size + 1 } },
      });
      await expectErrorCode(a, "INVALID_FILE_REF");
      await b.expectNoMessage();

      a.sendJson({
        type: "elementChange",
        data: [makeElement("bad-mime-el")],
        fileRefs: { [ref.id]: { ...ref, mimeType: "image/jpeg" } },
      });
      await expectErrorCode(a, "INVALID_FILE_REF");
      await b.expectNoMessage();

      a.sendJson({
        type: "elementChange",
        data: [makeElement("overlap-el")],
        files: { [ref.id]: makeFile(ref.id) },
        fileRefs: { [ref.id]: ref },
      });
      await expectErrorCode(a, "INVALID_PAYLOAD");
      await b.expectNoMessage();

      const d = track(await connect(port, room));
      const dSnapshot = await requestSetup(d);
      assert.equal(dSnapshot.revision, 1);
      assert.deepEqual(dSnapshot.fileRefs, { [ref.id]: ref });
      assert.ok(
        !dSnapshot.data.some(
          (element) =>
            element.id === "should-not-apply" ||
            element.id === "bad-size-el" ||
            element.id === "bad-mime-el" ||
            element.id === "overlap-el"
        )
      );

      const bytesV2 = sampleBytes(77, 52);
      const uploadV2 = await uploadFile(room, "img-ref-1", bytesV2, {
        mimeType: "image/png",
        created: 1700000000999,
        version: 2,
      });
      assert.equal(uploadV2.status, 201);
      const refV2 = (await readJson<{ fileRef: StoredFileRef }>(uploadV2))
        .fileRef;
      a.sendJson({
        type: "elementChange",
        data: [],
        fileRefs: { [refV2.id]: refV2 },
      });
      const [mergedA, mergedB] = await Promise.all([
        a.nextMessage(
          (message) =>
            message.type === "elementChange" &&
            message.fileRefs?.["img-ref-1"]?.version === 2
        ),
        b.nextMessage(
          (message) =>
            message.type === "elementChange" &&
            message.fileRefs?.["img-ref-1"]?.version === 2
        ),
      ]);
      assert.equal(mergedA.type, "elementChange");
      assert.equal(mergedB.type, "elementChange");
      if (mergedA.type === "elementChange") {
        assert.equal(mergedA.revision, 2);
        assert.equal(mergedA.fileRefs?.["img-ref-1"]?.size, bytesV2.length);
      }
      const late = track(await connect(port, room));
      const lateSnapshot = await requestSetup(late);
      assert.equal(lateSnapshot.revision, 2);
      assert.equal(lateSnapshot.fileRefs?.["img-ref-1"]?.version, 2);
      const downloadV2 = await fetchFile(room, "img-ref-1");
      assert.equal(downloadV2.status, 200);
      assert.deepEqual(
        new Uint8Array(await downloadV2.arrayBuffer()),
        bytesV2
      );
    },
  },
  {
    name: "auth set/change/remove, WS auth roles, READ_ONLY enforcement, and protected file auth",
    run: async () => {
      const room = uniqueRoom("auth-flow");
      const a = track(await connect(port, room));
      const initial = await requestSetup(a);
      assert.deepEqual(initial.auth, { protected: false, role: "editor" });

      for (const bad of ["short", "        ", "good-pass\nword", "a".repeat(129)]) {
        const response = await setAuth(room, bad);
        assert.equal(response.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(response)).code,
          "INVALID_PASSPHRASE"
        );
      }
      const badType = await fetch(roomAuthUrl(room), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: 123 }),
      });
      assert.equal(badType.status, 400);
      const badJson = await fetch(roomAuthUrl(room), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: "{not-json",
      });
      assert.equal(badJson.status, 400);
      const stillOpen = await getAuth(room);
      assert.deepEqual(await readJson(stillOpen), { protected: false });

      const token1 = "correct horse battery";
      const setResponse = await setAuth(room, `  ${token1}  `);
      assert.equal(setResponse.status, 200);
      assert.deepEqual(await readJson(setResponse), {
        protected: true,
        authVersion: 1,
      });
      await nextAuthState(a, { protected: true, role: "viewer" });
      const protectedGet = await getAuth(room);
      assert.deepEqual(await readJson(protectedGet), { protected: true });

      a.sendJson({
        type: "elementChange",
        data: [makeElement("viewer-blocked")],
      });
      const readOnly = await expectErrorCode(a, "READ_ONLY");
      assert.equal(
        readOnly.message,
        "Editing requires the room passphrase"
      );

      const b = track(await connect(port, room));
      const bSnapshot = await requestSetup(b);
      assert.deepEqual(bSnapshot.auth, { protected: true, role: "viewer" });
      assert.deepEqual(bSnapshot.data, []);

      a.sendJson({
        type: "elementChange",
        data: [makeElement("viewer-blocked-2")],
      });
      await expectErrorCode(a, "READ_ONLY");
      await b.expectNoMessage();

      a.sendJson({
        type: "pointer",
        data: { userId: "viewer-a", x: 3, y: 4 },
      });
      const relayed = await b.nextMessage(
        (message) => message.type === "pointer"
      );
      assert.equal(relayed.type, "pointer");
      await a.expectNoMessage();

      b.sendJson({ type: "auth", token: "wrong passphrase" });
      await expectErrorCode(b, "INVALID_TOKEN");
      const afterWrong = await requestSetup(b);
      assert.deepEqual(afterWrong.auth, {
        protected: true,
        role: "viewer",
      });
      b.sendJson({ type: "auth", token: "" });
      await expectErrorCode(b, "INVALID_PASSPHRASE");
      b.sendJson({ type: "auth", token: "x".repeat(PASSPHRASE_MAX_LENGTH + 1) });
      await expectErrorCode(b, "INVALID_PASSPHRASE");

      b.sendJson({ type: "auth", token: token1 });
      await nextAuthState(b, { protected: true, role: "editor" });
      b.sendJson({
        type: "elementChange",
        data: [makeElement("editor-created", { version: 1, versionNonce: 5 })],
      });
      const createdPredicate = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.some((element) => element.id === "editor-created");
      const [aCreated, bCreated] = await Promise.all([
        a.nextMessage(createdPredicate),
        b.nextMessage(createdPredicate),
      ]);
      assert.equal(aCreated.type, "elementChange");
      assert.equal(bCreated.type, "elementChange");
      if (aCreated.type === "elementChange" && bCreated.type === "elementChange") {
        assert.deepEqual(aCreated.auth, {
          protected: true,
          role: "viewer",
        });
        assert.deepEqual(bCreated.auth, {
          protected: true,
          role: "editor",
        });
        assert.equal(aCreated.revision, 1);
        assert.equal(bCreated.revision, 1);
      }

      const noBearer = await setAuth(room, "second secret phrase");
      assert.equal(noBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noBearer)).code,
        "INVALID_TOKEN"
      );
      const wrongBearer = await setAuth(
        room,
        "second secret phrase",
        "wrong passphrase"
      );
      assert.equal(wrongBearer.status, 401);
      const token2 = "second secret phrase";
      const changed = await setAuth(room, token2, token1);
      assert.equal(changed.status, 200);
      assert.deepEqual(await readJson(changed), {
        protected: true,
        authVersion: 2,
      });
      await Promise.all([
        nextAuthState(a, { protected: true, role: "viewer" }),
        nextAuthState(b, { protected: true, role: "viewer" }),
      ]);

      b.sendJson({
        type: "elementChange",
        data: [makeElement("stale-editor-blocked")],
      });
      await expectErrorCode(b, "READ_ONLY");
      await a.expectNoMessage();

      b.sendJson({ type: "auth", token: token1 });
      await expectErrorCode(b, "INVALID_TOKEN");
      b.sendJson({ type: "auth", token: token2 });
      await nextAuthState(b, { protected: true, role: "editor" });

      const unauthorizedUpload = await uploadFile(
        room,
        "protected-file",
        sampleBytes(5, 16)
      );
      assert.equal(unauthorizedUpload.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(unauthorizedUpload)).code,
        "INVALID_TOKEN"
      );
      const protectedBytes = sampleBytes(6, 24);
      const authorizedUpload = await uploadFile(
        room,
        "protected-file",
        protectedBytes,
        { bearer: token2, created: 1700000000300, version: 1 }
      );
      assert.equal(authorizedUpload.status, 201);
      const openDownload = await fetchFile(room, "protected-file");
      assert.equal(openDownload.status, 200);
      assert.deepEqual(
        new Uint8Array(await openDownload.arrayBuffer()),
        protectedBytes
      );

      const deleteNoBearer = await deleteAuth(room);
      assert.equal(deleteNoBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(deleteNoBearer)).code,
        "INVALID_TOKEN"
      );
      const deleteWrong = await deleteAuth(room, "wrong passphrase");
      assert.equal(deleteWrong.status, 401);
      const removed = await deleteAuth(room, token2);
      assert.equal(removed.status, 200);
      assert.deepEqual(await readJson(removed), {
        protected: false,
        authVersion: 3,
      });
      await Promise.all([
        nextAuthState(a, { protected: false, role: "editor" }),
        nextAuthState(b, { protected: false, role: "editor" }),
      ]);

      a.sendJson({
        type: "elementChange",
        data: [makeElement("after-remove")],
      });
      const afterRemovePredicate = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.some((element) => element.id === "after-remove");
      const [aAfter, bAfter] = await Promise.all([
        a.nextMessage(afterRemovePredicate),
        b.nextMessage(afterRemovePredicate),
      ]);
      assert.equal(aAfter.type, "elementChange");
      assert.equal(bAfter.type, "elementChange");
      if (aAfter.type === "elementChange") {
        assert.deepEqual(aAfter.auth, {
          protected: false,
          role: "editor",
        });
        assert.equal(aAfter.revision, 2);
      }

      const idempotent = await deleteAuth(room);
      assert.equal(idempotent.status, 200);
      assert.deepEqual(await readJson(idempotent), {
        protected: false,
        authVersion: 3,
      });
      const finalGet = await getAuth(room);
      assert.deepEqual(await readJson(finalGet), { protected: false });
    },
  },
  {
    name: "auth attempts throttle per socket, per IP, and for HTTP bearer with Retry-After",
    run: async () => {
      const room = uniqueRoom("auth-throttle");
      const token = "throttle passphrase";
      const protect = await setAuth(room, token);
      assert.equal(protect.status, 200);

      const s1 = track(await connect(port, room));
      for (let index = 0; index < 5; index += 1) {
        s1.sendJson({ type: "auth", token: "wrong passphrase" });
        await expectErrorCode(s1, "INVALID_TOKEN");
      }
      s1.sendJson({ type: "auth", token });
      const socketThrottled = await expectErrorCode(s1, "RATE_LIMITED");
      assert.ok(
        typeof socketThrottled.retryAfterMs === "number" &&
          socketThrottled.retryAfterMs > 0
      );

      const s2 = track(await connect(port, room));
      for (let index = 0; index < 5; index += 1) {
        s2.sendJson({ type: "auth", token: "wrong passphrase" });
        await expectErrorCode(s2, "INVALID_TOKEN");
      }
      const s3 = track(await connect(port, room));
      s3.sendJson({ type: "auth", token });
      const ipThrottled = await expectErrorCode(s3, "RATE_LIMITED");
      assert.ok(
        typeof ipThrottled.retryAfterMs === "number" &&
          ipThrottled.retryAfterMs > 0
      );

      const httpThrottled = await setAuth(room, "new throttle pass", token);
      assert.equal(httpThrottled.status, 429);
      const throttledBody = await readJson<{
        code: string;
        retryAfterSeconds: number;
      }>(httpThrottled);
      assert.equal(throttledBody.code, "RATE_LIMITED");
      assert.ok(throttledBody.retryAfterSeconds >= 1);
      assert.equal(
        httpThrottled.headers.get("retry-after"),
        String(throttledBody.retryAfterSeconds)
      );

      const room2 = uniqueRoom("http-auth-throttle");
      const protect2 = await setAuth(room2, "http throttle pass");
      assert.equal(protect2.status, 200);
      for (let index = 0; index < 10; index += 1) {
        const failed = await setAuth(
          room2,
          "new pass phrase",
          "wrong passphrase"
        );
        assert.equal(failed.status, 401);
        assert.equal(
          (await readJson<{ code: string }>(failed)).code,
          "INVALID_TOKEN"
        );
      }
      const blocked = await setAuth(
        room2,
        "another pass phrase",
        "http throttle pass"
      );
      assert.equal(blocked.status, 429);
      const blockedBody = await readJson<{
        code: string;
        retryAfterSeconds: number;
      }>(blocked);
      assert.equal(blockedBody.code, "RATE_LIMITED");
      assert.ok(blockedBody.retryAfterSeconds >= 1);
      assert.equal(
        blocked.headers.get("retry-after"),
        String(blockedBody.retryAfterSeconds)
      );
    },
  },
  {
    name: "room meta GET/PUT, broadcasts, validation, auth, method handling, and rate limit",
    run: async () => {
      const room = uniqueRoom("meta");
      const url = roomMetaUrl(room);

      const expectMeta = async (socket: TestSocket): Promise<MetaMessage> => {
        const message = await socket.nextMessage(
          (candidate) => candidate.type === "meta"
        );
        assert.equal(message.type, "meta");
        return message as MetaMessage;
      };

      const empty = await getMeta(room);
      assert.equal(empty.status, 200);
      assert.match(
        empty.headers.get("content-type") ?? "",
        /application\/json/
      );
      assert.equal(empty.headers.get("access-control-allow-origin"), null);
      assert.deepEqual(await readJson(empty), { name: null, updatedAt: null });

      const origin = baseUrl();
      const preflight = await fetch(url, {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": "PUT" },
      });
      assert.equal(preflight.status, 204);
      assert.equal(
        preflight.headers.get("access-control-allow-origin"),
        origin
      );
      const disallowedPreflight = await fetch(url, {
        method: "OPTIONS",
        headers: {
          Origin: "https://meta-client.example",
          "Access-Control-Request-Method": "PUT",
        },
      });
      assert.equal(disallowedPreflight.status, 403);
      assert.equal(
        disallowedPreflight.headers.get("access-control-allow-origin"),
        null
      );

      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const put = await setMeta(room, "  Team Board  ");
      assert.equal(put.status, 200);
      assert.equal(put.headers.get("access-control-allow-origin"), null);
      const putBody = await readJson<{
        name: string | null;
        updatedAt: number | null;
      }>(put);
      assert.equal(putBody.name, "Team Board");
      assert.equal(typeof putBody.updatedAt, "number");

      const [broadcastA, broadcastB] = await Promise.all([
        expectMeta(a),
        expectMeta(b),
      ]);
      assert.deepEqual(broadcastA, {
        type: "meta",
        name: "Team Board",
        updatedAt: putBody.updatedAt,
      });
      assert.deepEqual(broadcastB, broadcastA);

      const fetched = await getMeta(room);
      assert.equal(fetched.status, 200);
      assert.deepEqual(await readJson(fetched), putBody);

      const idempotent = await setMeta(room, "Team Board");
      assert.equal(idempotent.status, 200);
      assert.deepEqual(await readJson(idempotent), putBody);
      await a.expectNoMessage((message) => message.type === "meta");

      for (const invalidName of [
        "a".repeat(MAX_ROOM_NAME_LENGTH + 1),
        "bad\nname",
        "bad\u0000name",
        "del\u007fname",
      ]) {
        const response = await setMeta(room, invalidName);
        assert.equal(response.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(response)).code,
          "INVALID_ROOM_NAME"
        );
      }

      const badShape = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "No name" }),
      });
      assert.equal(badShape.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badShape)).code,
        "INVALID_BODY"
      );

      const badJson = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: "{not-json",
      });
      assert.equal(badJson.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badJson)).code,
        "INVALID_BODY"
      );

      const tooLarge = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "x".repeat(4 * 1024) }),
      });
      assert.equal(tooLarge.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(tooLarge)).code,
        "INVALID_BODY"
      );

      const unchanged = await getMeta(room);
      assert.deepEqual(await readJson(unchanged), putBody);

      const renamed = await setMeta(room, "Renamed Board");
      assert.equal(renamed.status, 200);
      const renamedBody = await readJson<{
        name: string | null;
        updatedAt: number | null;
      }>(renamed);
      assert.equal(renamedBody.name, "Renamed Board");
      assert.equal(typeof renamedBody.updatedAt, "number");
      const [renamedA, renamedB] = await Promise.all([
        expectMeta(a),
        expectMeta(b),
      ]);
      assert.equal(renamedA.name, "Renamed Board");
      assert.equal(renamedA.updatedAt, renamedBody.updatedAt);
      assert.deepEqual(renamedB, renamedA);

      const cleared = await setMeta(room, null);
      assert.equal(cleared.status, 200);
      const clearedBody = await readJson<{
        name: string | null;
        updatedAt: number | null;
      }>(cleared);
      assert.equal(clearedBody.name, null);
      assert.equal(typeof clearedBody.updatedAt, "number");
      const [clearedA, clearedB] = await Promise.all([
        expectMeta(a),
        expectMeta(b),
      ]);
      assert.equal(clearedA.name, null);
      assert.equal(clearedA.updatedAt, clearedBody.updatedAt);
      assert.deepEqual(clearedB, clearedA);

      const afterClear = await getMeta(room);
      assert.deepEqual(await readJson(afterClear), clearedBody);

      const whitespaceOnly = await setMeta(room, "   ");
      assert.equal(whitespaceOnly.status, 200);
      assert.equal(
        (await readJson<{ name: string | null }>(whitespaceOnly)).name,
        null
      );

      const deletedMethod = await fetch(url, { method: "DELETE" });
      assert.equal(deletedMethod.status, 405);
      assert.equal(deletedMethod.headers.get("allow"), "GET, PUT");
      assert.equal(
        (await readJson<{ code: string }>(deletedMethod)).code,
        "METHOD_NOT_ALLOWED"
      );

      const longRoom = "a".repeat(PROTOCOL_LIMITS.maxIdLength + 1);
      const badRoom = await fetch(`${baseUrl()}/api/rooms/${longRoom}/meta`);
      assert.equal(badRoom.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badRoom)).code,
        "INVALID_ROOM_ID"
      );

      const protectedRoom = uniqueRoom("meta-protected");
      const token = "meta protected passphrase";
      const protect = await setAuth(protectedRoom, token);
      assert.equal(protect.status, 200);
      const viewer = track(await connect(port, protectedRoom));
      await requestSetup(viewer);

      const protectedGet = await getMeta(protectedRoom);
      assert.equal(protectedGet.status, 200);
      assert.deepEqual(await readJson(protectedGet), {
        name: null,
        updatedAt: null,
      });

      const noBearer = await setMeta(protectedRoom, "Blocked name");
      assert.equal(noBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noBearer)).code,
        "INVALID_TOKEN"
      );

      const wrongBearer = await setMeta(
        protectedRoom,
        "Wrong bearer name",
        "wrong passphrase"
      );
      assert.equal(wrongBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(wrongBearer)).code,
        "INVALID_TOKEN"
      );

      const authorized = await setMeta(protectedRoom, "Secret board", token);
      assert.equal(authorized.status, 200);
      const authorizedBody = await readJson<{
        name: string | null;
        updatedAt: number | null;
      }>(authorized);
      assert.equal(authorizedBody.name, "Secret board");
      assert.equal(typeof authorizedBody.updatedAt, "number");
      const protectedBroadcast = await expectMeta(viewer);
      assert.equal(protectedBroadcast.name, "Secret board");
      assert.equal(protectedBroadcast.updatedAt, authorizedBody.updatedAt);

      const limitedRoom = uniqueRoom("meta-limit");
      for (let index = 0; index < 30; index += 1) {
        const response = await setMeta(limitedRoom, "Same board");
        assert.equal(response.status, 200);
        await response.arrayBuffer();
      }
      const limited = await setMeta(limitedRoom, "Same board");
      assert.equal(limited.status, 429);
      const limitedBody = await readJson<{
        code: string;
        retryAfterSeconds: number;
      }>(limited);
      assert.equal(limitedBody.code, "RATE_LIMITED");
      assert.ok(limitedBody.retryAfterSeconds >= 1);
      assert.equal(
        limited.headers.get("retry-after"),
        String(limitedBody.retryAfterSeconds)
      );
    },
  },
  {
    name: "WS burst hits RATE_LIMITED with retryAfterMs and recovers after refill",
    run: async () => {
      const room = uniqueRoom("ws-rate");
      const socket = track(await connect(port, room));
      const pointerFrame = {
        type: "pointer",
        data: { userId: "burst-user", x: 1, y: 2 },
      };
      // Send faster than the bucket refill rate until limited, then stop.
      // A fixed frame count is timing-dependent on slower CI runners because
      // tokens refill while the burst is being processed.
      let stopSending = false;
      const sender = (async () => {
        while (!stopSending) {
          for (let index = 0; index < 100; index += 1) {
            socket.sendJson(pointerFrame);
          }
          await sleep(5);
        }
      })();
      let limited: ErrorMessage;
      try {
        limited = await expectErrorCode(socket, "RATE_LIMITED");
      } finally {
        stopSending = true;
        await sender;
      }
      assert.ok(typeof limited.retryAfterMs === "number");
      assert.ok(limited.retryAfterMs > 0);
      // Frames already queued in the socket keep draining the bucket after the
      // sender stops (a large backlog on slow CI), so a single setup can still
      // be rate limited. Retry until the bucket refills and setup succeeds.
      const deadline = Date.now() + 15_000;
      let snapshot: ElementChangeMessage | null = null;
      while (!snapshot) {
        assert.ok(Date.now() < deadline, "setup stayed rate limited");
        await sleep(Math.max(150, limited.retryAfterMs));
        socket.sendRaw("setup");
        try {
          snapshot = (await socket.nextMessage(
            (candidate) => candidate.type === "elementChange",
            1500
          )) as ElementChangeMessage;
        } catch {
          // Setup was dropped as RATE_LIMITED; wait for more refill.
        }
      }
      assert.equal(snapshot.revision, 0);
      assert.deepEqual(snapshot.data, []);
    },
  },
  {
    name: "connection cap rejects the 51st socket and recovers after sockets close",
    run: async () => {
      const room = uniqueRoom("conn-cap");
      const opened = await Promise.all(
        Array.from({ length: MAX_CONNECTIONS_PER_ROOM }, async () =>
          track(await connect(port, room))
        )
      );
      assert.equal(opened.length, MAX_CONNECTIONS_PER_ROOM);

      const rejected = await new Promise<boolean>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${port}/api/ws/${encodeURIComponent(room)}`
        );
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error("Timed out waiting for ROOM_FULL rejection"));
        }, 5000);
        ws.addEventListener(
          "open",
          () => {
            clearTimeout(timer);
            ws.close();
            reject(new Error("51st WebSocket unexpectedly opened"));
          },
          { once: true }
        );
        ws.addEventListener(
          "error",
          () => {
            clearTimeout(timer);
            resolve(true);
          },
          { once: true }
        );
      });
      assert.equal(rejected, true);

      for (const socket of opened) {
        socket.close();
      }
      await sleep(800);
      const fresh = track(await connect(port, room));
      const snapshot = await requestSetup(fresh);
      assert.deepEqual(snapshot.data, []);
    },
  },
  {
    name: "auth, meta, and fileRefs persist across restart while files remain downloadable",
    run: async () => {
      const room = uniqueRoom("persist-sec");
      const token = "persisted room passphrase";
      const bytes = sampleBytes(42, 40);
      const upload = await uploadFile(room, "persist-ref", bytes, {
        created: 1700000000400,
        version: 1,
      });
      assert.equal(upload.status, 201);
      const ref = (await readJson<{ fileRef: StoredFileRef }>(upload)).fileRef;

      const a = track(await connect(port, room));
      await requestSetup(a);
      a.sendJson({
        type: "elementChange",
        data: [makeElement("persist-el")],
        fileRefs: { [ref.id]: ref },
      });
      const initialBroadcast = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          elementIds(message).join(",") === "persist-el"
      );
      assert.equal(initialBroadcast.type, "elementChange");
      if (initialBroadcast.type === "elementChange") {
        assert.equal(initialBroadcast.revision, 1);
        assert.deepEqual(initialBroadcast.fileRefs, { [ref.id]: ref });
      }
      const metaBeforeProtect = await setMeta(room, "Persisted board");
      assert.equal(metaBeforeProtect.status, 200);
      const metaBeforeRestart = await readJson<{
        name: string | null;
        updatedAt: number | null;
      }>(metaBeforeProtect);
      assert.equal(metaBeforeRestart.name, "Persisted board");
      assert.equal(typeof metaBeforeRestart.updatedAt, "number");

      const protect = await setAuth(room, token);
      assert.equal(protect.status, 200);
      await nextAuthState(a, { protected: true, role: "viewer" });

      await restartServer();

      const authAfterRestart = await getAuth(room);
      assert.equal(authAfterRestart.status, 200);
      assert.deepEqual(await readJson(authAfterRestart), { protected: true });
      const metaAfterRestart = await getMeta(room);
      assert.equal(metaAfterRestart.status, 200);
      assert.deepEqual(await readJson(metaAfterRestart), metaBeforeRestart);
      const fileAfterRestart = await fetchFile(room, "persist-ref");
      assert.equal(fileAfterRestart.status, 200);
      assert.deepEqual(
        new Uint8Array(await fileAfterRestart.arrayBuffer()),
        bytes
      );

      const b = track(await connect(port, room));
      const snapshot = await requestSetup(b);
      assert.equal(snapshot.revision, 1);
      assert.deepEqual(elementIds(snapshot), ["persist-el"]);
      assert.deepEqual(snapshot.fileRefs, { [ref.id]: ref });
      assert.deepEqual(snapshot.auth, {
        protected: true,
        role: "viewer",
      });

      b.sendJson({
        type: "elementChange",
        data: [makeElement("viewer-after-restart")],
      });
      await expectErrorCode(b, "READ_ONLY");
      b.sendJson({ type: "auth", token });
      await nextAuthState(b, { protected: true, role: "editor" });
      b.sendJson({
        type: "elementChange",
        data: [makeElement("editor-after-restart")],
      });
      const afterRestartBroadcast = await b.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some(
            (element) => element.id === "editor-after-restart"
          )
      );
      assert.equal(afterRestartBroadcast.type, "elementChange");
      if (afterRestartBroadcast.type === "elementChange") {
        assert.equal(afterRestartBroadcast.revision, 2);
        assert.deepEqual(afterRestartBroadcast.auth, {
          protected: true,
          role: "editor",
        });
      }
    },
  },
  {
    name: "scene size cap rejects growth with SCENE_TOO_LARGE and accepts a later shrink",
    run: async () => {
      const room = uniqueRoom("scene-cap");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const bigElementId = "cap-big-note";
      const bigElement = {
        ...makeElement(bigElementId),
        payload: "B".repeat(100 * 1024),
      };
      a.sendJson({ type: "elementChange", data: [bigElement] });
      const initial = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === bigElementId)
      );
      assert.ok(initial.type === "elementChange");
      let lastRevision = initial.revision;
      await b.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === bigElementId)
      );

      const largePrefix = "data:image/png;base64,";
      const largeFileChars = 160 * 1024;
      const largeDataUrl = `${largePrefix}${"A".repeat(
        largeFileChars - largePrefix.length
      )}`;
      const makeLargeFile = (id: string) => ({
        id,
        mimeType: "image/png",
        dataURL: largeDataUrl,
        created: 1700000000000,
      });

      const acceptedFileIds: string[] = [];
      let rejectedFileId: string | null = null;
      for (let index = 0; index < 10; index += 1) {
        const fileId = `cap-file-${index}`;
        a.sendJson({
          type: "elementChange",
          data: [],
          files: { [fileId]: makeLargeFile(fileId) },
        });
        const response = await a.nextMessage(
          (message) =>
            message.type === "error" ||
            (message.type === "elementChange" &&
              message.files !== undefined &&
              fileId in message.files),
          10000
        );
        if (response.type === "error") {
          assert.equal(
            response.code,
            "SCENE_TOO_LARGE",
            `unexpected error: ${response.message}`
          );
          rejectedFileId = fileId;
          break;
        }
        assert.ok(response.type === "elementChange");
        lastRevision = response.revision;
        acceptedFileIds.push(fileId);
        const peerBroadcast = await b.nextMessage(
          (message) =>
            message.type === "elementChange" &&
            message.files !== undefined &&
            fileId in message.files
        );
        assert.equal(peerBroadcast.type, "elementChange");
      }

      assert.ok(acceptedFileIds.length >= 2);
      assert.ok(rejectedFileId !== null);
      assert.ok(
        acceptedFileIds.length * largeFileChars < TEST_SCENE_CAP_BYTES
      );

      // The rejected growth is sender-only: no broadcast reaches peers.
      await b.expectNoMessage(
        (message) => message.type === "elementChange",
        300
      );

      // Canonical state did not advance on rejection.
      const c = track(await connect(port, room));
      const snapshot = await requestSetup(c);
      assert.equal(snapshot.revision, lastRevision);
      const snapshotFiles = snapshot.files ?? {};
      assert.equal(Object.keys(snapshotFiles).length, acceptedFileIds.length);
      assert.equal(snapshotFiles[rejectedFileId], undefined);

      // Deleting a large element shrinks the scene and is accepted again.
      a.sendJson({
        type: "elementChange",
        data: [
          makeElement(bigElementId, {
            version: 2,
            versionNonce: 1,
            isDeleted: true,
          }),
        ],
      });
      const deleted = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some(
            (element) => element.id === bigElementId && element.isDeleted
          )
      );
      assert.ok(deleted.type === "elementChange");
      const deletedElement = deleted.data.find(
        (element) => element.id === bigElementId
      );
      assert.ok(deletedElement !== undefined);
      assert.equal(
        (deletedElement as { payload?: unknown }).payload,
        undefined
      );
      await b.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some(
            (element) => element.id === bigElementId && element.isDeleted
          )
      );

      // Replacing a large inline file with a smaller version also shrinks and
      // is accepted, while no SCENE_TOO_LARGE error is emitted.
      const shrunkId = acceptedFileIds[0];
      const shrunkDataUrl = "data:image/png;base64,AA==";
      a.sendJson({
        type: "elementChange",
        data: [],
        files: {
          [shrunkId]: {
            id: shrunkId,
            mimeType: "image/png",
            dataURL: shrunkDataUrl,
            created: 1700000000000,
            version: 2,
          },
        },
      });
      const shrunk = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.files?.[shrunkId]?.dataURL === shrunkDataUrl
      );
      assert.ok(shrunk.type === "elementChange");
      assert.equal(shrunk.revision, lastRevision + 2);
      await b.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.files?.[shrunkId]?.dataURL === shrunkDataUrl
      );
      await a.expectNoMessage((message) => message.type === "error", 100);

      const output = server.output();
      assert.ok(
        output.includes('"event":"scene.too_large"'),
        "expected scene.too_large log entry"
      );
      assert.ok(output.includes(`"maxBytes":${TEST_SCENE_CAP_BYTES}`));
    },
  },
  {
    name: "scene size cap rejects an oversized image once and accepts its tombstone without files",
    run: async () => {
      const room = uniqueRoom("scene-cap-recovery");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const fillerId = "cap-recovery-filler";
      const filler = {
        ...makeElement(fillerId),
        payload: "F".repeat(180 * 1024),
      };
      a.sendJson({ type: "elementChange", data: [filler] });
      const fillerAccepted = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === fillerId)
      );
      assert.ok(fillerAccepted.type === "elementChange");
      await b.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === fillerId)
      );
      const revisionBefore = fillerAccepted.revision;

      const imageId = "cap-recovery-image";
      const fileId = "cap-recovery-file";
      const prefix = "data:image/png;base64,";
      const dataUrl = `${prefix}${"A".repeat(360 * 1024 - prefix.length)}`;
      const rejectedFile = {
        id: fileId,
        mimeType: "image/png",
        dataURL: dataUrl,
        created: 1700000000000,
      };
      const imageElement = {
        ...makeElement(imageId),
        type: "image",
        fileId,
      };
      const tooLargeBefore = (
        server.output().match(/"event":"scene\.too_large"/g) ?? []
      ).length;
      a.sendJson({
        type: "elementChange",
        data: [imageElement],
        files: { [fileId]: rejectedFile },
      });
      const rejected = await expectErrorCode(a, "SCENE_TOO_LARGE");
      assert.match(rejected.message, /maximum size/i);
      await b.expectNoMessage(
        (message) => message.type === "elementChange",
        300
      );
      await a.expectNoMessage(
        (message) => message.type === "error",
        150
      );
      await sleep(50);
      const tooLargeAfter = (
        server.output().match(/"event":"scene\.too_large"/g) ?? []
      ).length;
      assert.equal(
        tooLargeAfter - tooLargeBefore,
        1,
        "expected the oversized image change to be rejected exactly once"
      );

      // Real client sends a tombstone without the orphaned inline file.
      const tombstone = {
        ...imageElement,
        version: 2,
        versionNonce: 1,
        isDeleted: true,
      };
      a.sendJson({ type: "elementChange", data: [tombstone] });
      const deletedPredicate = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.some(
          (element) => element.id === imageId && element.isDeleted
        );
      const [aDeleted, bDeleted] = await Promise.all([
        a.nextMessage(deletedPredicate),
        b.nextMessage(deletedPredicate),
      ]);
      assert.ok(aDeleted.type === "elementChange");
      assert.ok(bDeleted.type === "elementChange");
      assert.equal(aDeleted.revision, revisionBefore + 1);
      assert.equal(aDeleted.files?.[fileId], undefined);
      assert.equal(bDeleted.files?.[fileId], undefined);

      // Later edits sync to the peer without a reload.
      const rectangleId = "cap-recovery-rect";
      a.sendJson({
        type: "elementChange",
        data: [makeElement(rectangleId)],
      });
      const rectangleBroadcast = await b.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === rectangleId)
      );
      assert.ok(rectangleBroadcast.type === "elementChange");
      assert.equal(rectangleBroadcast.revision, revisionBefore + 2);
      const tooLargeFinal = (
        server.output().match(/"event":"scene\.too_large"/g) ?? []
      ).length;
      assert.equal(tooLargeFinal - tooLargeBefore, 1);
    },
  },
  {
    name: "share link lifecycle: create/rotate/revoke, validation, auth, and open-room management",
    run: async () => {
      const room = uniqueRoom("links-lifecycle");
      const initialLinks = await getLinks(room);
      assert.equal(initialLinks.status, 200);
      assert.match(
        initialLinks.headers.get("content-type") ?? "",
        /application\/json/
      );
      assert.deepEqual(await readJson(initialLinks), {
        viewAccess: "public",
        links: {
          view: { active: false, createdAt: null },
          edit: { active: false, createdAt: null },
        },
      });

      const wrongCollectionMethod = await fetch(roomLinksUrl(room), {
        method: "POST",
      });
      assert.equal(wrongCollectionMethod.status, 405);
      assert.equal(wrongCollectionMethod.headers.get("allow"), "GET");
      assert.equal(
        (await readJson<{ code: string }>(wrongCollectionMethod)).code,
        "METHOD_NOT_ALLOWED"
      );

      const wrongKindMethod = await fetch(roomLinkKindUrl(room, "view"));
      assert.equal(wrongKindMethod.status, 405);
      assert.equal(wrongKindMethod.headers.get("allow"), "POST, DELETE");
      await wrongKindMethod.arrayBuffer();

      const wrongAccessMethod = await fetch(roomAccessUrl(room), {
        method: "POST",
      });
      assert.equal(wrongAccessMethod.status, 405);
      assert.equal(wrongAccessMethod.headers.get("allow"), "PUT");
      await wrongAccessMethod.arrayBuffer();

      for (const kind of ["owner", "VIEW", ""]) {
        if (kind === "") {
          continue;
        }
        const badKind = await createLink(room, kind);
        assert.equal(badKind.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(badKind)).code,
          "INVALID_LINK_KIND"
        );
      }

      const longRoom = "a".repeat(PROTOCOL_LIMITS.maxIdLength + 1);
      for (const url of [
        `${baseUrl()}/api/rooms/${longRoom}/links`,
        `${baseUrl()}/api/rooms/${longRoom}/links/view`,
        `${baseUrl()}/api/rooms/${longRoom}/access`,
      ]) {
        const badRoom = await fetch(url);
        assert.equal(badRoom.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(badRoom)).code,
          "INVALID_ROOM_ID"
        );
      }

      // Fully open room: anyone may create links without a bearer.
      const createdView = await createLink(room, "view");
      assert.equal(createdView.status, 200);
      const viewBody = await readJson<{
        kind: string;
        token: string;
        state: {
          viewAccess: string;
          links: {
            view: { active: boolean; createdAt: number | null };
            edit: { active: boolean; createdAt: number | null };
          };
        };
      }>(createdView);
      assert.equal(viewBody.kind, "view");
      assert.equal(viewBody.state.viewAccess, "public");
      assert.equal(viewBody.state.links.view.active, true);
      assert.equal(typeof viewBody.state.links.view.createdAt, "number");
      assert.equal(viewBody.state.links.edit.active, false);
      const viewToken1 = viewBody.token;
      assert.match(viewToken1, /^[A-Za-z0-9_-]{43}$/);

      const fetchedAfterView = await getLinks(room);
      assert.equal(fetchedAfterView.status, 200);
      const fetchedLinksText = await fetchedAfterView.text();
      assert.ok(!fetchedLinksText.includes(viewToken1));
      const fetchedLinks = JSON.parse(fetchedLinksText) as {
        viewAccess: string;
        links: {
          view: { active: boolean; createdAt: number | null };
          edit: { active: boolean; createdAt: number | null };
        };
      };
      assert.deepEqual(fetchedLinks, viewBody.state);

      const createdEdit = await createLink(room, "edit");
      assert.equal(createdEdit.status, 200);
      const editBody = await readJson<{
        kind: string;
        token: string;
        state: typeof viewBody.state;
      }>(createdEdit);
      assert.equal(editBody.kind, "edit");
      const editToken1 = editBody.token;
      assert.match(editToken1, /^[A-Za-z0-9_-]{43}$/);
      assert.notEqual(editToken1, viewToken1);
      assert.equal(editBody.state.links.edit.active, true);
      assert.equal(editBody.state.links.view.active, true);

      // Editing links now requires an editor credential.
      const noBearer = await createLink(room, "view");
      assert.equal(noBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noBearer)).code,
        "INVALID_TOKEN"
      );
      const wrongBearer = await createLink(room, "view", "wrong-edit-token");
      assert.equal(wrongBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(wrongBearer)).code,
        "INVALID_TOKEN"
      );

      // Rotate the view link with the edit token.
      const rotatedView = await createLink(room, "view", editToken1);
      assert.equal(rotatedView.status, 200);
      const rotatedViewBody = await readJson<{
        token: string;
        state: typeof viewBody.state;
      }>(rotatedView);
      assert.notEqual(rotatedViewBody.token, viewToken1);
      assert.match(rotatedViewBody.token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(rotatedViewBody.state.links.view.active, true);

      // Rotate the edit link; the previous edit token loses management access.
      const rotatedEdit = await createLink(room, "edit", editToken1);
      assert.equal(rotatedEdit.status, 200);
      const rotatedEditBody = await readJson<{
        token: string;
        state: typeof viewBody.state;
      }>(rotatedEdit);
      const editToken2 = rotatedEditBody.token;
      assert.notEqual(editToken2, editToken1);
      const staleEdit = await deleteLink(room, "view", editToken1);
      assert.equal(staleEdit.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(staleEdit)).code,
        "INVALID_TOKEN"
      );

      const deletedView = await deleteLink(room, "view", editToken2);
      assert.equal(deletedView.status, 200);
      const deletedViewState = await readJson<typeof viewBody.state>(deletedView);
      assert.equal(deletedViewState.links.view.active, false);
      assert.equal(deletedViewState.links.view.createdAt, null);
      assert.equal(deletedViewState.links.edit.active, true);
      const deletedAgain = await deleteLink(room, "view", editToken2);
      assert.equal(deletedAgain.status, 200);
      assert.deepEqual(await readJson(deletedAgain), deletedViewState);

      // Access switching with an edit token and validation failures.
      const noAccessBearer = await setViewAccess(room, "link");
      assert.equal(noAccessBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noAccessBearer)).code,
        "INVALID_TOKEN"
      );
      const badAccessValue = await setViewAccess(room, "private", editToken2);
      assert.equal(badAccessValue.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badAccessValue)).code,
        "INVALID_BODY"
      );
      const badAccessShape = await fetch(roomAccessUrl(room), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${editToken2}`,
        },
        body: JSON.stringify({ access: "link" }),
      });
      assert.equal(badAccessShape.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badAccessShape)).code,
        "INVALID_BODY"
      );
      const badAccessJson = await fetch(roomAccessUrl(room), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${editToken2}`,
        },
        body: "{not-json",
      });
      assert.equal(badAccessJson.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badAccessJson)).code,
        "INVALID_BODY"
      );
      const switchToLink = await setViewAccess(room, "link", editToken2);
      assert.equal(switchToLink.status, 200);
      const linkState = await readJson<typeof viewBody.state>(switchToLink);
      assert.equal(linkState.viewAccess, "link");
      assert.equal(linkState.links.edit.active, true);
      const switchBack = await setViewAccess(room, "public", editToken2);
      assert.equal(switchBack.status, 200);
      assert.equal(
        (await readJson<typeof viewBody.state>(switchBack)).viewAccess,
        "public"
      );

      // Protected room: creating/revoking links requires passphrase or edit token.
      const protectedRoom = uniqueRoom("links-protected");
      const passphrase = "links protected passphrase";
      const protect = await setAuth(protectedRoom, passphrase);
      assert.equal(protect.status, 200);
      const protectedNoBearer = await createLink(protectedRoom, "view");
      assert.equal(protectedNoBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(protectedNoBearer)).code,
        "INVALID_TOKEN"
      );
      const protectedCreate = await createLink(
        protectedRoom,
        "view",
        passphrase
      );
      assert.equal(protectedCreate.status, 200);
      const protectedViewToken = (
        await readJson<{ token: string }>(protectedCreate)
      ).token;
      const protectedEditCreate = await createLink(
        protectedRoom,
        "edit",
        passphrase
      );
      assert.equal(protectedEditCreate.status, 200);
      const protectedEditToken = (
        await readJson<{ token: string }>(protectedEditCreate)
      ).token;
      const protectedRevoke = await deleteLink(
        protectedRoom,
        "view",
        protectedEditToken
      );
      assert.equal(protectedRevoke.status, 200);
      assert.equal(
        (await readJson<typeof viewBody.state>(protectedRevoke)).links.view
          .active,
        false
      );
      assert.ok(protectedViewToken.length > 0);
    },
  },
  {
    name: "auth state exposes link grant and revocation falls back to public grant",
    run: async () => {
      const room = uniqueRoom("link-grant");
      const passphrase = "grant test passphrase";
      assert.equal((await setAuth(room, passphrase)).status, 200);
      const viewCreate = await createLink(room, "view", passphrase);
      assert.equal(viewCreate.status, 200);
      const viewToken = (await readJson<{ token: string }>(viewCreate)).token;

      const viewer = track(await connect(port, room));
      await requestSetup(viewer);
      viewer.sendJson({ type: "auth", linkToken: viewToken });
      const initialAuth = await nextAuthState(viewer, {
        protected: true,
        role: "viewer",
      });
      assert.equal(initialAuth.grant, "view-link");

      const revoked = await deleteLink(room, "view", passphrase);
      assert.equal(revoked.status, 200);
      const linksMessage = await nextLinks(viewer);
      assert.equal(linksMessage.links.view.active, false);
      const fallbackAuth = await nextAuthState(viewer, {
        protected: true,
        role: "viewer",
      });
      assert.equal(fallbackAuth.grant, "public");

      const snapshot = await requestSetup(viewer);
      assert.deepEqual(snapshot.auth, {
        protected: true,
        role: "viewer",
      });
    },
  },
  {
    name: "management auth requires an editor-resolving credential for auth and link endpoints",
    run: async () => {
      // (a) Unprotected link-only room: outsiders cannot set a passphrase;
      // a view token resolves to editor there and may manage/set auth.
      const openLinkRoom = uniqueRoom("management-open-link-only");
      const openViewCreate = await createLink(openLinkRoom, "view");
      assert.equal(openViewCreate.status, 200);
      const openViewToken = (
        await readJson<{ token: string }>(openViewCreate)
      ).token;
      assert.equal((await setViewAccess(openLinkRoom, "link")).status, 200);

      const noCredSet = await setAuth(
        openLinkRoom,
        "outsider passphrase"
      );
      assert.equal(noCredSet.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noCredSet)).code,
        "INVALID_TOKEN"
      );
      const noCredDelete = await deleteAuth(openLinkRoom);
      assert.equal(noCredDelete.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noCredDelete)).code,
        "INVALID_TOKEN"
      );
      const noCredCreate = await createLink(openLinkRoom, "edit");
      assert.equal(noCredCreate.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noCredCreate)).code,
        "INVALID_TOKEN"
      );
      const noCredDeleteLink = await deleteLink(openLinkRoom, "view");
      assert.equal(noCredDeleteLink.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noCredDeleteLink)).code,
        "INVALID_TOKEN"
      );
      const noCredAccess = await setViewAccess(openLinkRoom, "public");
      assert.equal(noCredAccess.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noCredAccess)).code,
        "INVALID_TOKEN"
      );
      const wrongSet = await setAuth(
        openLinkRoom,
        "outsider passphrase",
        "wrong-management-credential"
      );
      assert.equal(wrongSet.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(wrongSet)).code,
        "INVALID_TOKEN"
      );
      const authStillUnprotected = await getAuth(openLinkRoom);
      assert.equal(authStillUnprotected.status, 200);
      assert.deepEqual(await readJson(authStillUnprotected), {
        protected: false,
      });

      const viewCreateEdit = await createLink(
        openLinkRoom,
        "edit",
        openViewToken
      );
      assert.equal(viewCreateEdit.status, 200);
      const openEditToken = (
        await readJson<{ token: string }>(viewCreateEdit)
      ).token;
      const viewAccessSwitch = await setViewAccess(
        openLinkRoom,
        "link",
        openViewToken
      );
      assert.equal(viewAccessSwitch.status, 200);
      const viewSetAuth = await setAuth(
        openLinkRoom,
        "view holder passphrase",
        openViewToken
      );
      assert.equal(viewSetAuth.status, 200);
      const authNowProtected = await getAuth(openLinkRoom);
      assert.equal(authNowProtected.status, 200);
      assert.deepEqual(await readJson(authNowProtected), { protected: true });

      // (b) Protected link-only room: the view token is now a viewer and
      // cannot manage access or links; the edit token/passphrase can.
      const viewerAccessDenied = await setViewAccess(
        openLinkRoom,
        "public",
        openViewToken
      );
      assert.equal(viewerAccessDenied.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(viewerAccessDenied)).code,
        "INVALID_TOKEN"
      );
      const viewerCreateDenied = await createLink(
        openLinkRoom,
        "edit",
        openViewToken
      );
      assert.equal(viewerCreateDenied.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(viewerCreateDenied)).code,
        "INVALID_TOKEN"
      );
      const editManage = await setViewAccess(
        openLinkRoom,
        "link",
        openEditToken
      );
      assert.equal(editManage.status, 200);

      // (c) Fully open rooms still allow anonymous link creation and
      // anonymous passphrase setting.
      const openLinksRoom = uniqueRoom("management-open-links");
      const anonymousView = await createLink(openLinksRoom, "view");
      assert.equal(anonymousView.status, 200);
      await anonymousView.arrayBuffer();
      const anonymousEdit = await createLink(openLinksRoom, "edit");
      assert.equal(anonymousEdit.status, 200);
      await anonymousEdit.arrayBuffer();

      const openAuthRoom = uniqueRoom("management-open-auth");
      const anonymousSet = await setAuth(
        openAuthRoom,
        "anonymous passphrase"
      );
      assert.equal(anonymousSet.status, 200);
      const openAuthAfter = await getAuth(openAuthRoom);
      assert.equal(openAuthAfter.status, 200);
      assert.deepEqual(await readJson(openAuthAfter), { protected: true });
    },
  },
  {
    name: "edit link unlocks protected WS editing and HTTP meta/file, rotation downgrades live socket",
    run: async () => {
      const room = uniqueRoom("edit-link-flow");
      const passphrase = "edit link passphrase";
      const protect = await setAuth(room, passphrase);
      assert.equal(protect.status, 200);

      const createDenied = await createLink(room, "edit");
      assert.equal(createDenied.status, 401);
      await createDenied.arrayBuffer();
      const createEdit = await createLink(room, "edit", passphrase);
      assert.equal(createEdit.status, 200);
      const editToken1 = (
        await readJson<{ token: string }>(createEdit)
      ).token;

      const passphraseSocket = track(await connect(port, room));
      await requestSetup(passphraseSocket);
      passphraseSocket.sendJson({ type: "auth", token: passphrase });
      await nextAuthState(passphraseSocket, {
        protected: true,
        role: "editor",
      });

      const editSocket = track(await connect(port, room));
      const viewerSnapshot = await requestSetup(editSocket);
      assert.deepEqual(viewerSnapshot.auth, {
        protected: true,
        role: "viewer",
      });
      editSocket.sendJson({ type: "auth", linkToken: editToken1 });
      const editAuth = await nextAuthState(editSocket, {
        protected: true,
        role: "editor",
      });
      assert.equal(editAuth.viewAccess, "public");
      const editorSnapshot = await requestSetup(editSocket);
      assert.deepEqual(editorSnapshot.auth, {
        protected: true,
        role: "editor",
      });

      editSocket.sendJson({
        type: "elementChange",
        data: [makeElement("edit-link-element")],
      });
      const elementPredicate = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.some((element) => element.id === "edit-link-element");
      const [passphraseBroadcast, editBroadcast] = await Promise.all([
        passphraseSocket.nextMessage(elementPredicate),
        editSocket.nextMessage(elementPredicate),
      ]);
      assert.equal(passphraseBroadcast.type, "elementChange");
      assert.equal(editBroadcast.type, "elementChange");
      if (
        passphraseBroadcast.type === "elementChange" &&
        editBroadcast.type === "elementChange"
      ) {
        assert.equal(passphraseBroadcast.auth?.role, "editor");
        assert.equal(editBroadcast.auth?.role, "editor");
        assert.equal(editBroadcast.revision, 1);
      }

      // HTTP meta PUT and file PUT accept the edit link on the protected room.
      const metaPut = await setMeta(room, "Edit link board", editToken1);
      assert.equal(metaPut.status, 200);
      assert.equal(
        (await readJson<{ name: string | null }>(metaPut)).name,
        "Edit link board"
      );
      const bytes = sampleBytes(31, 24);
      const editUpload = await uploadFile(room, "edit-link-file", bytes, {
        bearer: editToken1,
        created: 1700000000500,
        version: 1,
      });
      assert.equal(editUpload.status, 201);
      await editUpload.arrayBuffer();
      const downloaded = await fetchFile(room, "edit-link-file");
      assert.equal(downloaded.status, 200);
      assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), bytes);

      // Rotate the edit link; the live edit-link socket is downgraded to viewer.
      const rotate = await createLink(room, "edit", passphrase);
      assert.equal(rotate.status, 200);
      const editToken2 = (await readJson<{ token: string }>(rotate)).token;
      assert.notEqual(editToken2, editToken1);

      const [linksForEdit, linksForPassphrase] = await Promise.all([
        nextLinks(editSocket),
        nextLinks(passphraseSocket),
      ]);
      assert.equal(linksForEdit.type, "links");
      assert.equal(linksForPassphrase.type, "links");
      assert.equal(linksForEdit.viewAccess, "public");
      assert.equal(linksForEdit.links.edit.active, true);
      await nextAuthState(editSocket, { protected: true, role: "viewer" });

      editSocket.sendJson({
        type: "elementChange",
        data: [makeElement("stale-edit-link-element")],
      });
      await expectErrorCode(editSocket, "READ_ONLY");
      await passphraseSocket.expectNoMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some(
            (element) => element.id === "stale-edit-link-element"
          )
      );

      // Old edit link no longer authorizes HTTP meta PUT; the new one does.
      const staleMetaPut = await setMeta(room, "Stale board", editToken1);
      assert.equal(staleMetaPut.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(staleMetaPut)).code,
        "INVALID_TOKEN"
      );
      const newMetaPut = await setMeta(room, "Rotated board", editToken2);
      assert.equal(newMetaPut.status, 200);

      const freshSocket = track(await connect(port, room));
      await requestSetup(freshSocket);
      freshSocket.sendJson({ type: "auth", linkToken: editToken1 });
      await expectErrorCode(freshSocket, "INVALID_LINK");
      freshSocket.sendJson({ type: "auth", linkToken: editToken2 });
      await nextAuthState(freshSocket, {
        protected: true,
        role: "editor",
      });
      const freshSnapshot = await requestSetup(freshSocket);
      assert.equal(freshSnapshot.auth?.role, "editor");

      // Revoking the edit link downgrades its live socket to viewer too.
      const revoke = await deleteLink(room, "edit", passphrase);
      assert.equal(revoke.status, 200);
      assert.equal(
        (await readJson<{ links: { edit: { active: boolean } } }>(revoke))
          .links.edit.active,
        false
      );
      await nextLinks(freshSocket);
      await nextAuthState(freshSocket, { protected: true, role: "viewer" });
      freshSocket.sendJson({
        type: "elementChange",
        data: [makeElement("revoked-edit-element")],
      });
      await expectErrorCode(freshSocket, "READ_ONLY");

      // Passphrase editor still works after edit-link revocation.
      passphraseSocket.sendJson({
        type: "elementChange",
        data: [makeElement("passphrase-still-editor")],
      });
      const passphraseStill = await passphraseSocket.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some(
            (element) => element.id === "passphrase-still-editor"
          )
      );
      assert.equal(passphraseStill.type, "elementChange");
    },
  },
  {
    name: "link-only room: WS and HTTP credentials, no unauthorized broadcasts, view token read-only, close on switch",
    run: async () => {
      const room = uniqueRoom("link-only");
      const passphrase = "link only passphrase";
      assert.equal((await setAuth(room, passphrase)).status, 200);
      const viewCreate = await createLink(room, "view", passphrase);
      assert.equal(viewCreate.status, 200);
      const viewToken = (await readJson<{ token: string }>(viewCreate)).token;
      const editCreate = await createLink(room, "edit", passphrase);
      assert.equal(editCreate.status, 200);
      const editToken = (await readJson<{ token: string }>(editCreate)).token;

      const liveView = track(await connect(port, room));
      await requestSetup(liveView);
      liveView.sendJson({ type: "auth", linkToken: viewToken });
      await nextAuthState(liveView, { protected: true, role: "viewer" });
      const liveEditor = track(await connect(port, room));
      await requestSetup(liveEditor);
      liveEditor.sendJson({ type: "auth", token: passphrase });
      await nextAuthState(liveEditor, { protected: true, role: "editor" });

      // An uncredentialed live socket is closed when viewAccess switches to link.
      const doomed = track(await connect(port, room));
      const doomedSnapshot = await requestSetup(doomed);
      assert.deepEqual(doomedSnapshot.auth, {
        protected: true,
        role: "viewer",
      });
      const switchLink = await setViewAccess(room, "link", passphrase);
      assert.equal(switchLink.status, 200);
      const switchState = await readJson<{
        viewAccess: string;
        links: {
          view: { active: boolean; createdAt: number | null };
          edit: { active: boolean; createdAt: number | null };
        };
      }>(switchLink);
      assert.equal(switchState.viewAccess, "link");
      const [viewLinks, editorLinks] = await Promise.all([
        nextLinks(liveView),
        nextLinks(liveEditor),
      ]);
      assert.equal(viewLinks.viewAccess, "link");
      assert.equal(editorLinks.viewAccess, "link");
      await expectErrorCode(doomed, "LINK_REQUIRED");
      const doomedClose = await doomed.waitForClose();
      assert.equal(doomedClose.code, 4403);
      assert.equal(doomedClose.reason, "LINK_REQUIRED");

      // New unauthenticated socket: setup gets LINK_REQUIRED, no broadcasts.
      const outsider = track(await connect(port, room));
      outsider.sendRaw("setup");
      await expectErrorCode(outsider, "LINK_REQUIRED");

      liveEditor.sendJson({
        type: "elementChange",
        data: [makeElement("link-only-element")],
      });
      const elementPredicate = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.some((element) => element.id === "link-only-element");
      await Promise.all([
        liveEditor.nextMessage(elementPredicate),
        liveView.nextMessage(elementPredicate),
      ]);
      await outsider.expectNoMessage(undefined, 350);

      liveEditor.sendJson({
        type: "pointer",
        data: { userId: "editor-pointer", x: 4, y: 5 },
      });
      const editorPointer = await liveView.nextMessage(
        (message) => message.type === "pointer"
      );
      assert.equal(editorPointer.type, "pointer");
      await outsider.expectNoMessage(
        (message) => message.type === "pointer",
        350
      );

      outsider.sendJson({
        type: "pointer",
        data: { userId: "outsider-pointer", x: 1, y: 1 },
      });
      await liveEditor.expectNoMessage(
        (message) =>
          message.type === "pointer" &&
          (message as { data?: { userId?: string } }).data?.userId ===
            "outsider-pointer",
        350
      );

      const metaWhileOutsider = await setMeta(
        room,
        "Link only board",
        passphrase
      );
      assert.equal(metaWhileOutsider.status, 200);
      const metaPredicate = (message: WireServerMessage): boolean =>
        message.type === "meta" && message.name === "Link only board";
      await Promise.all([
        liveEditor.nextMessage(metaPredicate),
        liveView.nextMessage(metaPredicate),
      ]);
      await outsider.expectNoMessage(
        (message) => message.type === "meta",
        350
      );

      // Wrong link token is rejected; view token authenticates read-only.
      outsider.sendJson({ type: "auth", linkToken: "wrong-link-token" });
      await expectErrorCode(outsider, "INVALID_LINK");
      outsider.sendJson({ type: "auth", linkToken: viewToken });
      const viewAuth = await nextAuthState(outsider, {
        protected: true,
        role: "viewer",
      });
      assert.equal(viewAuth.viewAccess, "link");
      const outsiderSnapshot = await requestSetup(outsider);
      assert.equal(outsiderSnapshot.auth?.role, "viewer");
      assert.deepEqual(elementIds(outsiderSnapshot), ["link-only-element"]);

      outsider.sendJson({
        type: "elementChange",
        data: [makeElement("viewer-blocked-link")],
      });
      await expectErrorCode(outsider, "READ_ONLY");
      await liveEditor.expectNoMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "viewer-blocked-link")
      );
      outsider.sendJson({
        type: "pointer",
        data: { userId: "viewer-pointer", x: 9, y: 9 },
      });
      const viewerPointer = await liveEditor.nextMessage(
        (message) =>
          message.type === "pointer" &&
          (message as { data?: { userId?: string } }).data?.userId ===
            "viewer-pointer"
      );
      assert.equal(viewerPointer.type, "pointer");

      // Link-only HTTP enforcement: GET meta/file require a credential.
      const bytes = sampleBytes(53, 20);
      const uploadNoBearer = await uploadFile(room, "link-file", bytes, {
        created: 1700000000600,
        version: 1,
      });
      assert.equal(uploadNoBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(uploadNoBearer)).code,
        "INVALID_TOKEN"
      );
      const uploadViewToken = await uploadFile(room, "link-file", bytes, {
        bearer: viewToken,
        created: 1700000000600,
        version: 1,
      });
      assert.equal(uploadViewToken.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(uploadViewToken)).code,
        "INVALID_TOKEN"
      );
      const uploadEditToken = await uploadFile(room, "link-file", bytes, {
        bearer: editToken,
        created: 1700000000600,
        version: 1,
      });
      assert.equal(uploadEditToken.status, 201);
      await uploadEditToken.arrayBuffer();

      const metaNoBearer = await getMeta(room);
      assert.equal(metaNoBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(metaNoBearer)).code,
        "LINK_REQUIRED"
      );
      const metaWrong = await getMeta(room, "wrong-meta-token");
      assert.equal(metaWrong.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(metaWrong)).code,
        "INVALID_LINK"
      );
      for (const credential of [viewToken, editToken, passphrase]) {
        const allowedMeta = await getMeta(room, credential);
        assert.equal(allowedMeta.status, 200);
        assert.equal(
          (await readJson<{ name: string | null }>(allowedMeta)).name,
          "Link only board"
        );
      }

      const fileNoBearer = await fetchFile(room, "link-file");
      assert.equal(fileNoBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(fileNoBearer)).code,
        "LINK_REQUIRED"
      );
      const fileWrong = await fetchFile(room, "link-file", "GET", "wrong-file-token");
      assert.equal(fileWrong.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(fileWrong)).code,
        "INVALID_LINK"
      );
      const fileHeadNoBearer = await fetchFile(room, "link-file", "HEAD");
      assert.equal(fileHeadNoBearer.status, 401);
      await fileHeadNoBearer.arrayBuffer();
      for (const credential of [viewToken, editToken]) {
        const allowedFile = await fetchFile(
          room,
          "link-file",
          "GET",
          credential
        );
        assert.equal(allowedFile.status, 200);
        assert.deepEqual(
          new Uint8Array(await allowedFile.arrayBuffer()),
          bytes
        );
      }

      const metaPutView = await setMeta(room, "Blocked", viewToken);
      assert.equal(metaPutView.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(metaPutView)).code,
        "INVALID_TOKEN"
      );
      const metaPutNoBearer = await setMeta(room, "Blocked too");
      assert.equal(metaPutNoBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(metaPutNoBearer)).code,
        "INVALID_TOKEN"
      );
      const metaPutEdit = await setMeta(room, "Edited by link", editToken);
      assert.equal(metaPutEdit.status, 200);
      const editMetaPredicate = (message: WireServerMessage): boolean =>
        message.type === "meta" && message.name === "Edited by link";
      await Promise.all([
        liveEditor.nextMessage(editMetaPredicate),
        liveView.nextMessage(editMetaPredicate),
        outsider.nextMessage(editMetaPredicate),
      ]);

      // Edit token socket edits in link-only mode, then loses access when rotated.
      const editLinkSocket = track(await connect(port, room));
      editLinkSocket.sendJson({ type: "auth", linkToken: editToken });
      await nextAuthState(editLinkSocket, { protected: true, role: "editor" });
      await requestSetup(editLinkSocket);
      editLinkSocket.sendJson({
        type: "elementChange",
        data: [makeElement("edit-link-only-element")],
      });
      const editElementPredicate = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.some(
          (element) => element.id === "edit-link-only-element"
        );
      await Promise.all([
        editLinkSocket.nextMessage(editElementPredicate),
        outsider.nextMessage(editElementPredicate),
      ]);

      const rotateEdit = await createLink(room, "edit", passphrase);
      assert.equal(rotateEdit.status, 200);
      await expectErrorCode(editLinkSocket, "LINK_REQUIRED");
      const editLinkClose = await editLinkSocket.waitForClose();
      assert.equal(editLinkClose.code, 4403);
      assert.equal(editLinkClose.reason, "LINK_REQUIRED");

      // Unprotected room + view token resolves to editor (open-room rule).
      const openRoom = uniqueRoom("unprotected-link-only");
      const openViewCreate = await createLink(openRoom, "view");
      assert.equal(openViewCreate.status, 200);
      const openViewToken = (await readJson<{ token: string }>(openViewCreate))
        .token;
      const openEditCreate = await createLink(openRoom, "edit");
      assert.equal(openEditCreate.status, 200);
      const openEditToken = (await readJson<{ token: string }>(openEditCreate))
        .token;
      const openSwitch = await setViewAccess(openRoom, "link", openEditToken);
      assert.equal(openSwitch.status, 200);

      const openMetaNoBearer = await getMeta(openRoom);
      assert.equal(openMetaNoBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(openMetaNoBearer)).code,
        "LINK_REQUIRED"
      );
      const openMetaWrong = await getMeta(openRoom, "wrong-open-token");
      assert.equal(openMetaWrong.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(openMetaWrong)).code,
        "INVALID_LINK"
      );
      const openMetaView = await getMeta(openRoom, openViewToken);
      assert.equal(openMetaView.status, 200);
      const openMetaPutView = await setMeta(
        openRoom,
        "Open link board",
        openViewToken
      );
      assert.equal(openMetaPutView.status, 200);
      const openUploadView = await uploadFile(
        openRoom,
        "open-link-file",
        sampleBytes(17, 12),
        {
          bearer: openViewToken,
          created: 1700000000700,
          version: 1,
        }
      );
      assert.equal(openUploadView.status, 201);
      await openUploadView.arrayBuffer();

      const openSocket = track(await connect(port, openRoom));
      openSocket.sendJson({ type: "auth", linkToken: openViewToken });
      const openAuth = await nextAuthState(openSocket, {
        protected: false,
        role: "editor",
      });
      assert.equal(openAuth.viewAccess, "link");
      const openSnapshot = await requestSetup(openSocket);
      assert.deepEqual(openSnapshot.auth, {
        protected: false,
        role: "editor",
      });
      openSocket.sendJson({
        type: "elementChange",
        data: [makeElement("open-link-edited")],
      });
      const openBroadcast = await openSocket.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "open-link-edited")
      );
      assert.equal(openBroadcast.type, "elementChange");

      const switchPublic = await setViewAccess(
        openRoom,
        "public",
        openEditToken
      );
      assert.equal(switchPublic.status, 200);
      assert.equal(
        (await readJson<{ viewAccess: string }>(switchPublic)).viewAccess,
        "public"
      );
      await nextLinks(openSocket);
    },
  },
  {
    name: "share links and link-only access persist across restart",
    run: async () => {
      const room = uniqueRoom("links-persist");
      const passphrase = "persist links passphrase";
      assert.equal((await setAuth(room, passphrase)).status, 200);
      const viewCreate1 = await createLink(room, "view", passphrase);
      assert.equal(viewCreate1.status, 200);
      const oldViewToken = (await readJson<{ token: string }>(viewCreate1))
        .token;
      const viewCreate2 = await createLink(room, "view", passphrase);
      assert.equal(viewCreate2.status, 200);
      const viewToken = (await readJson<{ token: string }>(viewCreate2)).token;
      assert.notEqual(viewToken, oldViewToken);
      const editCreate = await createLink(room, "edit", passphrase);
      assert.equal(editCreate.status, 200);
      const editToken = (await readJson<{ token: string }>(editCreate)).token;
      const bytes = sampleBytes(66, 28);
      const upload = await uploadFile(room, "persist-link-file", bytes, {
        bearer: editToken,
        created: 1700000000800,
        version: 1,
      });
      assert.equal(upload.status, 201);
      await upload.arrayBuffer();
      const metaPut = await setMeta(room, "Persisted links board", editToken);
      assert.equal(metaPut.status, 200);
      const switchLink = await setViewAccess(room, "link", passphrase);
      assert.equal(switchLink.status, 200);
      const linksBefore = await getLinks(room);
      assert.equal(linksBefore.status, 200);
      const linksStateBefore = await readJson<{
        viewAccess: string;
        links: {
          view: { active: boolean; createdAt: number | null };
          edit: { active: boolean; createdAt: number | null };
        };
      }>(linksBefore);

      await restartServer();

      const linksAfter = await getLinks(room);
      assert.equal(linksAfter.status, 200);
      assert.deepEqual(await readJson(linksAfter), linksStateBefore);

      const metaNoBearer = await getMeta(room);
      assert.equal(metaNoBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(metaNoBearer)).code,
        "LINK_REQUIRED"
      );
      const metaView = await getMeta(room, viewToken);
      assert.equal(metaView.status, 200);
      assert.equal(
        (await readJson<{ name: string | null }>(metaView)).name,
        "Persisted links board"
      );
      const fileNoBearer = await fetchFile(room, "persist-link-file");
      assert.equal(fileNoBearer.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(fileNoBearer)).code,
        "LINK_REQUIRED"
      );
      const fileView = await fetchFile(
        room,
        "persist-link-file",
        "GET",
        viewToken
      );
      assert.equal(fileView.status, 200);
      assert.deepEqual(new Uint8Array(await fileView.arrayBuffer()), bytes);

      const viewerSocket = track(await connect(port, room));
      viewerSocket.sendRaw("setup");
      await expectErrorCode(viewerSocket, "LINK_REQUIRED");
      viewerSocket.sendJson({ type: "auth", linkToken: oldViewToken });
      await expectErrorCode(viewerSocket, "INVALID_LINK");
      viewerSocket.sendJson({ type: "auth", linkToken: viewToken });
      await nextAuthState(viewerSocket, { protected: true, role: "viewer" });
      const viewerSnapshot = await requestSetup(viewerSocket);
      assert.equal(viewerSnapshot.auth?.role, "viewer");

      const editSocket = track(await connect(port, room));
      editSocket.sendJson({ type: "auth", linkToken: editToken });
      await nextAuthState(editSocket, { protected: true, role: "editor" });
      await requestSetup(editSocket);
      const metaEdit = await setMeta(room, "After restart board", editToken);
      assert.equal(metaEdit.status, 200);
      const metaPredicate = (message: WireServerMessage): boolean =>
        message.type === "meta" && message.name === "After restart board";
      await Promise.all([
        viewerSocket.nextMessage(metaPredicate),
        editSocket.nextMessage(metaPredicate),
      ]);
      editSocket.sendJson({
        type: "elementChange",
        data: [makeElement("persisted-link-element")],
      });
      const elementPredicate = (message: WireServerMessage): boolean =>
        message.type === "elementChange" &&
        message.data.some((element) => element.id === "persisted-link-element");
      await Promise.all([
        editSocket.nextMessage(elementPredicate),
        viewerSocket.nextMessage(elementPredicate),
      ]);

      const revokeEdit = await deleteLink(room, "edit", editToken);
      assert.equal(revokeEdit.status, 200);
      await expectErrorCode(editSocket, "LINK_REQUIRED");
      const editClose = await editSocket.waitForClose();
      assert.equal(editClose.code, 4403);
      assert.equal(editClose.reason, "LINK_REQUIRED");
      const viewerLinks = await nextLinks(viewerSocket);
      assert.equal(viewerLinks.viewAccess, "link");
      assert.equal(viewerLinks.links.edit.active, false);
    },
  },
  {
    name: "share link and link-only HTTP/WS failures throttle with 401 then 429 Retry-After",
    run: async () => {
      const managementRoom = uniqueRoom("links-throttle-mgmt");
      const managementPass = "management throttle pass";
      assert.equal((await setAuth(managementRoom, managementPass)).status, 200);
      for (let index = 0; index < 10; index += 1) {
        const failed = await createLink(
          managementRoom,
          "view",
          `wrong-management-${index}`
        );
        assert.equal(failed.status, 401);
        assert.equal(
          (await readJson<{ code: string }>(failed)).code,
          "INVALID_TOKEN"
        );
      }
      const managementBlocked = await createLink(
        managementRoom,
        "view",
        managementPass
      );
      assert.equal(managementBlocked.status, 429);
      const managementBlockedBody = await readJson<{
        code: string;
        retryAfterSeconds: number;
      }>(managementBlocked);
      assert.equal(managementBlockedBody.code, "RATE_LIMITED");
      assert.ok(managementBlockedBody.retryAfterSeconds >= 1);
      assert.equal(
        managementBlocked.headers.get("retry-after"),
        String(managementBlockedBody.retryAfterSeconds)
      );

      const metaRoom = uniqueRoom("links-throttle-meta");
      const metaPass = "meta throttle pass";
      assert.equal((await setAuth(metaRoom, metaPass)).status, 200);
      const metaViewCreate = await createLink(metaRoom, "view", metaPass);
      assert.equal(metaViewCreate.status, 200);
      const metaViewToken = (
        await readJson<{ token: string }>(metaViewCreate)
      ).token;
      assert.equal((await setViewAccess(metaRoom, "link", metaPass)).status, 200);
      const metaMissing = await getMeta(metaRoom);
      assert.equal(metaMissing.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(metaMissing)).code,
        "LINK_REQUIRED"
      );
      for (let index = 0; index < 10; index += 1) {
        const failed = await getMeta(metaRoom, `wrong-meta-${index}`);
        assert.equal(failed.status, 401);
        assert.equal(
          (await readJson<{ code: string }>(failed)).code,
          "INVALID_LINK"
        );
      }
      const metaBlocked = await getMeta(metaRoom, metaViewToken);
      assert.equal(metaBlocked.status, 429);
      const metaBlockedBody = await readJson<{
        code: string;
        retryAfterSeconds: number;
      }>(metaBlocked);
      assert.equal(metaBlockedBody.code, "RATE_LIMITED");
      assert.ok(metaBlockedBody.retryAfterSeconds >= 1);
      assert.equal(
        metaBlocked.headers.get("retry-after"),
        String(metaBlockedBody.retryAfterSeconds)
      );

      const wsRoom = uniqueRoom("links-throttle-ws");
      const wsPass = "ws throttle pass";
      assert.equal((await setAuth(wsRoom, wsPass)).status, 200);
      const wsViewCreate = await createLink(wsRoom, "view", wsPass);
      assert.equal(wsViewCreate.status, 200);
      const wsViewToken = (await readJson<{ token: string }>(wsViewCreate))
        .token;
      assert.equal((await setViewAccess(wsRoom, "link", wsPass)).status, 200);
      const socket = track(await connect(port, wsRoom));
      for (let index = 0; index < 5; index += 1) {
        socket.sendJson({
          type: "auth",
          linkToken: `wrong-ws-link-${index}`,
        });
        await expectErrorCode(socket, "INVALID_LINK");
      }
      socket.sendJson({ type: "auth", linkToken: wsViewToken });
      const throttled = await expectErrorCode(socket, "RATE_LIMITED");
      assert.ok(
        typeof throttled.retryAfterMs === "number" &&
          throttled.retryAfterMs > 0
      );
    },
  },
  {
    name: "snapshots create/list/get/rename/delete, validation, errors, auto snapshot and disconnect capture",
    run: async () => {
      const room = uniqueRoom("snap-crud");
      const a = track(await connect(port, room));
      await requestSetup(a);

      const emptyList = await listSnapshots(room);
      assert.equal(emptyList.status, 200);
      assert.match(
        emptyList.headers.get("content-type") ?? "",
        /application\/json/
      );
      assert.deepEqual(await readJson<SnapshotListBody>(emptyList), {
        snapshots: [],
      });

      const firstCreate = await createSnapshot(room, {
        name: "  First  ",
        createdBy: " Alice ",
      });
      assert.equal(firstCreate.status, 201);
      const first = (await readJson<SnapshotCreateBody>(firstCreate)).snapshot;
      assert.equal(first.kind, "manual");
      assert.equal(first.name, "First");
      assert.equal(first.createdBy, "Alice");
      assert.equal(first.revision, 0);
      assert.equal(first.elementCount, 0);
      assert.ok(first.bytes > 0);
      assert.match(first.id, /^[0-9a-z]+-[0-9a-z]{8}$/);
      const firstCreated = await nextSnapshotsMessage(
        a,
        (message) => message.snapshotId === first.id
      );
      assert.deepEqual(firstCreated, {
        type: "snapshots",
        reason: "created",
        snapshotId: first.id,
        by: "Alice",
      });

      const secondCreate = await createSnapshot(room, {
        name: "   ",
        createdBy: "   ",
      });
      assert.equal(secondCreate.status, 201);
      const second = (await readJson<SnapshotCreateBody>(secondCreate))
        .snapshot;
      assert.equal(second.kind, "manual");
      assert.equal(second.name, null);
      assert.equal(second.createdBy, null);
      const secondCreated = await nextSnapshotsMessage(
        a,
        (message) => message.snapshotId === second.id
      );
      assert.equal(secondCreated.reason, "created");
      assert.equal(secondCreated.by, null);

      const listed = await readJson<SnapshotListBody>(await listSnapshots(room));
      assert.deepEqual(
        listed.snapshots.map((snapshot) => snapshot.id),
        [second.id, first.id]
      );
      assert.deepEqual(listed.snapshots[1], first);

      const detailFirst = await getSnapshot(room, first.id);
      assert.equal(detailFirst.status, 200);
      assert.deepEqual(await readJson<SnapshotDetailBody>(detailFirst), {
        snapshot: first,
        scene: { elements: [], files: {}, fileRefs: {} },
      });

      const renamed = await renameSnapshot(room, first.id, "  Renamed  ");
      assert.equal(renamed.status, 200);
      const renamedSnapshot = (await readJson<SnapshotCreateBody>(renamed))
        .snapshot;
      assert.equal(renamedSnapshot.id, first.id);
      assert.equal(renamedSnapshot.name, "Renamed");
      assert.equal(renamedSnapshot.kind, "manual");
      assert.equal(renamedSnapshot.createdAt, first.createdAt);
      const renamedMessage = await nextSnapshotsMessage(
        a,
        (message) => message.snapshotId === first.id
      );
      assert.equal(renamedMessage.reason, "renamed");
      assert.equal(renamedMessage.by, null);

      // Idempotent rename returns 200 without a broadcast.
      const sameRename = await renameSnapshot(room, first.id, "Renamed");
      assert.equal(sameRename.status, 200);
      assert.equal(
        (await readJson<SnapshotCreateBody>(sameRename)).snapshot.name,
        "Renamed"
      );
      await a.expectNoMessage((message) => message.type === "snapshots", 250);

      const deleted = await deleteSnapshot(room, first.id);
      assert.equal(deleted.status, 204);
      assert.equal(await deleted.text(), "");
      const deletedMessage = await nextSnapshotsMessage(
        a,
        (message) => message.snapshotId === first.id
      );
      assert.equal(deletedMessage.reason, "deleted");
      assert.equal(deletedMessage.by, null);

      const missingAfterDelete = await getSnapshot(room, first.id);
      assert.equal(missingAfterDelete.status, 404);
      assert.equal(
        (await readJson<{ code: string }>(missingAfterDelete)).code,
        "SNAPSHOT_NOT_FOUND"
      );
      const deleteMissing = await deleteSnapshot(room, first.id);
      assert.equal(deleteMissing.status, 404);
      assert.equal(
        (await readJson<{ code: string }>(deleteMissing)).code,
        "SNAPSHOT_NOT_FOUND"
      );

      // Validation: name/actor limits, body shape/size, malformed JSON.
      const tooLongName = await createSnapshot(room, {
        name: "x".repeat(81),
      });
      assert.equal(tooLongName.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(tooLongName)).code,
        "INVALID_BODY"
      );
      const tooLongActor = await createSnapshot(room, {
        createdBy: "x".repeat(65),
      });
      assert.equal(tooLongActor.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(tooLongActor)).code,
        "INVALID_BODY"
      );
      const badShape = await createSnapshot(room, { name: 123 });
      assert.equal(badShape.status, 400);
      const badJson = await fetch(roomSnapshotsUrl(room), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not-json",
      });
      assert.equal(badJson.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badJson)).code,
        "INVALID_BODY"
      );
      const oversizedBody = await fetch(roomSnapshotsUrl(room), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "x".repeat(4 * 1024) }),
      });
      assert.equal(oversizedBody.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(oversizedBody)).code,
        "INVALID_BODY"
      );
      const badRenameBody = await fetch(roomSnapshotUrl(room, second.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(badRenameBody.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badRenameBody)).code,
        "INVALID_BODY"
      );
      const badRenameType = await renameSnapshot(
        room,
        second.id,
        // Intentionally invalid type for validation coverage.
        5 as unknown as string
      );
      assert.equal(badRenameType.status, 400);

      // Wrong methods, malformed ids, unknown snapshots, invalid room id.
      const methodCollection = await fetch(roomSnapshotsUrl(room), {
        method: "PUT",
      });
      assert.equal(methodCollection.status, 405);
      assert.equal(methodCollection.headers.get("allow"), "GET, POST");
      assert.equal(
        (await readJson<{ code: string }>(methodCollection)).code,
        "METHOD_NOT_ALLOWED"
      );
      const methodItem = await fetch(roomSnapshotUrl(room, second.id), {
        method: "POST",
      });
      assert.equal(methodItem.status, 405);
      assert.equal(
        methodItem.headers.get("allow"),
        "GET, PATCH, DELETE"
      );
      const methodRestore = await fetch(
        roomSnapshotRestoreUrl(room, second.id),
        { method: "GET" }
      );
      assert.equal(methodRestore.status, 405);
      assert.equal(methodRestore.headers.get("allow"), "POST");

      for (const malformed of ["not-valid", "ABC-12345678", "a-123"]) {
        const listBad = await getSnapshot(room, malformed);
        assert.equal(listBad.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(listBad)).code,
          "INVALID_SNAPSHOT_ID"
        );
        const patchBad = await renameSnapshot(room, malformed, "x");
        assert.equal(patchBad.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(patchBad)).code,
          "INVALID_SNAPSHOT_ID"
        );
        const deleteBad = await deleteSnapshot(room, malformed);
        assert.equal(deleteBad.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(deleteBad)).code,
          "INVALID_SNAPSHOT_ID"
        );
        const restoreBad = await restoreSnapshot(room, malformed, {});
        assert.equal(restoreBad.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(restoreBad)).code,
          "INVALID_SNAPSHOT_ID"
        );
      }

      const unknownId = "zz-12345678";
      for (const response of [
        await getSnapshot(room, unknownId),
        await renameSnapshot(room, unknownId, "Nope"),
        await deleteSnapshot(room, unknownId),
        await restoreSnapshot(room, unknownId, {}),
      ]) {
        assert.equal(response.status, 404);
        assert.equal(
          (await readJson<{ code: string }>(response)).code,
          "SNAPSHOT_NOT_FOUND"
        );
      }

      const longRoom = "a".repeat(PROTOCOL_LIMITS.maxIdLength + 1);
      const badRoom = await fetch(
        `${baseUrl()}/api/rooms/${longRoom}/snapshots`
      );
      assert.equal(badRoom.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badRoom)).code,
        "INVALID_ROOM_ID"
      );

      // Auto snapshot only after the edit goes quiet: the first edit is not
      // captured immediately while a drag burst may still be in progress.
      a.sendJson({
        type: "elementChange",
        data: [makeElement("auto-el", { version: 1 })],
      });
      const autoChange = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "auto-el")
      );
      assert.ok(autoChange.type === "elementChange");
      const beforeQuietList = await readJson<SnapshotListBody>(
        await listSnapshots(room)
      );
      assert.equal(
        beforeQuietList.snapshots.some((snapshot) => snapshot.kind === "auto"),
        false
      );
      await sleep(AUTO_SNAPSHOT_SETTLE_WAIT_MS);
      const autoList = await readJson<SnapshotListBody>(
        await listSnapshots(room)
      );
      const autoSummary = autoList.snapshots.find(
        (snapshot) => snapshot.kind === "auto"
      );
      assert.ok(autoSummary);
      assert.equal(autoSummary.name, null);
      assert.equal(autoSummary.createdBy, null);
      assert.equal(autoSummary.revision, 1);
      assert.equal(autoSummary.elementCount, 1);
      const autoDetail = await readJson<SnapshotDetailBody>(
        await getSnapshot(room, autoSummary.id)
      );
      assert.deepEqual(autoDetail.snapshot, autoSummary);
      assert.equal(autoDetail.scene.elements.length, 1);
      assert.equal(autoDetail.scene.elements[0].id, "auto-el");

      // A second edit soon after does not produce another auto snapshot.
      a.sendJson({
        type: "elementChange",
        data: [makeElement("auto-el-2", { version: 1 })],
      });
      const secondChange = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "auto-el-2")
      );
      assert.ok(secondChange.type === "elementChange");
      await a.expectNoMessage(
        (message) => message.type === "snapshots" && message.reason === "created",
        300
      );

      // Last socket disconnect captures when the revision changed since the
      // latest snapshot of any kind (revision 2 > auto snapshot revision 1).
      a.close();
      const deadline = Date.now() + 5000;
      let disconnectList = await readJson<SnapshotListBody>(
        await listSnapshots(room)
      );
      while (disconnectList.snapshots.length < 3 && Date.now() < deadline) {
        await sleep(100);
        disconnectList = await readJson<SnapshotListBody>(
          await listSnapshots(room)
        );
      }
      assert.equal(disconnectList.snapshots.length, 3);
      const disconnectAuto = disconnectList.snapshots.find(
        (snapshot) => snapshot.kind === "auto" && snapshot.revision === 2
      );
      assert.ok(disconnectAuto);
      assert.equal(disconnectAuto.elementCount, 2);

      // Naming an auto snapshot converts it to manual (pins it).
      const pinned = await renameSnapshot(
        room,
        disconnectAuto.id,
        "  Pinned auto  "
      );
      assert.equal(pinned.status, 200);
      const pinnedSnapshot = (await readJson<SnapshotCreateBody>(pinned))
        .snapshot;
      assert.equal(pinnedSnapshot.kind, "manual");
      assert.equal(pinnedSnapshot.name, "Pinned auto");
      const pinnedList = await readJson<SnapshotListBody>(
        await listSnapshots(room)
      );
      assert.equal(
        pinnedList.snapshots.find((snapshot) => snapshot.id === disconnectAuto.id)
          ?.kind,
        "manual"
      );

      assert.ok(server.output().includes('"event":"snapshot.create"'));
      assert.ok(server.output().includes('"event":"snapshot.delete"'));
    },
  },
  {
    name: "auto snapshot captures settled resized scene after a 0x0 drag burst and pre-change state on later edits",
    run: async () => {
      const room = uniqueRoom("snap-settled");
      const a = track(await connect(port, room));
      await requestSetup(a);

      const hasShape = (
        version: number,
        message: WireServerMessage
      ): boolean =>
        message.type === "elementChange" &&
        message.revision === version &&
        message.data.some((element) => element.id === "drag-shape");

      // Excalidraw emits a newly created shape at 0x0, then resizes it on the
      // next sync within a drag burst (< 100 ms).
      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("drag-shape", {
            version: 1,
            width: 0,
            height: 0,
          }),
        ],
      });
      await a.nextMessage((message) => hasShape(1, message));
      await sleep(40);
      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("drag-shape", {
            version: 2,
            versionNonce: 101,
            width: 160,
            height: 90,
          }),
        ],
      });
      await a.nextMessage((message) => hasShape(2, message));

      // Mid-burst GET does not capture the in-progress 0x0 shape.
      const midBurst = await readJson<SnapshotListBody>(
        await listSnapshots(room)
      );
      assert.equal(
        midBurst.snapshots.some((snapshot) => snapshot.kind === "auto"),
        false
      );

      // Once quiet, opening History captures the settled resized scene.
      await sleep(AUTO_SNAPSHOT_SETTLE_WAIT_MS);
      const settled = await readJson<SnapshotListBody>(
        await listSnapshots(room)
      );
      const settledAutos = settled.snapshots.filter(
        (snapshot) => snapshot.kind === "auto"
      );
      assert.equal(settledAutos.length, 1);
      const settledDetail = await readJson<SnapshotDetailBody>(
        await getSnapshot(room, settledAutos[0].id)
      );
      assert.equal(settledDetail.scene.elements.length, 1);
      assert.equal(settledDetail.scene.elements[0].id, "drag-shape");
      assert.equal(settledDetail.scene.elements[0].version, 2);
      assert.equal(settledDetail.scene.elements[0].width, 160);
      assert.equal(settledDetail.scene.elements[0].height, 90);

      // With no auto snapshot present and edits quiet again, the next change
      // captures the settled pre-change scene before applying itself.
      const cleared = await deleteSnapshot(room, settledAutos[0].id);
      assert.equal(cleared.status, 204);
      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("drag-shape", {
            version: 3,
            versionNonce: 102,
            width: 320,
            height: 200,
          }),
        ],
      });
      await a.nextMessage((message) => hasShape(3, message));
      const preChangeList = await readJson<SnapshotListBody>(
        await listSnapshots(room)
      );
      const preChangeAuto = preChangeList.snapshots.find(
        (snapshot) => snapshot.kind === "auto"
      );
      assert.ok(preChangeAuto);
      assert.equal(preChangeAuto.revision, 2);
      const preChangeDetail = await readJson<SnapshotDetailBody>(
        await getSnapshot(room, preChangeAuto.id)
      );
      assert.equal(preChangeDetail.scene.elements.length, 1);
      assert.equal(preChangeDetail.scene.elements[0].version, 2);
      assert.equal(preChangeDetail.scene.elements[0].width, 160);
      assert.equal(preChangeDetail.scene.elements[0].height, 90);
      a.close();
    },
  },
  {
    name: "snapshot restore creates pre-restore, converges sockets, wins over stale changes, and resurrects deleted elements",
    run: async () => {
      const room = uniqueRoom("snap-restore");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const hasId =
        (id: string, options: { revision?: number } = {}) =>
        (message: WireServerMessage): boolean =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === id) &&
          (options.revision === undefined || message.revision === options.revision);

      a.sendJson({
        type: "elementChange",
        data: [makeElement("keep", { version: 1, x: 10 })],
      });
      await Promise.all([
        a.nextMessage(hasId("keep", { revision: 1 })),
        b.nextMessage(hasId("keep", { revision: 1 })),
      ]);

      const createRes = await createSnapshot(room, {
        name: "Target",
        createdBy: "Alice",
      });
      assert.equal(createRes.status, 201);
      const target = (await readJson<SnapshotCreateBody>(createRes)).snapshot;
      const [createdA, createdB] = await Promise.all([
        nextSnapshotsMessage(a, (message) => message.snapshotId === target.id),
        nextSnapshotsMessage(b, (message) => message.snapshotId === target.id),
      ]);
      assert.equal(createdA.reason, "created");
      assert.equal(createdA.by, "Alice");
      assert.equal(createdB.reason, "created");
      assert.equal(createdB.by, "Alice");

      const targetDetail = await readJson<SnapshotDetailBody>(
        await getSnapshot(room, target.id)
      );
      assert.equal(targetDetail.scene.elements.length, 1);
      assert.equal(targetDetail.scene.elements[0].id, "keep");
      assert.equal(targetDetail.scene.elements[0].version, 1);
      assert.equal(targetDetail.scene.elements[0].x, 10);

      // Advance the scene past the snapshot.
      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("keep", { version: 3, x: 99, versionNonce: 5 }),
          makeElement("added", { version: 1, x: 5 }),
        ],
      });
      await Promise.all([
        a.nextMessage(hasId("added", { revision: 2 })),
        b.nextMessage(hasId("added", { revision: 2 })),
      ]);

      const restoreRes = await restoreSnapshot(room, target.id, {
        by: "Bob",
      });
      assert.equal(restoreRes.status, 200);
      const restoreBody = await readJson<SnapshotRestoreBody>(restoreRes);
      assert.equal(restoreBody.revision, 3);
      assert.equal(restoreBody.preRestore.kind, "pre-restore");
      assert.equal(restoreBody.preRestore.name, null);
      assert.equal(restoreBody.preRestore.createdBy, "Bob");
      assert.equal(restoreBody.preRestore.revision, 2);
      assert.equal(restoreBody.preRestore.elementCount, 2);

      const restoredPredicate = (message: WireServerMessage): boolean =>
        message.type === "elementChange" && message.revision === 3;
      const [restoredA, restoredB] = await Promise.all([
        a.nextMessage(restoredPredicate),
        b.nextMessage(restoredPredicate),
      ]);
      for (const message of [restoredA, restoredB]) {
        assert.equal(message.type, "elementChange");
        if (message.type !== "elementChange") {
          continue;
        }
        assert.equal(message.revision, 3);
        const byId = new Map(
          message.data.map((element) => [element.id, element])
        );
        const keep = byId.get("keep");
        assert.ok(keep);
        assert.equal(keep.isDeleted, false);
        assert.equal(keep.version, 4);
        assert.equal(keep.x, 10);
        assert.equal(typeof keep.updated, "number");
        const added = byId.get("added");
        assert.ok(added);
        assert.equal(added.isDeleted, true);
        assert.equal(added.version, 2);
        assert.equal(typeof added.updated, "number");
      }
      const [restoredMsgA, restoredMsgB] = await Promise.all([
        nextSnapshotsMessage(
          a,
          (message) =>
            message.reason === "restored" && message.snapshotId === target.id
        ),
        nextSnapshotsMessage(
          b,
          (message) =>
            message.reason === "restored" && message.snapshotId === target.id
        ),
      ]);
      assert.equal(restoredMsgA.by, "Bob");
      assert.equal(restoredMsgB.by, "Bob");

      const list = await readJson<SnapshotListBody>(await listSnapshots(room));
      const preRestore = list.snapshots.find(
        (snapshot) => snapshot.id === restoreBody.preRestore.id
      );
      assert.ok(preRestore);
      assert.deepEqual(preRestore, restoreBody.preRestore);
      assert.ok(
        list.snapshots.some((snapshot) => snapshot.id === target.id)
      );
      const preDetail = await readJson<SnapshotDetailBody>(
        await getSnapshot(room, preRestore.id)
      );
      assert.equal(preDetail.snapshot.kind, "pre-restore");
      const preById = new Map(
        preDetail.scene.elements.map((element) => [element.id, element])
      );
      assert.equal(preDetail.scene.elements.length, 2);
      assert.equal(preById.get("keep")?.version, 3);
      assert.equal(preById.get("keep")?.x, 99);
      assert.equal(preById.get("added")?.version, 1);
      assert.equal(preById.get("added")?.x, 5);

      // A stale client-style elementChange with old versions must not win.
      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("keep", { version: 3, x: 999, versionNonce: 1 }),
          makeElement("added", { version: 1, x: 5 }),
        ],
      });
      await a.expectNoMessage(
        (message) => message.type === "elementChange" || message.type === "error",
        400
      );
      await b.expectNoMessage(
        (message) => message.type === "elementChange",
        400
      );
      const c = track(await connect(port, room));
      const setupC = await requestSetup(c);
      assert.equal(setupC.revision, 3);
      const cById = new Map(
        setupC.data.map((element) => [element.id, element])
      );
      assert.equal(cById.get("keep")?.version, 4);
      assert.equal(cById.get("keep")?.x, 10);
      assert.equal(cById.get("keep")?.isDeleted, false);
      assert.equal(cById.get("added")?.isDeleted, true);
      assert.equal(cById.get("added")?.version, 2);

      // Restoring a snapshot captured before an element was deleted brings
      // that element back as a live element with a winning version.
      const resurrectRoom = uniqueRoom("snap-resurrect");
      const d = track(await connect(port, resurrectRoom));
      await requestSetup(d);
      const dHasId =
        (id: string, options: { revision?: number; isDeleted?: boolean } = {}) =>
        (message: WireServerMessage): boolean =>
          message.type === "elementChange" &&
          message.data.some(
            (element) =>
              element.id === id &&
              (options.revision === undefined ||
                message.revision === options.revision) &&
              (options.isDeleted === undefined ||
                element.isDeleted === options.isDeleted)
          );
      d.sendJson({
        type: "elementChange",
        data: [makeElement("reborn", { version: 1, x: 1 })],
      });
      await d.nextMessage(dHasId("reborn", { revision: 1 }));
      const resurrectCreate = await createSnapshot(resurrectRoom, {
        name: "Before delete",
      });
      assert.equal(resurrectCreate.status, 201);
      const resurrectTarget = (
        await readJson<SnapshotCreateBody>(resurrectCreate)
      ).snapshot;
      await nextSnapshotsMessage(
        d,
        (message) => message.snapshotId === resurrectTarget.id
      );

      d.sendJson({
        type: "elementChange",
        data: [
          makeElement("reborn", {
            version: 2,
            isDeleted: true,
            versionNonce: 1,
          }),
        ],
      });
      await d.nextMessage(
        dHasId("reborn", { revision: 2, isDeleted: true })
      );
      const resurrectRestore = await restoreSnapshot(
        resurrectRoom,
        resurrectTarget.id,
        {}
      );
      assert.equal(resurrectRestore.status, 200);
      const resurrectBody = await readJson<SnapshotRestoreBody>(
        resurrectRestore
      );
      assert.equal(resurrectBody.preRestore.elementCount, 0);
      assert.equal(resurrectBody.revision, 3);
      const rebornMsg = await d.nextMessage(
        dHasId("reborn", { revision: 3, isDeleted: false })
      );
      assert.equal(rebornMsg.type, "elementChange");
      if (rebornMsg.type === "elementChange") {
        const reborn = rebornMsg.data.find(
          (element) => element.id === "reborn"
        );
        assert.equal(reborn?.isDeleted, false);
        assert.equal(reborn?.version, 3);
        assert.equal(reborn?.x, 1);
      }
      const rebornRestored = await nextSnapshotsMessage(
        d,
        (message) =>
          message.reason === "restored" &&
          message.snapshotId === resurrectTarget.id
      );
      assert.equal(rebornRestored.by, null);
      const preRestoreDetail = await readJson<SnapshotDetailBody>(
        await getSnapshot(resurrectRoom, resurrectBody.preRestore.id)
      );
      assert.equal(preRestoreDetail.scene.elements.length, 0);
      const e = track(await connect(port, resurrectRoom));
      const setupE = await requestSetup(e);
      assert.equal(
        setupE.data.find((element) => element.id === "reborn")?.isDeleted,
        false
      );
      assert.ok(server.output().includes('"event":"snapshot.restore"'));
    },
  },
  {
    name: "snapshot manual limit 409, pin conversion limit, and per-IP snapshot rate limit 429",
    run: async () => {
      const rateRoom = uniqueRoom("snap-rate");
      for (let index = 0; index < 30; index += 1) {
        const response = await createSnapshot(rateRoom, {});
        assert.equal(response.status, 201);
        await response.arrayBuffer();
      }
      const limited = await createSnapshot(rateRoom, {});
      assert.equal(limited.status, 429);
      const limitedBody = await readJson<{
        code: string;
        retryAfterSeconds: number;
      }>(limited);
      assert.equal(limitedBody.code, "RATE_LIMITED");
      assert.ok(limitedBody.retryAfterSeconds >= 1);
      assert.equal(
        limited.headers.get("retry-after"),
        String(limitedBody.retryAfterSeconds)
      );

      const limitRoom = uniqueRoom("snap-limit");
      for (let index = 0; index < 50; index += 1) {
        const response = await createSnapshot(
          limitRoom,
          { name: `m${index}` },
          { clientIp: `10.20.${Math.floor(index / 25)}.${(index % 25) + 1}` }
        );
        assert.equal(response.status, 201);
        await response.arrayBuffer();
      }
      const overflow = await createSnapshot(
        limitRoom,
        { name: "m50" },
        { clientIp: "10.20.9.9" }
      );
      assert.equal(overflow.status, 409);
      assert.equal(
        (await readJson<{ code: string }>(overflow)).code,
        "SNAPSHOT_LIMIT"
      );

      const beforeEdit = await readJson<SnapshotListBody>(
        await listSnapshots(limitRoom, { clientIp: "10.20.9.10" })
      );
      assert.equal(beforeEdit.snapshots.length, 50);
      assert.equal(
        beforeEdit.snapshots.filter((snapshot) => snapshot.kind === "manual")
          .length,
        50
      );

      const socket = track(await connect(port, limitRoom));
      await requestSetup(socket);
      socket.sendJson({
        type: "elementChange",
        data: [makeElement("limit-el", { version: 1 })],
      });
      const change = await socket.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "limit-el")
      );
      assert.equal(change.type, "elementChange");

      await sleep(AUTO_SNAPSHOT_SETTLE_WAIT_MS);
      const afterEdit = await readJson<SnapshotListBody>(
        await listSnapshots(limitRoom, { clientIp: "10.20.9.11" })
      );
      const autoSummary = afterEdit.snapshots.find(
        (snapshot) => snapshot.kind === "auto"
      );
      assert.ok(autoSummary);
      assert.equal(autoSummary.kind, "auto");
      assert.equal(afterEdit.snapshots.length, 51);

      const pinBlocked = await renameSnapshot(
        limitRoom,
        autoSummary.id,
        "Pin",
        { clientIp: "10.20.9.12" }
      );
      assert.equal(pinBlocked.status, 409);
      assert.equal(
        (await readJson<{ code: string }>(pinBlocked)).code,
        "SNAPSHOT_LIMIT"
      );
      const stillAuto = await readJson<SnapshotDetailBody>(
        await getSnapshot(limitRoom, autoSummary.id, {
          clientIp: "10.20.9.13",
        })
      );
      assert.equal(stillAuto.snapshot.kind, "auto");
      assert.equal(stillAuto.snapshot.name, null);

      const manualToDelete = afterEdit.snapshots.find(
        (snapshot) => snapshot.kind === "manual"
      );
      assert.ok(manualToDelete);
      const deleted = await deleteSnapshot(limitRoom, manualToDelete.id, {
        clientIp: "10.20.9.14",
      });
      assert.equal(deleted.status, 204);

      const pinned = await renameSnapshot(limitRoom, autoSummary.id, "Pinned", {
        clientIp: "10.20.9.15",
      });
      assert.equal(pinned.status, 200);
      const pinnedSnapshot = (await readJson<SnapshotCreateBody>(pinned))
        .snapshot;
      assert.equal(pinnedSnapshot.kind, "manual");
      assert.equal(pinnedSnapshot.name, "Pinned");

      const finalList = await readJson<SnapshotListBody>(
        await listSnapshots(limitRoom, { clientIp: "10.20.9.16" })
      );
      assert.equal(
        finalList.snapshots.filter((snapshot) => snapshot.kind === "manual")
          .length,
        50
      );
      assert.equal(
        finalList.snapshots.find((snapshot) => snapshot.id === autoSummary.id)
          ?.kind,
        "manual"
      );
    },
  },
  {
    name: "snapshot restore enforces the scene size cap with 413 SCENE_TOO_LARGE and no change",
    run: async () => {
      const room = uniqueRoom("snap-cap");
      const a = track(await connect(port, room));
      await requestSetup(a);
      const bigA = {
        ...makeElement("cap-a", { version: 1 }),
        payload: "A".repeat(280 * 1024),
      };
      a.sendJson({ type: "elementChange", data: [bigA] });
      const first = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "cap-a")
      );
      assert.equal(first.type, "elementChange");
      await sleep(AUTO_SNAPSHOT_SETTLE_WAIT_MS);
      const capList = await readJson<SnapshotListBody>(
        await listSnapshots(room)
      );
      const capSnapshot = capList.snapshots.find(
        (snapshot) => snapshot.kind === "auto"
      );
      assert.ok(capSnapshot);

      const bigB = {
        ...makeElement("cap-b", { version: 1 }),
        payload: "B".repeat(280 * 1024),
      };
      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("cap-a", { version: 2, isDeleted: true }),
          bigB,
        ],
      });
      const second = await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "cap-b")
      );
      assert.equal(second.type, "elementChange");
      if (second.type !== "elementChange") {
        return;
      }
      const currentRevision = second.revision;

      const restoreRes = await restoreSnapshot(room, capSnapshot.id, {
        by: "Cap",
      });
      assert.equal(restoreRes.status, 413);
      assert.equal(
        (await readJson<{ code: string }>(restoreRes)).code,
        "SCENE_TOO_LARGE"
      );
      await a.expectNoMessage(
        (message) =>
          message.type === "elementChange" ||
          message.type === "snapshots" ||
          message.type === "error",
        300
      );

      const list = await readJson<SnapshotListBody>(await listSnapshots(room));
      assert.equal(
        list.snapshots.some((snapshot) => snapshot.kind === "pre-restore"),
        false
      );
      const c = track(await connect(port, room));
      const setup = await requestSetup(c);
      assert.equal(setup.revision, currentRevision);
      const byId = new Map(setup.data.map((element) => [element.id, element]));
      assert.equal(byId.get("cap-b")?.isDeleted, false);
      assert.equal(byId.get("cap-a")?.isDeleted, true);
    },
  },
  {
    name: "snapshot auth in protected and link-only rooms and broadcasts skip unauthorized sockets",
    run: async () => {
      const protectedRoom = uniqueRoom("snap-auth-protected");
      const pass = "snapshot protected pass";
      assert.equal((await setAuth(protectedRoom, pass)).status, 200);
      const viewToken = (
        await readJson<{ token: string }>(
          await createLink(protectedRoom, "view", pass)
        )
      ).token;
      const editToken = (
        await readJson<{ token: string }>(
          await createLink(protectedRoom, "edit", pass)
        )
      ).token;

      const viewerSocket = track(await connect(port, protectedRoom));
      const viewerSetup = await requestSetup(viewerSocket);
      assert.equal(viewerSetup.auth?.role, "viewer");

      // View auth matches GET /meta: open on public viewing rooms.
      assert.equal((await listSnapshots(protectedRoom)).status, 200);
      assert.equal(
        (await listSnapshots(protectedRoom, { bearer: viewToken })).status,
        200
      );

      // Edit auth matches PUT /meta: editor credential required.
      const noAuthCreate = await createSnapshot(protectedRoom, { name: "No" });
      assert.equal(noAuthCreate.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noAuthCreate)).code,
        "INVALID_TOKEN"
      );
      const viewCreate = await createSnapshot(
        protectedRoom,
        { name: "No" },
        { bearer: viewToken }
      );
      assert.equal(viewCreate.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(viewCreate)).code,
        "INVALID_TOKEN"
      );

      const editCreate = await createSnapshot(
        protectedRoom,
        { name: "By edit link", createdBy: "Ed" },
        { bearer: editToken }
      );
      assert.equal(editCreate.status, 201);
      const editSnapshot = (await readJson<SnapshotCreateBody>(editCreate))
        .snapshot;
      const editBroadcast = await nextSnapshotsMessage(
        viewerSocket,
        (message) =>
          message.reason === "created" &&
          message.snapshotId === editSnapshot.id
      );
      assert.equal(editBroadcast.by, "Ed");

      const passCreate = await createSnapshot(
        protectedRoom,
        { name: "By pass" },
        { bearer: pass }
      );
      assert.equal(passCreate.status, 201);
      const passSnapshot = (await readJson<SnapshotCreateBody>(passCreate))
        .snapshot;
      await nextSnapshotsMessage(
        viewerSocket,
        (message) => message.snapshotId === passSnapshot.id
      );

      assert.equal(
        (await getSnapshot(protectedRoom, editSnapshot.id)).status,
        200
      );
      assert.equal(
        (
          await getSnapshot(protectedRoom, editSnapshot.id, {
            bearer: viewToken,
          })
        ).status,
        200
      );

      const viewRename = await renameSnapshot(
        protectedRoom,
        editSnapshot.id,
        "Nope",
        { bearer: viewToken }
      );
      assert.equal(viewRename.status, 401);
      const viewDelete = await deleteSnapshot(protectedRoom, editSnapshot.id, {
        bearer: viewToken,
      });
      assert.equal(viewDelete.status, 401);
      const viewRestore = await restoreSnapshot(
        protectedRoom,
        editSnapshot.id,
        {},
        { bearer: viewToken }
      );
      assert.equal(viewRestore.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(viewRestore)).code,
        "INVALID_TOKEN"
      );

      const editRestore = await restoreSnapshot(
        protectedRoom,
        editSnapshot.id,
        { by: "Ed" },
        { bearer: editToken }
      );
      assert.equal(editRestore.status, 200);
      const editRestoreBody = await readJson<SnapshotRestoreBody>(editRestore);
      assert.equal(editRestoreBody.revision, 1);
      const viewerSceneMsg = await viewerSocket.nextMessage(
        (message) => message.type === "elementChange" && message.revision === 1
      );
      assert.equal(viewerSceneMsg.type, "elementChange");
      const viewerRestoreMsg = await nextSnapshotsMessage(
        viewerSocket,
        (message) =>
          message.reason === "restored" &&
          message.snapshotId === editSnapshot.id
      );
      assert.equal(viewerRestoreMsg.by, "Ed");

      const linkRoom = uniqueRoom("snap-auth-link");
      const linkPass = "snapshot link pass";
      assert.equal((await setAuth(linkRoom, linkPass)).status, 200);
      const linkViewToken = (
        await readJson<{ token: string }>(
          await createLink(linkRoom, "view", linkPass)
        )
      ).token;
      const linkEditToken = (
        await readJson<{ token: string }>(
          await createLink(linkRoom, "edit", linkPass)
        )
      ).token;
      const seedCreate = await createSnapshot(
        linkRoom,
        { name: "Seed" },
        { bearer: linkEditToken }
      );
      assert.equal(seedCreate.status, 201);
      const seedId = (await readJson<SnapshotCreateBody>(seedCreate)).snapshot
        .id;
      assert.equal((await setViewAccess(linkRoom, "link", linkPass)).status, 200);

      const unauthorized = track(await connect(port, linkRoom));
      const authorized = track(await connect(port, linkRoom));
      authorized.sendJson({ type: "auth", linkToken: linkViewToken });
      const authReply = await nextAuthState(authorized);
      assert.equal(authReply.role, "viewer");
      await requestSetup(authorized);

      const noBearerList = await listSnapshots(linkRoom);
      assert.equal(noBearerList.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noBearerList)).code,
        "LINK_REQUIRED"
      );
      const wrongBearerList = await listSnapshots(linkRoom, {
        bearer: "wrong-link-token",
      });
      assert.equal(wrongBearerList.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(wrongBearerList)).code,
        "INVALID_LINK"
      );
      const viewLinkList = await listSnapshots(linkRoom, {
        bearer: linkViewToken,
      });
      assert.equal(viewLinkList.status, 200);
      assert.equal(
        (
          await getSnapshot(linkRoom, seedId, { bearer: linkViewToken })
        ).status,
        200
      );

      const viewLinkCreate = await createSnapshot(
        linkRoom,
        { name: "Blocked" },
        { bearer: linkViewToken }
      );
      assert.equal(viewLinkCreate.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(viewLinkCreate)).code,
        "INVALID_TOKEN"
      );
      const viewLinkRename = await renameSnapshot(
        linkRoom,
        seedId,
        "Blocked",
        { bearer: linkViewToken }
      );
      assert.equal(viewLinkRename.status, 401);
      const viewLinkDelete = await deleteSnapshot(linkRoom, seedId, {
        bearer: linkViewToken,
      });
      assert.equal(viewLinkDelete.status, 401);
      const viewLinkRestore = await restoreSnapshot(linkRoom, seedId, {}, {
        bearer: linkViewToken,
      });
      assert.equal(viewLinkRestore.status, 401);

      const linkEditCreate = await createSnapshot(
        linkRoom,
        { name: "By link" },
        { bearer: linkEditToken }
      );
      assert.equal(linkEditCreate.status, 201);
      const linkEditId = (await readJson<SnapshotCreateBody>(linkEditCreate))
        .snapshot.id;
      const authorizedCreateMsg = await nextSnapshotsMessage(
        authorized,
        (message) => message.snapshotId === linkEditId
      );
      assert.equal(authorizedCreateMsg.reason, "created");
      await unauthorized.expectNoMessage(
        (message) =>
          message.type === "snapshots" ||
          message.type === "elementChange" ||
          message.type === "error",
        400
      );

      const linkEditRestore = await restoreSnapshot(
        linkRoom,
        linkEditId,
        { by: "Linker" },
        { bearer: linkEditToken }
      );
      assert.equal(linkEditRestore.status, 200);
      await authorized.nextMessage(
        (message) => message.type === "elementChange"
      );
      const authorizedRestoreMsg = await nextSnapshotsMessage(
        authorized,
        (message) =>
          message.reason === "restored" && message.snapshotId === linkEditId
      );
      assert.equal(authorizedRestoreMsg.by, "Linker");
      await unauthorized.expectNoMessage(
        (message) =>
          message.type === "snapshots" || message.type === "elementChange",
        400
      );

      const passLinkCreate = await createSnapshot(linkRoom, {}, { bearer: linkPass });
      assert.equal(passLinkCreate.status, 201);
      const passLinkId = (await readJson<SnapshotCreateBody>(passLinkCreate))
        .snapshot.id;
      await nextSnapshotsMessage(
        authorized,
        (message) => message.snapshotId === passLinkId
      );
      await unauthorized.expectNoMessage(
        (message) => message.type === "snapshots",
        300
      );
      unauthorized.close();
      authorized.close();

      // Unprotected link-only rooms: view-link resolves to editor (existing matrix).
      const openLinkRoom = uniqueRoom("snap-open-link");
      const openViewToken = (
        await readJson<{ token: string }>(
          await createLink(openLinkRoom, "view")
        )
      ).token;
      assert.equal((await setViewAccess(openLinkRoom, "link")).status, 200);
      assert.equal(
        (await listSnapshots(openLinkRoom, { bearer: openViewToken })).status,
        200
      );
      const openLinkCreate = await createSnapshot(
        openLinkRoom,
        { name: "View editor" },
        { bearer: openViewToken }
      );
      assert.equal(openLinkCreate.status, 201);
      const openLinkId = (await readJson<SnapshotCreateBody>(openLinkCreate))
        .snapshot.id;
      const openLinkRestore = await restoreSnapshot(
        openLinkRoom,
        openLinkId,
        {},
        { bearer: openViewToken }
      );
      assert.equal(openLinkRestore.status, 200);
    },
  },
  {
    name: "snapshots persist across restart and restore still converges after restart",
    run: async () => {
      const room = uniqueRoom("snap-persist");
      const a = track(await connect(port, room));
      await requestSetup(a);
      a.sendJson({
        type: "elementChange",
        data: [makeElement("persist-snap", { version: 1, x: 10 })],
      });
      await a.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "persist-snap")
      );

      const createRes = await createSnapshot(room, {
        name: "Persisted",
        createdBy: "Alice",
      });
      assert.equal(createRes.status, 201);
      const created = (await readJson<SnapshotCreateBody>(createRes)).snapshot;
      await nextSnapshotsMessage(
        a,
        (message) => message.snapshotId === created.id
      );
      const detailBefore = await readJson<SnapshotDetailBody>(
        await getSnapshot(room, created.id)
      );
      assert.equal(detailBefore.scene.elements.length, 1);
      assert.equal(detailBefore.scene.elements[0].version, 1);
      assert.equal(detailBefore.scene.elements[0].x, 10);

      a.sendJson({
        type: "elementChange",
        data: [
          makeElement("persist-snap", {
            version: 2,
            x: 99,
            versionNonce: 2,
          }),
        ],
      });
      await a.nextMessage(
        (message) =>
          message.type === "elementChange" && message.revision === 2
      );

      await restartServer();

      const listAfter = await readJson<SnapshotListBody>(
        await listSnapshots(room)
      );
      const persisted = listAfter.snapshots.find(
        (snapshot) => snapshot.id === created.id
      );
      assert.ok(persisted);
      assert.deepEqual(persisted, created);
      for (let index = 1; index < listAfter.snapshots.length; index += 1) {
        assert.ok(
          listAfter.snapshots[index - 1].createdAt >=
            listAfter.snapshots[index].createdAt
        );
      }
      const detailAfter = await readJson<SnapshotDetailBody>(
        await getSnapshot(room, created.id)
      );
      assert.deepEqual(detailAfter, detailBefore);

      const b = track(await connect(port, room));
      const beforeSetup = await requestSetup(b);
      assert.equal(beforeSetup.revision, 2);
      assert.equal(
        beforeSetup.data.find((element) => element.id === "persist-snap")?.x,
        99
      );

      const restoreRes = await restoreSnapshot(room, created.id, {
        by: "Restart",
      });
      assert.equal(restoreRes.status, 200);
      const restoreBody = await readJson<SnapshotRestoreBody>(restoreRes);
      assert.equal(restoreBody.revision, 3);
      assert.equal(restoreBody.preRestore.kind, "pre-restore");
      assert.equal(restoreBody.preRestore.createdBy, "Restart");
      const restoredMsg = await b.nextMessage(
        (message) => message.type === "elementChange" && message.revision === 3
      );
      assert.equal(restoredMsg.type, "elementChange");
      if (restoredMsg.type === "elementChange") {
        const element = restoredMsg.data.find(
          (candidate) => candidate.id === "persist-snap"
        );
        assert.equal(element?.x, 10);
        assert.equal(element?.version, 3);
        assert.equal(element?.isDeleted, false);
      }
      const c = track(await connect(port, room));
      const finalSetup = await requestSetup(c);
      assert.equal(finalSetup.revision, 3);
      assert.equal(
        finalSetup.data.find((element) => element.id === "persist-snap")
          ?.version,
        3
      );
    },
  },
  {
    name: "comments: create, list, reply, edit, delete, resolve/reopen/move, validation, and broadcasts",
    run: async () => {
      const room = uniqueRoom("comments-lifecycle");
      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);

      const invalidRoom = await listComments("a".repeat(257));
      assert.equal(invalidRoom.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(invalidRoom)).code,
        "INVALID_ROOM_ID"
      );

      // Anonymous authors must present a valid 43-char comment key.
      const missingKey = await createComment(room, {
        anchor: commentAnchor(),
        body: "Hi",
        authorName: "Anon",
      });
      assert.equal(missingKey.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(missingKey)).code,
        "INVALID_BODY"
      );
      const malformedKey = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "Hi",
          authorName: "Anon",
        },
        { commentKey: "not-a-valid-key", clientIp: nextCommentIp() }
      );
      assert.equal(malformedKey.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(malformedKey)).code,
        "INVALID_BODY"
      );

      const malformedJson = await fetch(roomCommentsUrl(room), {
        method: "POST",
        headers: commentHeaders(
          {
            commentKey: COMMENT_KEY_A,
            clientIp: nextCommentIp(),
          },
          true
        ),
        body: "{not json",
      });
      assert.equal(malformedJson.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(malformedJson)).code,
        "INVALID_BODY"
      );
      const oversized = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "x".repeat(9000),
          authorName: "Alice",
        },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(oversized.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(oversized)).code,
        "INVALID_BODY"
      );
      for (const [payload, code] of [
        [{ anchor: commentAnchor(), body: "   ", authorName: "Alice" }, "INVALID_COMMENT"],
        [{ anchor: commentAnchor(), body: "ok", authorName: "  " }, "INVALID_COMMENT"],
        [
          {
            anchor: { x: 10_000_001, y: 0, elementId: null },
            body: "ok",
            authorName: "Alice",
          },
          "INVALID_COMMENT",
        ],
        [
          { anchor: commentAnchor(), body: "ok", authorName: "A".repeat(65) },
          "INVALID_COMMENT",
        ],
      ] as const) {
        const invalid = await createComment(room, payload, {
          commentKey: COMMENT_KEY_A,
          clientIp: nextCommentIp(),
        });
        assert.equal(invalid.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(invalid)).code,
          code
        );
      }

      // Create thread: body/name are trimmed, unicode is accepted, body userId
      // is ignored, and authorKeyHash never leaves the server.
      const createResponse = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "  First comment 😀  ",
          authorName: "  Alice  ",
          userId: "forged-user",
        },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(createResponse.status, 201);
      const createText = await createResponse.text();
      assert.ok(!createText.includes("authorKeyHash"));
      const t1 = (JSON.parse(createText) as { thread: CommentThread }).thread;
      assert.match(t1.id, /^[0-9a-z]+-[0-9a-z]{8}$/);
      assert.deepEqual(t1.anchor, commentAnchor());
      assert.equal(t1.resolved, false);
      assert.equal(t1.resolvedAt, null);
      assert.equal(t1.resolvedBy, null);
      assert.equal(t1.comments.length, 1);
      assert.equal(t1.comments[0].body, "First comment 😀");
      assert.deepEqual(t1.comments[0].author, {
        name: "Alice",
        userId: null,
      });
      assert.equal(t1.comments[0].editedAt, null);
      const [createdA, createdB] = await Promise.all([
        nextCommentsMessage(
          a,
          (message) => message.reason === "created" && message.threadId === t1.id
        ),
        nextCommentsMessage(
          b,
          (message) => message.reason === "created" && message.threadId === t1.id
        ),
      ]);
      assert.deepEqual(createdA.thread, t1);
      assert.deepEqual(createdB.thread, t1);

      const listed = await listComments(room);
      assert.equal(listed.status, 200);
      const listText = await listed.text();
      assert.ok(!listText.includes("authorKeyHash"));
      const listedBody = JSON.parse(listText) as { threads: CommentThread[] };
      assert.deepEqual(listedBody.threads, [t1]);

      // Reply: appended oldest->newest, broadcast as "replied".
      const replyResponse = await replyComment(
        room,
        t1.id,
        { body: "  Reply from Bob  ", authorName: "  Bob  " },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(replyResponse.status, 201);
      const replied = await readCommentThread(replyResponse);
      assert.equal(replied.comments.length, 2);
      assert.deepEqual(
        replied.comments.map((comment) => comment.body),
        ["First comment 😀", "Reply from Bob"]
      );
      assert.deepEqual(replied.comments[1].author, {
        name: "Bob",
        userId: null,
      });
      const replyMessage = await nextCommentsMessage(
        a,
        (message) =>
          message.reason === "replied" && message.threadId === t1.id
      );
      assert.deepEqual(replyMessage.thread, replied);
      await nextCommentsMessage(
        b,
        (message) =>
          message.reason === "replied" && message.threadId === t1.id
      );

      // Edit: author key only; malformed key is 400; idempotent same body.
      const firstCommentId = t1.comments[0].id;
      const replyId = replied.comments[1].id;
      const otherEdit = await patchComment(
        room,
        t1.id,
        firstCommentId,
        { body: "Hijack" },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(otherEdit.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(otherEdit)).code,
        "NOT_COMMENT_AUTHOR"
      );
      const noKeyEdit = await patchComment(
        room,
        t1.id,
        firstCommentId,
        { body: "No key" },
        { clientIp: nextCommentIp() }
      );
      assert.equal(noKeyEdit.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(noKeyEdit)).code,
        "NOT_COMMENT_AUTHOR"
      );
      const badKeyEdit = await patchComment(
        room,
        t1.id,
        firstCommentId,
        { body: "Bad key" },
        { commentKey: "bad", clientIp: nextCommentIp() }
      );
      assert.equal(badKeyEdit.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(badKeyEdit)).code,
        "INVALID_BODY"
      );
      const editResponse = await patchComment(
        room,
        t1.id,
        firstCommentId,
        { body: "  Edited first  " },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(editResponse.status, 200);
      const edited = await readCommentThread(editResponse);
      assert.equal(edited.comments[0].body, "Edited first");
      assert.equal(typeof edited.comments[0].editedAt, "number");
      assert.ok(edited.updatedAt >= replied.updatedAt);
      const editMessage = await nextCommentsMessage(
        a,
        (message) =>
          message.reason === "edited" && message.threadId === t1.id
      );
      assert.deepEqual(editMessage.thread, edited);
      await nextCommentsMessage(
        b,
        (message) =>
          message.reason === "edited" && message.threadId === t1.id
      );
      const sameEdit = await patchComment(
        room,
        t1.id,
        firstCommentId,
        { body: "Edited first" },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(sameEdit.status, 200);
      assert.deepEqual(await readCommentThread(sameEdit), edited);
      await a.expectNoMessage(
        (message) => message.type === "comments",
        150
      );

      // Resolve/reopen/move anchor (thread author or editor).
      const resolveResponse = await patchCommentThread(
        room,
        t1.id,
        { resolved: true },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(resolveResponse.status, 200);
      const resolved = await readCommentThread(resolveResponse);
      assert.equal(resolved.resolved, true);
      assert.equal(typeof resolved.resolvedAt, "number");
      assert.equal(resolved.resolvedBy, "Alice");
      const resolveMessage = await nextCommentsMessage(
        a,
        (message) =>
          message.reason === "resolved" && message.threadId === t1.id
      );
      assert.deepEqual(resolveMessage.thread, resolved);
      await nextCommentsMessage(
        b,
        (message) =>
          message.reason === "resolved" && message.threadId === t1.id
      );
      const reopenResponse = await patchCommentThread(
        room,
        t1.id,
        { resolved: false },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(reopenResponse.status, 200);
      const reopened = await readCommentThread(reopenResponse);
      assert.equal(reopened.resolved, false);
      assert.equal(reopened.resolvedAt, null);
      assert.equal(reopened.resolvedBy, null);
      const reopenMessage = await nextCommentsMessage(
        a,
        (message) =>
          message.reason === "reopened" && message.threadId === t1.id
      );
      assert.deepEqual(reopenMessage.thread, reopened);
      await nextCommentsMessage(
        b,
        (message) =>
          message.reason === "reopened" && message.threadId === t1.id
      );
      const moveResponse = await patchCommentThread(
        room,
        t1.id,
        { anchor: { x: 100, y: 200, elementId: "el-1" } },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(moveResponse.status, 200);
      const moved = await readCommentThread(moveResponse);
      assert.deepEqual(moved.anchor, { x: 100, y: 200, elementId: "el-1" });
      const moveMessage = await nextCommentsMessage(
        a,
        (message) => message.reason === "moved" && message.threadId === t1.id
      );
      assert.deepEqual(moveMessage.thread, moved);
      await nextCommentsMessage(
        b,
        (message) => message.reason === "moved" && message.threadId === t1.id
      );
      const sameMove = await patchCommentThread(
        room,
        t1.id,
        { anchor: { x: 100, y: 200, elementId: "el-1" } },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(sameMove.status, 200);
      assert.deepEqual(await readCommentThread(sameMove), moved);
      for (const [payload, code] of [
        [{}, "INVALID_BODY"],
        [{ resolved: "yes" }, "INVALID_BODY"],
        [{ anchor: { x: 1, y: 2 } }, "INVALID_COMMENT"],
      ] as const) {
        const invalidPatch = await patchCommentThread(room, t1.id, payload, {
          commentKey: COMMENT_KEY_A,
          clientIp: nextCommentIp(),
        });
        assert.equal(invalidPatch.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(invalidPatch)).code,
          code
        );
      }

      // Delete a reply (thread stays, broadcast "deleted" with thread).
      const deleteReply = await deleteComment(
        room,
        t1.id,
        replyId,
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(deleteReply.status, 200);
      const afterReplyDelete = await readCommentThread(deleteReply);
      assert.deepEqual(
        afterReplyDelete.comments.map((comment) => comment.id),
        [firstCommentId]
      );
      const deleteReplyMessage = await nextCommentsMessage(
        a,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === t1.id &&
          message.thread !== null
      );
      assert.deepEqual(deleteReplyMessage.thread, afterReplyDelete);
      await nextCommentsMessage(
        b,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === t1.id &&
          message.thread !== null
      );

      // Unknown thread/comment ids and malformed ids.
      const unknownThreadId = "abc-12345678";
      const unknownThread = await patchCommentThread(
        room,
        unknownThreadId,
        { resolved: true },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(unknownThread.status, 404);
      assert.equal(
        (await readJson<{ code: string }>(unknownThread)).code,
        "THREAD_NOT_FOUND"
      );
      const unknownComment = await patchComment(
        room,
        t1.id,
        unknownThreadId,
        { body: "Nope" },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(unknownComment.status, 404);
      assert.equal(
        (await readJson<{ code: string }>(unknownComment)).code,
        "COMMENT_NOT_FOUND"
      );
      const deleteUnknownThread = await deleteCommentThread(
        room,
        unknownThreadId,
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(deleteUnknownThread.status, 404);
      assert.equal(
        (await readJson<{ code: string }>(deleteUnknownThread)).code,
        "THREAD_NOT_FOUND"
      );
      const malformedThread = await fetch(
        roomCommentThreadUrl(room, "not-valid"),
        {
          method: "PATCH",
          headers: commentHeaders(
            { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() },
            true
          ),
          body: JSON.stringify({ resolved: true }),
        }
      );
      assert.equal(malformedThread.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(malformedThread)).code,
        "INVALID_BODY"
      );
      const malformedComment = await patchComment(
        room,
        t1.id,
        "not-valid",
        { body: "Nope" },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(malformedComment.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(malformedComment)).code,
        "INVALID_BODY"
      );

      // Wrong methods return 405 with Allow.
      for (const [url, method, allow] of [
        [roomCommentsUrl(room), "PUT", "GET, POST"],
        [roomCommentThreadUrl(room, t1.id), "GET", "PATCH, DELETE"],
        [roomCommentItemUrl(room, t1.id, firstCommentId), "PUT", "PATCH, DELETE"],
        [roomCommentReplyUrl(room, t1.id), "GET", "POST"],
      ] as const) {
        const wrongMethod = await fetch(url, {
          method,
          ...(method === "PUT" || method === "GET" ? { body: method === "PUT" ? "{}" : undefined } : {}),
        });
        assert.equal(wrongMethod.status, 405, `${method} ${url}`);
        assert.equal(wrongMethod.headers.get("allow"), allow);
        assert.equal(
          (await readJson<{ code: string }>(wrongMethod)).code,
          "METHOD_NOT_ALLOWED"
        );
      }

      // List ordering is newest updatedAt first.
      await sleep(5);
      const t2 = await createTestCommentThread(room, {
        body: "Second thread",
        authorName: "Carol",
      });
      await nextCommentsMessage(
        a,
        (message) => message.reason === "created" && message.threadId === t2.id
      );
      await nextCommentsMessage(
        b,
        (message) => message.reason === "created" && message.threadId === t2.id
      );
      await sleep(5);
      const replyAgain = await replyComment(
        room,
        t1.id,
        { body: "Follow-up", authorName: "Bob" },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(replyAgain.status, 201);
      await nextCommentsMessage(
        a,
        (message) =>
          message.reason === "replied" && message.threadId === t1.id
      );
      await nextCommentsMessage(
        b,
        (message) =>
          message.reason === "replied" && message.threadId === t1.id
      );
      const ordered = await readJson<{ threads: CommentThread[] }>(
        await listComments(room)
      );
      assert.deepEqual(
        ordered.threads.map((thread) => thread.id),
        [t1.id, t2.id]
      );

      // Deleting comments[0] deletes the entire thread and returns null.
      const deleteFirst = await deleteComment(
        room,
        t2.id,
        t2.comments[0].id,
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(deleteFirst.status, 200);
      assert.deepEqual(
        await readJson<{ thread: CommentThread | null }>(deleteFirst),
        { thread: null }
      );
      const deleteFirstMessage = await nextCommentsMessage(
        a,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === t2.id &&
          message.thread === null
      );
      assert.equal(deleteFirstMessage.thread, null);
      await nextCommentsMessage(
        b,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === t2.id &&
          message.thread === null
      );

      // DELETE thread returns 204 and broadcasts a null thread.
      const deleteThread = await deleteCommentThread(
        room,
        t1.id,
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(deleteThread.status, 204);
      assert.equal(await deleteThread.text(), "");
      const deleteThreadMessage = await nextCommentsMessage(
        a,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === t1.id &&
          message.thread === null
      );
      assert.equal(deleteThreadMessage.thread, null);
      await nextCommentsMessage(
        b,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === t1.id &&
          message.thread === null
      );
      const emptyList = await readJson<{ threads: CommentThread[] }>(
        await listComments(room)
      );
      assert.deepEqual(emptyList.threads, []);
    },
  },
  {
    name: "comments permissions: author key, editor delete, and viewer commenting on protected rooms",
    run: async () => {
      const room = uniqueRoom("comments-perms");
      const passphrase = "comments protected pass";
      const protect = await setAuth(room, passphrase);
      assert.equal(protect.status, 200);
      await protect.body?.cancel();

      const viewerSocket = track(await connect(port, room));
      const viewerSetup = await requestSetup(viewerSocket);
      assert.deepEqual(viewerSetup.auth, {
        protected: true,
        role: "viewer",
      });
      const editorSocket = track(await connect(port, room));
      editorSocket.sendJson({ type: "auth", token: passphrase });
      await nextAuthState(editorSocket, { protected: true, role: "editor" });
      await requestSetup(editorSocket);

      // Viewers on protected public-viewing rooms may create threads without
      // a passphrase; broadcasts still reach all authorized viewers.
      const thread = await createTestCommentThread(room, {
        body: "Viewer thread",
        authorName: "Vera",
      });
      const createdMsg = await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "created" && message.threadId === thread.id
      );
      assert.deepEqual(createdMsg.thread, thread);
      const editorCreated = await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "created" && message.threadId === thread.id
      );
      assert.deepEqual(editorCreated.thread, thread);

      const firstCommentId = thread.comments[0].id;
      const ownEdit = await patchComment(
        room,
        thread.id,
        firstCommentId,
        { body: "Viewer edited" },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(ownEdit.status, 200);
      const edited = await readCommentThread(ownEdit);
      assert.equal(edited.comments[0].body, "Viewer edited");
      assert.equal(typeof edited.comments[0].editedAt, "number");
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "edited" && message.threadId === thread.id
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "edited" && message.threadId === thread.id
      );

      const replyRes = await replyComment(
        room,
        thread.id,
        { body: "Bob reply", authorName: "Bob" },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(replyRes.status, 201);
      const replied = await readCommentThread(replyRes);
      const replyId = replied.comments[1].id;
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "replied" && message.threadId === thread.id
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "replied" && message.threadId === thread.id
      );

      // Non-author viewer key cannot edit, delete others' comments, resolve,
      // reopen, move, or delete the thread.
      const otherEdit = await patchComment(
        room,
        thread.id,
        firstCommentId,
        { body: "Hijack" },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(otherEdit.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(otherEdit)).code,
        "NOT_COMMENT_AUTHOR"
      );
      const otherResolve = await patchCommentThread(
        room,
        thread.id,
        { resolved: true },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(otherResolve.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(otherResolve)).code,
        "NOT_COMMENT_AUTHOR"
      );
      const otherMove = await patchCommentThread(
        room,
        thread.id,
        { anchor: { x: 1, y: 2, elementId: null } },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(otherMove.status, 403);
      const otherDeleteComment = await deleteComment(
        room,
        thread.id,
        firstCommentId,
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(otherDeleteComment.status, 403);
      const otherDeleteReply = await deleteComment(
        room,
        thread.id,
        replyId,
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(otherDeleteReply.status, 403);
      const otherDeleteThread = await deleteCommentThread(
        room,
        thread.id,
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(otherDeleteThread.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(otherDeleteThread)).code,
        "NOT_COMMENT_AUTHOR"
      );
      const wrongPassphraseResolve = await patchCommentThread(
        room,
        thread.id,
        { resolved: true },
        {
          bearer: "wrong passphrase",
          commentKey: COMMENT_KEY_B,
          clientIp: nextCommentIp(),
        }
      );
      assert.equal(wrongPassphraseResolve.status, 403);

      // Editors still cannot edit others' comments, but can delete them.
      const editorEdit = await patchComment(
        room,
        thread.id,
        firstCommentId,
        { body: "Editor edit" },
        { bearer: passphrase, clientIp: nextCommentIp() }
      );
      assert.equal(editorEdit.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(editorEdit)).code,
        "NOT_COMMENT_AUTHOR"
      );
      const editorDeleteReply = await deleteComment(
        room,
        thread.id,
        replyId,
        { bearer: passphrase, clientIp: nextCommentIp() }
      );
      assert.equal(editorDeleteReply.status, 200);
      const afterEditorDelete = await readCommentThread(editorDeleteReply);
      assert.deepEqual(
        afterEditorDelete.comments.map((comment) => comment.id),
        [firstCommentId]
      );
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === thread.id &&
          message.thread !== null
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === thread.id &&
          message.thread !== null
      );

      // Editors (passphrase bearer, no comment key) can resolve and reopen.
      const editorResolve = await patchCommentThread(
        room,
        thread.id,
        { resolved: true },
        { bearer: passphrase, clientIp: nextCommentIp() }
      );
      assert.equal(editorResolve.status, 200);
      const resolved = await readCommentThread(editorResolve);
      assert.equal(resolved.resolved, true);
      assert.equal(typeof resolved.resolvedAt, "number");
      assert.equal(resolved.resolvedBy, null);
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "resolved" && message.threadId === thread.id
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "resolved" && message.threadId === thread.id
      );
      const editorReopen = await patchCommentThread(
        room,
        thread.id,
        { resolved: false },
        { bearer: passphrase, clientIp: nextCommentIp() }
      );
      assert.equal(editorReopen.status, 200);
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "reopened" && message.threadId === thread.id
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "reopened" && message.threadId === thread.id
      );

      // The viewer thread author may still reopen/move/delete their own thread.
      const authorReopen = await patchCommentThread(
        room,
        thread.id,
        { resolved: true },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(authorReopen.status, 200);
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "resolved" && message.threadId === thread.id
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "resolved" && message.threadId === thread.id
      );
      const authorMove = await patchCommentThread(
        room,
        thread.id,
        { anchor: { x: 44, y: 55, elementId: null } },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(authorMove.status, 200);
      assert.deepEqual((await readCommentThread(authorMove)).anchor, {
        x: 44,
        y: 55,
        elementId: null,
      });
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "moved" && message.threadId === thread.id
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "moved" && message.threadId === thread.id
      );
      const authorDelete = await deleteCommentThread(
        room,
        thread.id,
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(authorDelete.status, 204);
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === thread.id &&
          message.thread === null
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === thread.id &&
          message.thread === null
      );

      // An editor with only the passphrase can delete another viewer's thread.
      const secondThread = await createTestCommentThread(room, {
        body: "Delete me",
        authorName: "Vera",
      });
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "created" && message.threadId === secondThread.id
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "created" && message.threadId === secondThread.id
      );
      const editorDeleteThread = await deleteCommentThread(
        room,
        secondThread.id,
        { bearer: passphrase, clientIp: nextCommentIp() }
      );
      assert.equal(editorDeleteThread.status, 204);
      await nextCommentsMessage(
        viewerSocket,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === secondThread.id &&
          message.thread === null
      );
      await nextCommentsMessage(
        editorSocket,
        (message) =>
          message.reason === "deleted" &&
          message.threadId === secondThread.id &&
          message.thread === null
      );
      const finalList = await readJson<{ threads: CommentThread[] }>(
        await listComments(room)
      );
      assert.deepEqual(finalList.threads, []);
    },
  },
  {
    name: "comments link-only: HTTP link credentials, view-link commenting, broadcast exclusion",
    run: async () => {
      const room = uniqueRoom("comments-link-only");
      const passphrase = "comments link only pass";
      const protect = await setAuth(room, passphrase);
      assert.equal(protect.status, 200);
      await protect.body?.cancel();
      const viewLinkRes = await createLink(room, "view", passphrase);
      assert.equal(viewLinkRes.status, 200);
      const viewToken = (await readJson<{ token: string }>(viewLinkRes)).token;
      const editLinkRes = await createLink(room, "edit", passphrase);
      assert.equal(editLinkRes.status, 200);
      const editToken = (await readJson<{ token: string }>(editLinkRes)).token;
      const accessRes = await setViewAccess(room, "link", passphrase);
      assert.equal(accessRes.status, 200);
      await accessRes.body?.cancel();

      const viewSocket = track(await connect(port, room));
      viewSocket.sendJson({ type: "auth", linkToken: viewToken });
      const viewAuth = await nextAuthState(viewSocket, {
        protected: true,
        role: "viewer",
      });
      assert.equal(viewAuth.grant, "view-link");
      assert.equal(viewAuth.viewAccess, "link");
      const viewSetup = await requestSetup(viewSocket);
      assert.equal(viewSetup.auth?.role, "viewer");

      const editSocket = track(await connect(port, room));
      editSocket.sendJson({ type: "auth", linkToken: editToken });
      const editAuth = await nextAuthState(editSocket, {
        protected: true,
        role: "editor",
      });
      assert.equal(editAuth.grant, "edit-link");
      assert.equal(editAuth.viewAccess, "link");
      const editSetup = await requestSetup(editSocket);
      assert.equal(editSetup.auth?.role, "editor");

      const outsiderSocket = track(await connect(port, room));
      outsiderSocket.sendRaw("setup");
      await expectErrorCode(outsiderSocket, "LINK_REQUIRED");

      // HTTP view access requires a credential on link-only rooms.
      const noCredList = await listComments(room);
      assert.equal(noCredList.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noCredList)).code,
        "LINK_REQUIRED"
      );
      const wrongCredList = await listComments(room, {
        bearer: "wrong-link-token",
        clientIp: nextCommentIp(),
      });
      assert.equal(wrongCredList.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(wrongCredList)).code,
        "INVALID_LINK"
      );
      const noCredCreate = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "No credentials",
          authorName: "Vera",
        },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(noCredCreate.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(noCredCreate)).code,
        "LINK_REQUIRED"
      );
      const wrongCredCreate = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "Wrong credentials",
          authorName: "Vera",
        },
        {
          bearer: "wrong-link-token",
          commentKey: COMMENT_KEY_A,
          clientIp: nextCommentIp(),
        }
      );
      assert.equal(wrongCredCreate.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(wrongCredCreate)).code,
        "INVALID_LINK"
      );

      const viewList = await listComments(room, {
        bearer: viewToken,
        clientIp: nextCommentIp(),
      });
      assert.equal(viewList.status, 200);
      assert.deepEqual(
        (await readJson<{ threads: CommentThread[] }>(viewList)).threads,
        []
      );

      // A view-link holder can comment on a protected link-only room.
      const createRes = await createComment(
        room,
        {
          anchor: commentAnchor({ x: 7, elementId: "link-el" }),
          body: "View-link comment",
          authorName: "Vera",
        },
        {
          bearer: viewToken,
          commentKey: COMMENT_KEY_A,
          clientIp: nextCommentIp(),
        }
      );
      assert.equal(createRes.status, 201);
      const created = await readCommentThread(createRes);
      assert.deepEqual(created.comments[0].author, {
        name: "Vera",
        userId: null,
      });
      for (const socket of [viewSocket, editSocket]) {
        const message = await nextCommentsMessage(
          socket,
          (candidate) =>
            candidate.reason === "created" &&
            candidate.threadId === created.id
        );
        assert.deepEqual(message.thread, created);
      }
      await outsiderSocket.expectNoMessage(
        (message) => message.type === "comments",
        200
      );

      const replyRes = await replyComment(
        room,
        created.id,
        { body: "Another viewer", authorName: "Bob" },
        {
          bearer: viewToken,
          commentKey: COMMENT_KEY_B,
          clientIp: nextCommentIp(),
        }
      );
      assert.equal(replyRes.status, 201);
      const replied = await readCommentThread(replyRes);
      assert.equal(replied.comments.length, 2);
      for (const socket of [viewSocket, editSocket]) {
        await nextCommentsMessage(
          socket,
          (candidate) =>
            candidate.reason === "replied" &&
            candidate.threadId === created.id
        );
      }

      // A non-author view-link viewer cannot resolve the thread.
      const viewerResolve = await patchCommentThread(
        room,
        created.id,
        { resolved: true },
        {
          bearer: viewToken,
          commentKey: COMMENT_KEY_B,
          clientIp: nextCommentIp(),
        }
      );
      assert.equal(viewerResolve.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(viewerResolve)).code,
        "NOT_COMMENT_AUTHOR"
      );

      // An edit-link editor can resolve without a comment key.
      const editorResolve = await patchCommentThread(
        room,
        created.id,
        { resolved: true },
        { bearer: editToken, clientIp: nextCommentIp() }
      );
      assert.equal(editorResolve.status, 200);
      const resolved = await readCommentThread(editorResolve);
      assert.equal(resolved.resolved, true);
      assert.equal(typeof resolved.resolvedAt, "number");
      for (const socket of [viewSocket, editSocket]) {
        const message = await nextCommentsMessage(
          socket,
          (candidate) =>
            candidate.reason === "resolved" &&
            candidate.threadId === created.id
        );
        assert.deepEqual(message.thread, resolved);
      }

      // The view-link thread author can move their own anchor.
      const authorMove = await patchCommentThread(
        room,
        created.id,
        { anchor: { x: 33, y: 44, elementId: null } },
        {
          bearer: viewToken,
          commentKey: COMMENT_KEY_A,
          clientIp: nextCommentIp(),
        }
      );
      assert.equal(authorMove.status, 200);
      const moved = await readCommentThread(authorMove);
      assert.deepEqual(moved.anchor, { x: 33, y: 44, elementId: null });
      for (const socket of [viewSocket, editSocket]) {
        const message = await nextCommentsMessage(
          socket,
          (candidate) =>
            candidate.reason === "moved" && candidate.threadId === created.id
        );
        assert.deepEqual(message.thread, moved);
      }

      // Unauthorized link-only sockets never receive comment broadcasts.
      await outsiderSocket.expectNoMessage(
        (message) => message.type === "comments",
        250
      );
      const finalList = await readJson<{ threads: CommentThread[] }>(
        await listComments(room, {
          bearer: viewToken,
          clientIp: nextCommentIp(),
        })
      );
      assert.equal(finalList.threads.length, 1);
      assert.deepEqual(finalList.threads[0], moved);
    },
  },
  {
    name: "comments anchor detachment: element updates keep offsets, deletion converts to absolute and broadcasts moved",
    run: async () => {
      const room = uniqueRoom("comments-detach");
      const socket = track(await connect(port, room));
      await requestSetup(socket);

      socket.sendJson({
        type: "elementChange",
        data: [makeElement("anchor-el", { version: 1, x: 100, y: 200 })],
      });
      await socket.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "anchor-el")
      );

      const anchoredA = await createTestCommentThread(room, {
        anchor: { x: 15, y: 25, elementId: "anchor-el" },
        body: "Anchored one",
        authorName: "Alice",
      });
      await nextCommentsMessage(
        socket,
        (message) =>
          message.reason === "created" && message.threadId === anchoredA.id
      );
      const anchoredBRes = await createComment(
        room,
        {
          anchor: { x: -5, y: 10, elementId: "anchor-el" },
          body: "Anchored two",
          authorName: "Bob",
        },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(anchoredBRes.status, 201);
      const anchoredB = await readCommentThread(anchoredBRes);
      await nextCommentsMessage(
        socket,
        (message) =>
          message.reason === "created" && message.threadId === anchoredB.id
      );
      const absolute = await createTestCommentThread(room, {
        anchor: { x: 999, y: 888, elementId: null },
        body: "Absolute thread",
        authorName: "Alice",
      });
      await nextCommentsMessage(
        socket,
        (message) =>
          message.reason === "created" && message.threadId === absolute.id
      );

      // A non-deleted element update keeps element-anchored offsets intact.
      socket.sendJson({
        type: "elementChange",
        data: [
          makeElement("anchor-el", {
            version: 2,
            x: 300,
            y: 400,
            isDeleted: false,
          }),
        ],
      });
      await socket.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some(
            (element) =>
              element.id === "anchor-el" &&
              element.version === 2 &&
              element.isDeleted === false
          )
      );
      await socket.expectNoMessage(
        (message) => message.type === "comments",
        150
      );
      const beforeDelete = await readJson<{ threads: CommentThread[] }>(
        await listComments(room)
      );
      const anchoredBefore = beforeDelete.threads.find(
        (thread) => thread.id === anchoredA.id
      );
      assert.deepEqual(anchoredBefore?.anchor, {
        x: 15,
        y: 25,
        elementId: "anchor-el",
      });

      // Rejected stale tombstone does not detach anchors or broadcast.
      socket.sendJson({
        type: "elementChange",
        data: [
          makeElement("anchor-el", {
            version: 1,
            x: 999,
            y: 999,
            isDeleted: true,
          }),
        ],
      });
      await socket.expectNoMessage(
        (message) =>
          message.type === "elementChange" || message.type === "comments",
        200
      );

      // Accepted tombstone detaches every thread anchored to the element.
      socket.sendJson({
        type: "elementChange",
        data: [
          makeElement("anchor-el", {
            version: 3,
            x: 300,
            y: 400,
            isDeleted: true,
          }),
        ],
      });
      await socket.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some(
            (element) =>
              element.id === "anchor-el" &&
              element.version === 3 &&
              element.isDeleted === true
          )
      );
      const movedA = await nextCommentsMessage(
        socket,
        (message) =>
          message.reason === "moved" && message.threadId === anchoredA.id
      );
      const movedB = await nextCommentsMessage(
        socket,
        (message) =>
          message.reason === "moved" && message.threadId === anchoredB.id
      );
      assert.ok(movedA.thread);
      assert.ok(movedB.thread);
      assert.deepEqual(movedA.thread.anchor, {
        x: 315,
        y: 425,
        elementId: null,
      });
      assert.deepEqual(movedB.thread.anchor, {
        x: 295,
        y: 410,
        elementId: null,
      });
      assert.deepEqual(
        movedA.thread.comments.map((comment) => comment.id),
        anchoredA.comments.map((comment) => comment.id)
      );
      assert.deepEqual(
        movedB.thread.comments.map((comment) => comment.id),
        anchoredB.comments.map((comment) => comment.id)
      );
      assert.ok(movedA.thread.updatedAt > anchoredA.updatedAt);
      assert.ok(movedB.thread.updatedAt > anchoredB.updatedAt);
      assert.ok(!JSON.stringify(movedA).includes("authorKeyHash"));
      await socket.expectNoMessage(
        (message) =>
          message.type === "comments" &&
          message.reason === "moved" &&
          message.threadId === absolute.id,
        150
      );

      const afterDelete = await readJson<{ threads: CommentThread[] }>(
        await listComments(room)
      );
      const byId = new Map(
        afterDelete.threads.map((thread) => [thread.id, thread])
      );
      assert.deepEqual(byId.get(anchoredA.id), movedA.thread);
      assert.deepEqual(byId.get(anchoredB.id), movedB.thread);
      assert.deepEqual(byId.get(absolute.id)?.anchor, {
        x: 999,
        y: 888,
        elementId: null,
      });
    },
  },
  {
    name: "comments limits and rate limit: 100 comments/thread, 500 threads, 30 writes/min per IP",
    run: async () => {
      // Reply limit: first comment + 99 replies = 100, next is 409.
      const replyRoom = uniqueRoom("comments-reply-limit");
      const rootThread = await createTestCommentThread(replyRoom, {
        body: "Root comment",
        authorName: "Alice",
      });
      for (let index = 0; index < MAX_COMMENTS_PER_THREAD - 1; index += 1) {
        const reply = await replyComment(
          replyRoom,
          rootThread.id,
          { body: `Reply ${index + 1}`, authorName: "Bob" },
          { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
        );
        assert.equal(reply.status, 201, `reply ${index + 1}`);
        await reply.text();
      }
      const fullThreads = await readJson<{ threads: CommentThread[] }>(
        await listComments(replyRoom)
      );
      assert.equal(
        fullThreads.threads[0].comments.length,
        MAX_COMMENTS_PER_THREAD
      );
      assert.deepEqual(
        fullThreads.threads[0].comments.map((comment) => comment.body).slice(0, 2),
        ["Root comment", "Reply 1"]
      );
      assert.equal(
        fullThreads.threads[0].comments[MAX_COMMENTS_PER_THREAD - 1].body,
        `Reply ${MAX_COMMENTS_PER_THREAD - 1}`
      );
      const overflowReply = await replyComment(
        replyRoom,
        rootThread.id,
        { body: "One reply too many", authorName: "Bob" },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(overflowReply.status, 409);
      assert.equal(
        (await readJson<{ code: string }>(overflowReply)).code,
        "COMMENT_LIMIT"
      );
      const stillFull = await readJson<{ threads: CommentThread[] }>(
        await listComments(replyRoom)
      );
      assert.equal(
        stillFull.threads[0].comments.length,
        MAX_COMMENTS_PER_THREAD
      );

      // Thread limit: 500 threads per room (open + resolved), next is 409.
      const threadRoom = uniqueRoom("comments-thread-limit");
      for (let index = 0; index < MAX_COMMENT_THREADS; index += 1) {
        const created = await createComment(
          threadRoom,
          {
            anchor: commentAnchor(),
            body: `Thread ${index + 1}`,
            authorName: "Alice",
          },
          { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
        );
        assert.equal(created.status, 201, `thread ${index + 1}`);
        await created.text();
      }
      const overflowThread = await createComment(
        threadRoom,
        {
          anchor: commentAnchor(),
          body: "One thread too many",
          authorName: "Alice",
        },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(overflowThread.status, 409);
      assert.equal(
        (await readJson<{ code: string }>(overflowThread)).code,
        "COMMENT_LIMIT"
      );
      const threadList = await readJson<{ threads: CommentThread[] }>(
        await listComments(threadRoom)
      );
      assert.equal(threadList.threads.length, MAX_COMMENT_THREADS);

      // Per-IP+room write rate limit: 30 mutations / 60 s across endpoints.
      const rateRoom = uniqueRoom("comments-rate-limit");
      const rateIp = "10.199.1.1";
      let firstThreadId = "";
      for (let index = 0; index < 29; index += 1) {
        const created = await createComment(
          rateRoom,
          {
            anchor: commentAnchor(),
            body: `Rate thread ${index + 1}`,
            authorName: "Alice",
          },
          { commentKey: COMMENT_KEY_A, clientIp: rateIp }
        );
        assert.equal(created.status, 201, `rate create ${index + 1}`);
        const thread = await readCommentThread(created);
        if (index === 0) {
          firstThreadId = thread.id;
        }
      }
      const thirtieth = await replyComment(
        rateRoom,
        firstThreadId,
        { body: "30th mutation", authorName: "Bob" },
        { commentKey: COMMENT_KEY_B, clientIp: rateIp }
      );
      assert.equal(thirtieth.status, 201);
      await thirtieth.text();

      const blockedCreate = await createComment(
        rateRoom,
        {
          anchor: commentAnchor(),
          body: "Blocked create",
          authorName: "Alice",
        },
        { commentKey: COMMENT_KEY_A, clientIp: rateIp }
      );
      assert.equal(blockedCreate.status, 429);
      const blockedBody = await readJson<{
        code: string;
        retryAfterSeconds?: number;
      }>(blockedCreate);
      assert.equal(blockedBody.code, "RATE_LIMITED");
      assert.ok((blockedBody.retryAfterSeconds ?? 0) >= 1);
      assert.equal(
        blockedCreate.headers.get("retry-after"),
        String(blockedBody.retryAfterSeconds)
      );
      const blockedPatch = await patchCommentThread(
        rateRoom,
        firstThreadId,
        { resolved: true },
        { commentKey: COMMENT_KEY_A, clientIp: rateIp }
      );
      assert.equal(blockedPatch.status, 429);
      assert.equal(
        (await readJson<{ code: string }>(blockedPatch)).code,
        "RATE_LIMITED"
      );
      const otherIpCreate = await createComment(
        rateRoom,
        {
          anchor: commentAnchor(),
          body: "Other IP allowed",
          authorName: "Alice",
        },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(otherIpCreate.status, 201);
      await otherIpCreate.text();
      const rateList = await readJson<{ threads: CommentThread[] }>(
        await listComments(rateRoom)
      );
      assert.equal(rateList.threads.length, 30);
      assert.equal(
        rateList.threads.find((thread) => thread.id === firstThreadId)
          ?.comments.length,
        2
      );
    },
  },
  {
    name: "comments persist across restart with author keys, resolved state and element-anchor index intact",
    run: async () => {
      const room = uniqueRoom("comments-restart");
      const socket = track(await connect(port, room));
      await requestSetup(socket);
      socket.sendJson({
        type: "elementChange",
        data: [makeElement("persist-el", { version: 1, x: 50, y: 60 })],
      });
      await socket.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "persist-el")
      );

      const anchored = await createTestCommentThread(room, {
        anchor: { x: 5, y: 7, elementId: "persist-el" },
        body: "Persisted root",
        authorName: "Alice",
      });
      await nextCommentsMessage(
        socket,
        (message) =>
          message.reason === "created" && message.threadId === anchored.id
      );
      const replyRes = await replyComment(
        room,
        anchored.id,
        { body: "Persisted reply", authorName: "Bob" },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(replyRes.status, 201);
      await nextCommentsMessage(
        socket,
        (message) =>
          message.reason === "replied" && message.threadId === anchored.id
      );
      const resolveRes = await patchCommentThread(
        room,
        anchored.id,
        { resolved: true },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(resolveRes.status, 200);
      const resolvedThread = await readCommentThread(resolveRes);
      assert.equal(resolvedThread.resolved, true);
      assert.equal(resolvedThread.resolvedBy, "Alice");
      await nextCommentsMessage(
        socket,
        (message) =>
          message.reason === "resolved" && message.threadId === anchored.id
      );
      const absolute = await createTestCommentThread(room, {
        anchor: { x: 777, y: 888, elementId: null },
        body: "Persisted absolute",
        authorName: "Bob",
        request: { commentKey: COMMENT_KEY_B },
      });
      await nextCommentsMessage(
        socket,
        (message) =>
          message.reason === "created" && message.threadId === absolute.id
      );

      const beforeText = await (
        await listComments(room)
      ).text();
      assert.ok(!beforeText.includes("authorKeyHash"));
      const beforeRestart = JSON.parse(beforeText) as {
        threads: CommentThread[];
      };
      assert.equal(beforeRestart.threads.length, 2);

      await restartServer();

      const afterText = await (await listComments(room)).text();
      assert.ok(!afterText.includes("authorKeyHash"));
      const afterRestart = JSON.parse(afterText) as {
        threads: CommentThread[];
      };
      assert.deepEqual(afterRestart, beforeRestart);

      const fresh = track(await connect(port, room));
      const setup = await requestSetup(fresh);
      assert.ok(
        setup.data.some(
          (element) =>
            element.id === "persist-el" &&
            element.isDeleted === false &&
            element.version === 1
        )
      );

      // Author-key enforcement still works against persisted comment hashes.
      const wrongKeyEdit = await patchComment(
        room,
        anchored.id,
        anchored.comments[0].id,
        { body: "Wrong key after restart" },
        { commentKey: COMMENT_KEY_B, clientIp: nextCommentIp() }
      );
      assert.equal(wrongKeyEdit.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(wrongKeyEdit)).code,
        "NOT_COMMENT_AUTHOR"
      );
      const rightKeyEdit = await patchComment(
        room,
        anchored.id,
        anchored.comments[0].id,
        { body: "Edited after restart" },
        { commentKey: COMMENT_KEY_A, clientIp: nextCommentIp() }
      );
      assert.equal(rightKeyEdit.status, 200);
      const editedAfterRestart = await readCommentThread(rightKeyEdit);
      assert.equal(
        editedAfterRestart.comments[0].body,
        "Edited after restart"
      );
      assert.equal(typeof editedAfterRestart.comments[0].editedAt, "number");
      const editBroadcast = await nextCommentsMessage(
        fresh,
        (message) =>
          message.reason === "edited" && message.threadId === anchored.id
      );
      assert.deepEqual(editBroadcast.thread, editedAfterRestart);

      // Deleting the element after restart still detaches the persisted anchor
      // (element-id index was rebuilt from storage on load).
      fresh.sendJson({
        type: "elementChange",
        data: [
          makeElement("persist-el", {
            version: 2,
            x: 50,
            y: 60,
            isDeleted: true,
          }),
        ],
      });
      await fresh.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some(
            (element) =>
              element.id === "persist-el" && element.isDeleted === true
          )
      );
      const moved = await nextCommentsMessage(
        fresh,
        (message) =>
          message.reason === "moved" && message.threadId === anchored.id
      );
      assert.deepEqual(moved.thread?.anchor, {
        x: 55,
        y: 67,
        elementId: null,
      });
      const finalList = await readJson<{ threads: CommentThread[] }>(
        await listComments(room)
      );
      assert.deepEqual(
        finalList.threads.find((thread) => thread.id === anchored.id)?.anchor,
        { x: 55, y: 67, elementId: null }
      );
    },
  },
  {
    name: "accounts: magic-link auth, sessions, dashboard rooms, owner grants, rate limits, and forged headers",
    run: async () => {
      // Unique per run: local D1 state can persist between runs.
      const runSeed = Date.now();
      const emailDomain = `run-${runSeed.toString(36)}.example.com`;
      // Rate-limit windows are keyed by IP, so use per-run IPs as well.
      const runIp = (offset: number): string =>
        `10.${Math.floor(runSeed / 250) % 250}.${runSeed % 250}.${offset}`;
      closeAllSockets();
      await server.stop();
      await sleep(500);
      applyAccountsMigrations();
      let nextPort = await getFreePort();
      server = await startDevServer(nextPort, { r2: false, accounts: true });
      port = nextPort;

      // Accounts enabled without Google secrets: health hides Google and the
      // start endpoint reports GOOGLE_NOT_CONFIGURED (magic links still work).
      let base = baseUrl();
      const healthWithoutGoogle = await fetch(`${base}/api/health`);
      assert.equal(healthWithoutGoogle.status, 200);
      assert.deepEqual(await readJson(healthWithoutGoogle), {
        status: "ok",
        fileStorage: false,
        accounts: true,
        google: false,
        magicLink: true,
      });
      const googleNotConfigured = await fetch(
        `${base}/api/auth/google/start`,
        { redirect: "manual" }
      );
      assert.equal(googleNotConfigured.status, 501);
      assert.equal(
        (await readJson<{ code: string }>(googleNotConfigured)).code,
        "GOOGLE_NOT_CONFIGURED"
      );

      // Restart with the local Google OAuth stub configured.
      const googleStub = startGoogleOAuthStub();
      googleOAuthTestBaseUrl = googleStub.baseUrl;
      try {
      closeAllSockets();
      await server.stop();
      await sleep(500);
      installTestSceneCapEnv();
      nextPort = await getFreePort();
      server = await startDevServer(nextPort, { r2: false, accounts: true });
      port = nextPort;
      base = baseUrl();

      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);
      assert.deepEqual(await readJson(health), {
        status: "ok",
        fileStorage: false,
        accounts: true,
        google: true,
        magicLink: true,
      });

      let ipSequence = (runSeed % 200) * 250;
      const nextIp = (): string => {
        ipSequence += 1;
        return `198.18.${Math.floor(ipSequence / 250)}.${(ipSequence % 250) + 1}`;
      };

      const requestMagicLink = (
        email: string,
        options: {
          next?: string;
          ip?: string;
          headers?: Record<string, string>;
        } = {}
      ): Promise<Response> =>
        fetch(`${base}/api/auth/magic-link`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": options.ip ?? nextIp(),
            ...(options.headers ?? {}),
          },
          body: JSON.stringify({
            email,
            ...(options.next !== undefined ? { next: options.next } : {}),
          }),
        });

      interface AccountSession {
        cookie: string;
        user: AccountUser;
        devLink: string;
        token: string;
        redirectLocation: string | null;
      }

      const signIn = async (
        email: string,
        options: { next?: string; ip?: string } = {}
      ): Promise<AccountSession> => {
        const response = await requestMagicLink(email, options);
        assert.equal(response.status, 202, `magic link for ${email}`);
        const body = await readJson<{ ok: boolean; devLink?: string }>(
          response
        );
        assert.equal(body.ok, true);
        assert.ok(body.devLink, "devLink must be present when AUTH_DEV_LINKS=1");
        const devUrl = new URL(body.devLink);
        assert.equal(devUrl.origin, base);
        assert.equal(devUrl.pathname, "/api/auth/verify");
        const token = devUrl.searchParams.get("token");
        assert.ok(token);
        assert.match(token, /^[A-Za-z0-9_-]{43}$/);
        const verify = await fetch(body.devLink, { redirect: "manual" });
        assert.equal(verify.status, 302);
        const redirectLocation = verify.headers.get("location");
        assert.ok(redirectLocation && redirectLocation.startsWith("/"));
        assert.equal(verify.headers.get("cache-control"), "no-store");
        const setCookie = verify.headers.get("set-cookie");
        assert.ok(setCookie);
        assert.match(setCookie, /^exr_session=[A-Za-z0-9_-]{43};/);
        for (const attribute of [
          "Path=/",
          "HttpOnly",
          "SameSite=Lax",
          "Max-Age=2592000",
        ]) {
          assert.ok(setCookie.includes(attribute), `cookie has ${attribute}`);
        }
        assert.ok(!/;\s*Secure/i.test(setCookie), "no Secure on http 127.0.0.1");
        const cookie = setCookie.split(";")[0];
        const me = await fetch(`${base}/api/me`, { headers: { Cookie: cookie } });
        assert.equal(me.status, 200);
        const meBody = await readJson<{ user: AccountUser }>(me);
        return {
          cookie,
          user: meBody.user,
          devLink: body.devLink,
          token,
          redirectLocation,
        };
      };

      // --- validation and CSRF guards -------------------------------------
      const invalidEmail = await requestMagicLink("not-an-email");
      assert.equal(invalidEmail.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(invalidEmail)).code,
        "INVALID_EMAIL"
      );
      const invalidNext = await requestMagicLink(`alice@${emailDomain}`, {
        next: "//evil.example/dashboard",
      });
      assert.equal(invalidNext.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(invalidNext)).code,
        "INVALID_BODY"
      );
      const malformedBody = await fetch(`${base}/api/auth/magic-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not json",
      });
      assert.equal(malformedBody.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(malformedBody)).code,
        "INVALID_BODY"
      );
      const wrongContentType = await fetch(`${base}/api/auth/magic-link`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify({ email: `alice@${emailDomain}` }),
      });
      assert.equal(wrongContentType.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(wrongContentType)).code,
        "INVALID_BODY"
      );
      const crossOriginMagicLink = await fetch(
        `${base}/api/auth/magic-link`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://evil.example",
          },
          body: JSON.stringify({ email: `alice@${emailDomain}` }),
        }
      );
      assert.equal(crossOriginMagicLink.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(crossOriginMagicLink)).code,
        "ORIGIN_NOT_ALLOWED"
      );
      const wrongMethod = await fetch(`${base}/api/me`);
      assert.equal(wrongMethod.status, 401);
      const notAllowedMethod = await fetch(`${base}/api/me`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(notAllowedMethod.status, 405);
      assert.equal(notAllowedMethod.headers.get("allow"), "GET, PATCH");
      await notAllowedMethod.body?.cancel();

      // --- magic-link -> verify -> cookie -> /api/me ----------------------
      const aliceFirst = await signIn(` Alice@${emailDomain.toUpperCase()} `, {
        next: "/excalidraw/demo?x=1",
      });
      assert.equal(aliceFirst.user.email, `alice@${emailDomain}`);
      assert.equal(aliceFirst.user.displayName, null);
      assert.match(aliceFirst.user.id, /^usr_/);
      assert.equal(typeof aliceFirst.user.createdAt, "number");
      assert.equal(aliceFirst.redirectLocation, "/excalidraw/demo?x=1");

      const unauthenticated = await fetch(`${base}/api/me`);
      assert.equal(unauthenticated.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(unauthenticated)).code,
        "UNAUTHENTICATED"
      );
      const badCookie = await fetch(`${base}/api/me`, {
        headers: { Cookie: "exr_session=not-a-token" },
      });
      assert.equal(badCookie.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(badCookie)).code,
        "UNAUTHENTICATED"
      );

      // Reused token -> link_expired.
      const reused = await fetch(aliceFirst.devLink, { redirect: "manual" });
      assert.equal(reused.status, 302);
      assert.equal(reused.headers.get("location"), "/login?error=link_expired");
      // Unknown / malformed tokens -> link_expired.
      for (const badToken of ["bad", "A".repeat(43)]) {
        const badVerify = await fetch(
          `${base}/api/auth/verify?token=${encodeURIComponent(badToken)}`,
          { redirect: "manual" }
        );
        assert.equal(badVerify.status, 302);
        assert.equal(
          badVerify.headers.get("location"),
          "/login?error=link_expired"
        );
      }
      // Expired token (manually expired in local D1) -> link_expired.
      const expiringResponse = await requestMagicLink(`expired@${emailDomain}`);
      assert.equal(expiringResponse.status, 202);
      const expiringBody = await readJson<{ devLink: string }>(
        expiringResponse
      );
      const expiringToken = new URL(expiringBody.devLink).searchParams.get(
        "token"
      );
      assert.ok(expiringToken);
      expireLoginToken(expiringToken);
      const expiredVerify = await fetch(expiringBody.devLink, {
        redirect: "manual",
      });
      assert.equal(expiredVerify.status, 302);
      assert.equal(
        expiredVerify.headers.get("location"),
        "/login?error=link_expired"
      );

      // Invalid verify `next` falls back to the stored next path (no open redirect).
      const nextResponse = await requestMagicLink(`next@${emailDomain}`, {
        next: "/excalidraw/original",
      });
      assert.equal(nextResponse.status, 202);
      const nextBody = await readJson<{ devLink: string }>(nextResponse);
      const nextToken = new URL(nextBody.devLink).searchParams.get("token");
      assert.ok(nextToken);
      const nextVerify = await fetch(
        `${base}/api/auth/verify?token=${encodeURIComponent(nextToken)}&next=${encodeURIComponent("//evil.example")}`,
        { redirect: "manual" }
      );
      assert.equal(nextVerify.status, 302);
      assert.equal(nextVerify.headers.get("location"), "/excalidraw/original");
      const nextCookie = nextVerify.headers.get("set-cookie")?.split(";")[0];
      assert.ok(nextCookie);

      // --- PATCH /api/me, CSRF guard, logout ------------------------------
      const patchMe = (
        cookie: string | undefined,
        body: unknown,
        extraHeaders: Record<string, string> = {}
      ): Promise<Response> =>
        fetch(`${base}/api/me`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...(cookie ? { Cookie: cookie } : {}),
            ...extraHeaders,
          },
          body: JSON.stringify(body),
        });

      const renamed = await patchMe(aliceFirst.cookie, {
        displayName: "  Alice  ",
      });
      assert.equal(renamed.status, 200);
      assert.equal(
        (await readJson<{ user: AccountUser }>(renamed)).user.displayName,
        "Alice"
      );
      const clearName = await patchMe(aliceFirst.cookie, { displayName: null });
      assert.equal(clearName.status, 200);
      assert.equal(
        (await readJson<{ user: AccountUser }>(clearName)).user.displayName,
        null
      );
      for (const invalidBody of [
        { displayName: "a\u0001b" },
        { displayName: "x".repeat(65) },
        {},
        { displayName: 5 },
      ]) {
        const invalidPatch = await patchMe(aliceFirst.cookie, invalidBody);
        assert.equal(invalidPatch.status, 400);
        assert.equal(
          (await readJson<{ code: string }>(invalidPatch)).code,
          "INVALID_BODY"
        );
      }
      const patchNoAuth = await patchMe(undefined, { displayName: "X" });
      assert.equal(patchNoAuth.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(patchNoAuth)).code,
        "UNAUTHENTICATED"
      );
      const patchWrongContentType = await fetch(`${base}/api/me`, {
        method: "PATCH",
        headers: {
          "Content-Type": "text/plain",
          Cookie: aliceFirst.cookie,
        },
        body: JSON.stringify({ displayName: "Alice" }),
      });
      assert.equal(patchWrongContentType.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(patchWrongContentType)).code,
        "INVALID_BODY"
      );
      const patchCrossOrigin = await patchMe(
        aliceFirst.cookie,
        { displayName: "Alice" },
        { Origin: "https://evil.example" }
      );
      assert.equal(patchCrossOrigin.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(patchCrossOrigin)).code,
        "ORIGIN_NOT_ALLOWED"
      );
      const patchSameOrigin = await patchMe(
        aliceFirst.cookie,
        { displayName: "Alice" },
        { Origin: base }
      );
      assert.equal(patchSameOrigin.status, 200);
      assert.equal(
        (await readJson<{ user: AccountUser }>(patchSameOrigin)).user
          .displayName,
        "Alice"
      );

      // Logout clears the cookie and deletes the session.
      const logout = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: aliceFirst.cookie },
      });
      assert.equal(logout.status, 204);
      const clearCookie = logout.headers.get("set-cookie");
      assert.ok(clearCookie);
      assert.ok(clearCookie.startsWith("exr_session=;"));
      assert.ok(clearCookie.includes("Max-Age=0"));
      assert.ok(clearCookie.includes("Path=/"));
      assert.ok(clearCookie.includes("HttpOnly"));
      assert.ok(clearCookie.includes("SameSite=Lax"));
      const afterLogout = await fetch(`${base}/api/me`, {
        headers: { Cookie: aliceFirst.cookie },
      });
      assert.equal(afterLogout.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(afterLogout)).code,
        "UNAUTHENTICATED"
      );
      const logoutAgain = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: aliceFirst.cookie },
      });
      assert.equal(logoutAgain.status, 204);
      const logoutAgainCookie = logoutAgain.headers.get("set-cookie");
      assert.ok(logoutAgainCookie?.startsWith("exr_session=;"));
      assert.ok(logoutAgainCookie.includes("Max-Age=0"));
      await logoutAgain.body?.cancel();
      const logoutNoCookie = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
      });
      assert.equal(logoutNoCookie.status, 204);
      assert.ok(logoutNoCookie.headers.get("set-cookie")?.startsWith("exr_session=;"));
      await logoutNoCookie.body?.cancel();
      const logoutBadCookie = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: "exr_session=not-a-token" },
      });
      assert.equal(logoutBadCookie.status, 204);
      assert.ok(logoutBadCookie.headers.get("set-cookie")?.startsWith("exr_session=;"));
      await logoutBadCookie.body?.cancel();
      const logoutCrossOrigin = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: nextCookie, Origin: "https://evil.example" },
      });
      assert.equal(logoutCrossOrigin.status, 403);
      assert.equal(logoutCrossOrigin.headers.get("set-cookie"), null);
      await logoutCrossOrigin.body?.cancel();
      // Valid session still works after the rejected cross-origin logout.
      const nextMe = await fetch(`${base}/api/me`, {
        headers: { Cookie: nextCookie },
      });
      assert.equal(nextMe.status, 200);
      await nextMe.body?.cancel();
      const nextLogout = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: nextCookie },
      });
      assert.equal(nextLogout.status, 204);
      await nextLogout.body?.cancel();

      // --- dashboard rooms: create, claim, conflict, visit, pin, delete, release
      const alice = await signIn(`alice@${emailDomain}`);
      assert.equal(alice.user.id, aliceFirst.user.id);
      assert.equal(alice.user.displayName, "Alice");
      const bob = await signIn(`bob@${emailDomain}`);
      assert.notEqual(bob.user.id, alice.user.id);

      const meRooms = (
        cookie: string,
        extraHeaders: Record<string, string> = {}
      ): Promise<Response> =>
        fetch(`${base}/api/me/rooms`, {
          headers: { Cookie: cookie, ...extraHeaders },
        });
      const postRoom = (
        cookie: string | undefined,
        body: Record<string, unknown> | undefined,
        extraHeaders: Record<string, string> = {}
      ): Promise<Response> =>
        fetch(`${base}/api/me/rooms`, {
          method: "POST",
          headers: {
            ...(body !== undefined
              ? { "Content-Type": "application/json" }
              : {}),
            ...(cookie ? { Cookie: cookie } : {}),
            ...extraHeaders,
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });

      const initialRooms = await meRooms(alice.cookie);
      assert.equal(initialRooms.status, 200);
      assert.deepEqual(
        (await readJson<{ rooms: DashboardRoom[] }>(initialRooms)).rooms,
        []
      );
      const roomsNoAuth = await fetch(`${base}/api/me/rooms`);
      assert.equal(roomsNoAuth.status, 401);
      await roomsNoAuth.body?.cancel();
      const forgedCreate = await postRoom(
        undefined,
        { name: "Forged" },
        { "x-room-user-id": alice.user.id }
      );
      assert.equal(forgedCreate.status, 401);
      await forgedCreate.body?.cancel();

      const createResponse = await postRoom(alice.cookie, {
        name: "  First Sketch  ",
      });
      assert.equal(createResponse.status, 201);
      const createdRoom = (await readJson<{ room: DashboardRoom }>(
        createResponse
      )).room;
      assert.match(createdRoom.roomId, /^[A-Za-z0-9]{12}$/);
      assert.equal(createdRoom.name, "First Sketch");
      assert.equal(createdRoom.role, "owner");
      assert.equal(createdRoom.pinned, false);
      assert.equal(createdRoom.lastOpenedAt, null);
      assert.equal(typeof createdRoom.createdAt, "number");

      // Already owned by caller -> 200 (idempotent).
      const reclaim = await postRoom(alice.cookie, {
        roomId: createdRoom.roomId,
      });
      assert.equal(reclaim.status, 200);
      const reclaimed = (await readJson<{ room: DashboardRoom }>(reclaim))
        .room;
      assert.equal(reclaimed.createdAt, createdRoom.createdAt);
      assert.equal(reclaimed.role, "owner");
      assert.equal(reclaimed.name, "First Sketch");

      // Owned by someone else -> 409, even with a forged user id header.
      const conflict = await postRoom(
        bob.cookie,
        { roomId: createdRoom.roomId },
        { "x-room-user-id": alice.user.id }
      );
      assert.equal(conflict.status, 409);
      assert.equal(
        (await readJson<{ code: string }>(conflict)).code,
        "ROOM_ALREADY_OWNED"
      );
      const invalidRoomId = await postRoom(alice.cookie, { roomId: "" });
      assert.equal(invalidRoomId.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(invalidRoomId)).code,
        "INVALID_ROOM_ID"
      );

      // Empty body creates a generated room with no name.
      const secondResponse = await postRoom(alice.cookie, undefined);
      assert.equal(secondResponse.status, 201);
      const secondRoom = (await readJson<{ room: DashboardRoom }>(
        secondResponse
      )).room;
      assert.match(secondRoom.roomId, /^[A-Za-z0-9]{12}$/);
      assert.equal(secondRoom.name, null);
      assert.notEqual(secondRoom.roomId, createdRoom.roomId);

      const visitUrl = (roomId: string): string =>
        `${base}/api/me/rooms/${encodeURIComponent(roomId)}/visit`;
      const patchRoomUrl = (roomId: string): string =>
        `${base}/api/me/rooms/${encodeURIComponent(roomId)}`;

      // Bob visits Alice's room -> member membership, lastOpenedAt, name refreshed.
      const bobVisit = await fetch(visitUrl(createdRoom.roomId), {
        method: "PUT",
        headers: { Cookie: bob.cookie },
      });
      assert.equal(bobVisit.status, 204);
      const bobRoomsRes = await meRooms(bob.cookie);
      const bobRooms = (await readJson<{ rooms: DashboardRoom[] }>(bobRoomsRes))
        .rooms;
      assert.equal(bobRooms.length, 1);
      assert.equal(bobRooms[0].roomId, createdRoom.roomId);
      assert.equal(bobRooms[0].role, "member");
      assert.equal(bobRooms[0].name, "First Sketch");
      assert.equal(bobRooms[0].pinned, false);
      assert.equal(typeof bobRooms[0].lastOpenedAt, "number");

      // Alice visits both rooms; second room becomes most recent until pin.
      for (const roomId of [createdRoom.roomId, secondRoom.roomId]) {
        const visit = await fetch(visitUrl(roomId), {
          method: "PUT",
          headers: { Cookie: alice.cookie },
        });
        assert.equal(visit.status, 204);
        await sleep(5);
      }
      const aliceRoomsBeforePin = (
        await readJson<{ rooms: DashboardRoom[] }>(await meRooms(alice.cookie))
      ).rooms;
      assert.deepEqual(
        aliceRoomsBeforePin.map((room) => room.roomId),
        [secondRoom.roomId, createdRoom.roomId]
      );
      for (const room of aliceRoomsBeforePin) {
        assert.equal(room.role, "owner");
        assert.equal(typeof room.lastOpenedAt, "number");
      }

      const pin = await fetch(patchRoomUrl(createdRoom.roomId), {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ pinned: true }),
      });
      assert.equal(pin.status, 200);
      const pinnedRoom = (await readJson<{ room: DashboardRoom }>(pin)).room;
      assert.equal(pinnedRoom.pinned, true);
      assert.equal(pinnedRoom.role, "owner");
      const aliceRoomsAfterPin = (
        await readJson<{ rooms: DashboardRoom[] }>(await meRooms(alice.cookie))
      ).rooms;
      assert.deepEqual(
        aliceRoomsAfterPin.map((room) => room.roomId),
        [createdRoom.roomId, secondRoom.roomId]
      );
      assert.equal(aliceRoomsAfterPin[0].pinned, true);

      const invalidPin = await fetch(patchRoomUrl(createdRoom.roomId), {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ pinned: "yes" }),
      });
      assert.equal(invalidPin.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(invalidPin)).code,
        "INVALID_BODY"
      );
      const missingPin = await fetch(patchRoomUrl(uniqueRoom("not-mine")), {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ pinned: true }),
      });
      assert.equal(missingPin.status, 404);
      await missingPin.body?.cancel();

      const tooLongRoomId = "x".repeat(257);
      for (const [method, url, body] of [
        ["PUT", visitUrl(tooLongRoomId), null],
        [
          "PATCH",
          patchRoomUrl(tooLongRoomId),
          JSON.stringify({ pinned: true }),
        ],
        ["DELETE", patchRoomUrl(tooLongRoomId), null],
      ] as const) {
        const res = await fetch(url, {
          method,
          headers: {
            Cookie: alice.cookie,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body } : {}),
        });
        assert.equal(res.status, 400, `${method} invalid room id`);
        assert.equal(
          (await readJson<{ code: string }>(res)).code,
          "INVALID_ROOM_ID"
        );
      }
      const visitNoAuth = await fetch(visitUrl(createdRoom.roomId), {
        method: "PUT",
      });
      assert.equal(visitNoAuth.status, 401);
      await visitNoAuth.body?.cancel();

      // Owner meta rename updates dashboard names.
      const renameAsOwner = await fetch(roomMetaUrl(createdRoom.roomId), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ name: "Renamed Sketch" }),
      });
      assert.equal(renameAsOwner.status, 200);
      const aliceRenamedRooms = (
        await readJson<{ rooms: DashboardRoom[] }>(await meRooms(alice.cookie))
      ).rooms;
      assert.equal(
        aliceRenamedRooms.find((room) => room.roomId === createdRoom.roomId)
          ?.name,
        "Renamed Sketch"
      );
      const bobRenamedRooms = (
        await readJson<{ rooms: DashboardRoom[] }>(await meRooms(bob.cookie))
      ).rooms;
      assert.equal(
        bobRenamedRooms.find((room) => room.roomId === createdRoom.roomId)
          ?.name,
        "Renamed Sketch"
      );

      // Removing from dashboard keeps ownership unless the owner releases it.
      const bobRemove = await fetch(patchRoomUrl(createdRoom.roomId), {
        method: "DELETE",
        headers: { Cookie: bob.cookie },
      });
      assert.equal(bobRemove.status, 204);
      assert.equal(
        (await readJson<{ rooms: DashboardRoom[] }>(await meRooms(bob.cookie)))
          .rooms.length,
        0
      );
      const bobRelease = await fetch(
        `${patchRoomUrl(createdRoom.roomId)}?release=1`,
        { method: "DELETE", headers: { Cookie: bob.cookie } }
      );
      assert.equal(bobRelease.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(bobRelease)).code,
        "NOT_ROOM_OWNER"
      );

      // Owner removes row without release, then re-claim restores it.
      const aliceRemoveSecond = await fetch(
        patchRoomUrl(secondRoom.roomId),
        { method: "DELETE", headers: { Cookie: alice.cookie } }
      );
      assert.equal(aliceRemoveSecond.status, 204);
      const aliceRoomsAfterRemove = (
        await readJson<{ rooms: DashboardRoom[] }>(await meRooms(alice.cookie))
      ).rooms;
      assert.ok(
        !aliceRoomsAfterRemove.some(
          (room) => room.roomId === secondRoom.roomId
        )
      );
      const reclaimSecond = await postRoom(alice.cookie, {
        roomId: secondRoom.roomId,
      });
      assert.equal(reclaimSecond.status, 200);
      assert.equal(
        (await readJson<{ room: DashboardRoom }>(reclaimSecond)).room.role,
        "owner"
      );

      // Owner release clears ownership; another user can claim the room.
      const aliceRelease = await fetch(
        `${patchRoomUrl(createdRoom.roomId)}?release=1`,
        { method: "DELETE", headers: { Cookie: alice.cookie } }
      );
      assert.equal(aliceRelease.status, 204);
      const aliceRoomsAfterRelease = (
        await readJson<{ rooms: DashboardRoom[] }>(await meRooms(alice.cookie))
      ).rooms;
      assert.ok(
        !aliceRoomsAfterRelease.some(
          (room) => room.roomId === createdRoom.roomId
        )
      );
      const bobClaimAfterRelease = await postRoom(bob.cookie, {
        roomId: createdRoom.roomId,
      });
      assert.equal(bobClaimAfterRelease.status, 201);
      const bobClaimedRoom = (await readJson<{ room: DashboardRoom }>(
        bobClaimAfterRelease
      )).room;
      assert.equal(bobClaimedRoom.role, "owner");
      assert.equal(bobClaimedRoom.name, "Renamed Sketch");

      // --- owner privileges on passphrase-protected link-only room --------
      const ownedResponse = await postRoom(alice.cookie, {
        name: "Owned Live",
      });
      assert.equal(ownedResponse.status, 201);
      const ownedRoom = (await readJson<{ room: DashboardRoom }>(ownedResponse))
        .room;

      const openSocketWithHeaders = async (
        roomId: string,
        headers: Record<string, string>
      ): Promise<TestSocket> => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${port}/api/ws/${encodeURIComponent(roomId)}`,
          { headers } as unknown as string[]
        );
        await new Promise<void>((resolveOpen, rejectOpen) => {
          const timer = setTimeout(
            () => rejectOpen(new Error("Timed out opening WebSocket")),
            5000
          );
          ws.addEventListener(
            "open",
            () => {
              clearTimeout(timer);
              resolveOpen();
            },
            { once: true }
          );
          ws.addEventListener(
            "error",
            () => {
              clearTimeout(timer);
              rejectOpen(new Error("WebSocket connection error"));
            },
            { once: true }
          );
        });
        return track(new TestSocket(ws));
      };

      // Forged x-room-user-id on the upgrade is stripped; cookie identity wins.
      const ownerSocket = await openSocketWithHeaders(ownedRoom.roomId, {
        Cookie: alice.cookie,
        "x-room-user-id": bob.user.id,
      });
      const ownerSetup = await requestSetup(ownerSocket);
      assert.equal(ownerSetup.auth?.role, "editor");
      assert.equal(ownerSetup.auth?.grant, "owner");
      ownerSocket.sendJson({ type: "auth", token: "not-a-passphrase" });
      const ownerAuth = await nextAuthState(ownerSocket, {
        protected: false,
        role: "editor",
      });
      assert.equal(ownerAuth.grant, "owner");

      // Owner sets passphrase with cookie only (no Authorization header).
      const setPassphrase = await fetch(roomAuthUrl(ownedRoom.roomId), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ token: "supersecret" }),
      });
      assert.equal(setPassphrase.status, 200);
      await setPassphrase.body?.cancel();
      const ownerAfterPassphrase = await nextAuthState(ownerSocket, {
        protected: true,
        role: "editor",
      });
      assert.equal(ownerAfterPassphrase.grant, "owner");

      // Non-owner signed-in Bob gets the normal viewer role on protected room,
      // even with a forged owner id header.
      const bobSocket = await openSocketWithHeaders(ownedRoom.roomId, {
        Cookie: bob.cookie,
        "x-room-user-id": alice.user.id,
      });
      const bobSetup = await requestSetup(bobSocket);
      assert.equal(bobSetup.auth?.role, "viewer");
      bobSocket.sendJson({
        type: "elementChange",
        data: [makeElement("bob-forbidden")],
      });
      await expectErrorCode(bobSocket, "READ_ONLY");
      const bobMeta = await fetch(roomMetaUrl(ownedRoom.roomId), {
        headers: { Cookie: bob.cookie },
      });
      assert.equal(bobMeta.status, 200);
      await bobMeta.body?.cancel();
      for (const [url, method, body] of [
        [roomMetaUrl(ownedRoom.roomId), "PUT", { name: "Bob Rename" }],
        [roomAuthUrl(ownedRoom.roomId), "PUT", { token: "bobsecret" }],
        [roomLinkKindUrl(ownedRoom.roomId, "view"), "POST", null],
      ] as const) {
        const denied = await fetch(url, {
          method,
          headers: {
            Cookie: bob.cookie,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        assert.equal(denied.status, 401, `${method} ${url}`);
        assert.equal(
          (await readJson<{ code: string }>(denied)).code,
          "INVALID_TOKEN"
        );
      }

      // Switch to link-only: non-owner socket is closed, owner stays editor.
      const accessChange = await fetch(
        roomAccessUrl(ownedRoom.roomId),
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Cookie: alice.cookie,
          },
          body: JSON.stringify({ viewAccess: "link" }),
        }
      );
      assert.equal(accessChange.status, 200);
      await accessChange.body?.cancel();
      const linksBroadcast = await nextLinks(ownerSocket);
      assert.equal(linksBroadcast.viewAccess, "link");
      await expectErrorCode(bobSocket, "LINK_REQUIRED");
      const bobClose = await bobSocket.waitForClose();
      assert.equal(bobClose.code, 4403);
      assert.equal(bobClose.reason, "LINK_REQUIRED");

      const ownerMetaGet = await fetch(roomMetaUrl(ownedRoom.roomId), {
        headers: { Cookie: alice.cookie },
      });
      assert.equal(ownerMetaGet.status, 200);
      await ownerMetaGet.body?.cancel();
      const ownerMetaRename = await fetch(roomMetaUrl(ownedRoom.roomId), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ name: "Owned Renamed" }),
      });
      assert.equal(ownerMetaRename.status, 200);
      await ownerMetaRename.body?.cancel();
      const ownerViewLink = await fetch(
        roomLinkKindUrl(ownedRoom.roomId, "view"),
        { method: "POST", headers: { Cookie: alice.cookie } }
      );
      assert.equal(ownerViewLink.status, 200);
      await ownerViewLink.body?.cancel();
      const ownerAccess = await fetch(roomAccessUrl(ownedRoom.roomId), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ viewAccess: "link" }),
      });
      assert.equal(ownerAccess.status, 200);
      await ownerAccess.body?.cancel();
      const ownerSnapshotList = await fetch(
        roomSnapshotsUrl(ownedRoom.roomId),
        { headers: { Cookie: alice.cookie } }
      );
      assert.equal(ownerSnapshotList.status, 200);
      await ownerSnapshotList.body?.cancel();
      const ownerSnapshotCreate = await fetch(
        roomSnapshotsUrl(ownedRoom.roomId),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: alice.cookie,
          },
          body: JSON.stringify({ name: "Owner Snapshot" }),
        }
      );
      assert.equal(ownerSnapshotCreate.status, 201);
      const ownerSnapshot = (await readJson<{
        snapshot: { id: string; name: string };
      }>(ownerSnapshotCreate)).snapshot;
      assert.equal(ownerSnapshot.name, "Owner Snapshot");
      const ownerChangePassphrase = await fetch(
        roomAuthUrl(ownedRoom.roomId),
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Cookie: alice.cookie,
          },
          body: JSON.stringify({ token: "newsecret" }),
        }
      );
      assert.equal(ownerChangePassphrase.status, 200);
      await ownerChangePassphrase.body?.cancel();
      const ownerRemovePassphrase = await fetch(
        roomAuthUrl(ownedRoom.roomId),
        { method: "DELETE", headers: { Cookie: alice.cookie } }
      );
      assert.equal(ownerRemovePassphrase.status, 200);
      await ownerRemovePassphrase.body?.cancel();
      const ownerReprotect = await fetch(roomAuthUrl(ownedRoom.roomId), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ token: "supersecret" }),
      });
      assert.equal(ownerReprotect.status, 200);
      await ownerReprotect.body?.cancel();

      // Forged header without a session is stripped: no owner access.
      const forgedMeta = await fetch(roomMetaUrl(ownedRoom.roomId), {
        headers: { "x-room-user-id": alice.user.id },
      });
      assert.equal(forgedMeta.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(forgedMeta)).code,
        "LINK_REQUIRED"
      );
      const bobLinkOnlyMeta = await fetch(roomMetaUrl(ownedRoom.roomId), {
        headers: { Cookie: bob.cookie },
      });
      assert.equal(bobLinkOnlyMeta.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(bobLinkOnlyMeta)).code,
        "LINK_REQUIRED"
      );

      // Owner can still edit over WS on the protected link-only room.
      ownerSocket.sendJson({
        type: "elementChange",
        data: [makeElement("owner-edit")],
      });
      const ownerEdit = await ownerSocket.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "owner-edit")
      );
      assert.equal(ownerEdit.type, "elementChange");
      if (ownerEdit.type === "elementChange") {
        assert.equal(ownerEdit.auth?.role, "editor");
      }

      // Releasing ownership updates live sockets; a pending non-owner socket
      // gains owner access when it claims the room.
      const pendingBobSocket = await openSocketWithHeaders(ownedRoom.roomId, {
        Cookie: bob.cookie,
      });
      pendingBobSocket.sendRaw("setup");
      await expectErrorCode(pendingBobSocket, "LINK_REQUIRED");

      const releaseOwned = await fetch(
        `${patchRoomUrl(ownedRoom.roomId)}?release=1`,
        { method: "DELETE", headers: { Cookie: alice.cookie } }
      );
      assert.equal(releaseOwned.status, 204);
      await expectErrorCode(ownerSocket, "LINK_REQUIRED");
      const ownerClose = await ownerSocket.waitForClose();
      assert.equal(ownerClose.code, 4403);
      assert.equal(ownerClose.reason, "LINK_REQUIRED");

      const bobClaimLive = await postRoom(bob.cookie, {
        roomId: ownedRoom.roomId,
      });
      assert.equal(bobClaimLive.status, 201);
      const bobOwned = (await readJson<{ room: DashboardRoom }>(
        bobClaimLive
      )).room;
      assert.equal(bobOwned.role, "owner");
      assert.equal(bobOwned.name, "Owned Renamed");
      const bobOwnerAuth = await nextAuthState(pendingBobSocket, {
        protected: true,
        role: "editor",
      });
      assert.equal(bobOwnerAuth.grant, "owner");
      const bobOwnerSetup = await requestSetup(pendingBobSocket);
      assert.ok(
        bobOwnerSetup.data.some((element) => element.id === "owner-edit")
      );
      assert.equal(bobOwnerSetup.auth?.role, "editor");
      assert.equal(bobOwnerSetup.auth?.grant, "owner");
      const bobOwnerMeta = await fetch(roomMetaUrl(ownedRoom.roomId), {
        headers: { Cookie: bob.cookie },
      });
      assert.equal(bobOwnerMeta.status, 200);
      await bobOwnerMeta.body?.cancel();

      // --- magic-link rate limits (email and IP windows in D1) -----------
      const emailLimitIp = runIp(77);
      for (let index = 0; index < 5; index += 1) {
        const allowed = await requestMagicLink(`limited@${emailDomain}`, {
          ip: emailLimitIp,
        });
        assert.equal(allowed.status, 202, `email limit request ${index + 1}`);
        await allowed.body?.cancel();
      }
      const emailBlocked = await requestMagicLink(`limited@${emailDomain}`, {
        ip: emailLimitIp,
      });
      assert.equal(emailBlocked.status, 429);
      const emailBlockedBody = await readJson<{
        code: string;
        retryAfterSeconds?: number;
      }>(emailBlocked);
      assert.equal(emailBlockedBody.code, "RATE_LIMITED");
      assert.ok(
        Number(emailBlocked.headers.get("retry-after")) >= 1,
        "Retry-After header on 429"
      );
      assert.ok((emailBlockedBody.retryAfterSeconds ?? 0) >= 1);

      const ipLimitIp = runIp(88);
      for (let index = 0; index < 20; index += 1) {
        const allowed = await requestMagicLink(
          `ip-burst-${index}@${emailDomain}`,
          { ip: ipLimitIp }
        );
        assert.equal(allowed.status, 202, `ip limit request ${index + 1}`);
        await allowed.body?.cancel();
      }
      const ipBlocked = await requestMagicLink(`ip-burst-20@${emailDomain}`, {
        ip: ipLimitIp,
      });
      assert.equal(ipBlocked.status, 429);
      assert.ok(Number(ipBlocked.headers.get("retry-after")) >= 1);
      const ipBlockedBody = await readJson<{
        code: string;
        retryAfterSeconds?: number;
      }>(ipBlocked);
      assert.equal(ipBlockedBody.code, "RATE_LIMITED");
      assert.ok((ipBlockedBody.retryAfterSeconds ?? 0) >= 1);
      const otherIpAllowed = await requestMagicLink(
        `ip-burst-20@${emailDomain}`,
        { ip: runIp(89) }
      );
      assert.equal(otherIpAllowed.status, 202);
      await otherIpAllowed.body?.cancel();

      // --- Google sign-in (OAuth code + PKCE + signed state cookie) ------
      interface GoogleStartInfo {
        location: URL;
        cookiePair: string;
        state: string;
        codeChallenge: string;
        payload: Awaited<ReturnType<typeof verifyOAuthState>>;
      }

      const googleCookies = (
        response: Response
      ): {
        session: string | null;
        oauthValue: string | null;
        oauthCleared: boolean;
        oauthClearHeader: string | null;
      } => {
        const setCookies = response.headers.getSetCookie();
        let session: string | null = null;
        let oauthValue: string | null = null;
        let oauthClearHeader: string | null = null;
        for (const cookie of setCookies) {
          if (cookie.startsWith("exr_session=")) {
            session = cookie.split(";")[0];
          }
          if (cookie.startsWith("exr_oauth=;")) {
            oauthClearHeader = cookie;
          } else if (cookie.startsWith("exr_oauth=")) {
            oauthValue = cookie.split(";")[0];
          }
        }
        return {
          session,
          oauthValue,
          oauthCleared: oauthClearHeader !== null,
          oauthClearHeader,
        };
      };

      const startGoogle = async (
        options: { next?: string } = {}
      ): Promise<GoogleStartInfo> => {
        const query =
          options.next !== undefined
            ? `?next=${encodeURIComponent(options.next)}`
            : "";
        const response = await fetch(
          `${base}/api/auth/google/start${query}`,
          {
            redirect: "manual",
            headers: { "CF-Connecting-IP": nextIp() },
          }
        );
        assert.equal(response.status, 302);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const rawLocation = response.headers.get("location");
        assert.ok(rawLocation);
        const location = new URL(rawLocation);
        const setCookie = response.headers.get("set-cookie");
        assert.ok(setCookie);
        assert.match(setCookie, /^exr_oauth=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+;/);
        for (const attribute of [
          "Path=/api/auth/google",
          "HttpOnly",
          "SameSite=Lax",
          "Max-Age=600",
        ]) {
          assert.ok(
            setCookie.includes(attribute),
            `oauth state cookie has ${attribute}`
          );
        }
        assert.ok(!/;\s*Secure/i.test(setCookie), "no Secure on http 127.0.0.1");
        const cookieValue = setCookie.split(";")[0].slice("exr_oauth=".length);
        const payload = await verifyOAuthState(
          cookieValue,
          TEST_GOOGLE_CLIENT_SECRET,
          Date.now()
        );
        assert.ok(payload, "state cookie verifies");
        return {
          location,
          cookiePair: `exr_oauth=${cookieValue}`,
          state: location.searchParams.get("state") ?? "",
          codeChallenge: location.searchParams.get("code_challenge") ?? "",
          payload,
        };
      };

      const googleCallback = (
        options: {
          code?: string;
          state?: string;
          cookie?: string | null;
          error?: string;
        } = {}
      ): Promise<Response> => {
        const params = new URLSearchParams();
        if (options.code !== undefined) params.set("code", options.code);
        if (options.state !== undefined) params.set("state", options.state);
        if (options.error !== undefined) params.set("error", options.error);
        const headers: Record<string, string> = {
          "CF-Connecting-IP": nextIp(),
        };
        if (options.cookie) headers.Cookie = options.cookie;
        return fetch(
          `${base}/api/auth/google/callback?${params.toString()}`,
          { redirect: "manual", headers }
        );
      };

      const googleClaims = (overrides: {
        sub: string;
        email: string;
        name?: string;
      }): Record<string, unknown> => ({
        iss: "https://accounts.google.com",
        aud: TEST_GOOGLE_CLIENT_ID,
        sub: overrides.sub,
        email: overrides.email,
        email_verified: true,
        ...(overrides.name !== undefined ? { name: overrides.name } : {}),
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      let googleCodeCounter = 0;
      const nextGoogleCode = (): string => {
        googleCodeCounter += 1;
        return `google-code-${runSeed.toString(36)}-${googleCodeCounter}`;
      };

      const googleSignIn = async (
        claims: { sub: string; email: string; name?: string },
        options: { next?: string } = {}
      ): Promise<{
        cookie: string;
        user: AccountUser;
        redirectLocation: string | null;
        start: GoogleStartInfo;
        code: string;
      }> => {
        const start = await startGoogle(options);
        const code = nextGoogleCode();
        googleStub.registerCode(code, googleClaims(claims));
        const callback = await googleCallback({
          code,
          state: start.state,
          cookie: start.cookiePair,
        });
        assert.equal(callback.status, 302);
        const redirectLocation = callback.headers.get("location");
        assert.ok(redirectLocation?.startsWith("/"));
        assert.equal(callback.headers.get("cache-control"), "no-store");
        const cookies = googleCookies(callback);
        assert.ok(cookies.session, "session cookie set");
        assert.equal(cookies.oauthCleared, true, "oauth cookie cleared");
        assert.ok(
          cookies.oauthClearHeader?.includes("Path=/api/auth/google")
        );
        assert.ok(cookies.oauthClearHeader?.includes("Max-Age=0"));
        const me = await fetch(`${base}/api/me`, {
          headers: { Cookie: cookies.session },
        });
        assert.equal(me.status, 200);
        const user = (await readJson<{ user: AccountUser }>(me)).user;
        return {
          cookie: cookies.session,
          user,
          redirectLocation,
          start,
          code,
        };
      };

      // /start redirects to Google with PKCE + state, and sets the signed
      // HttpOnly state cookie for the callback path.
      const firstGoogleStart = await startGoogle({
        next: "/excalidraw/demo?x=1",
      });
      // With AUTH_DEV_LINKS=1 + GOOGLE_OAUTH_TEST_BASE_URL, the authorize
      // endpoint points at the local stub's /auth page.
      assert.equal(
        `${firstGoogleStart.location.origin}${firstGoogleStart.location.pathname}`,
        `${googleStub.baseUrl}/auth`
      );
      assert.equal(
        firstGoogleStart.location.searchParams.get("client_id"),
        TEST_GOOGLE_CLIENT_ID
      );
      assert.equal(
        firstGoogleStart.location.searchParams.get("redirect_uri"),
        `${base}/api/auth/google/callback`
      );
      assert.equal(
        firstGoogleStart.location.searchParams.get("response_type"),
        "code"
      );
      assert.equal(
        firstGoogleStart.location.searchParams.get("scope"),
        "openid email profile"
      );
      assert.equal(
        firstGoogleStart.location.searchParams.get("code_challenge_method"),
        "S256"
      );
      assert.equal(
        firstGoogleStart.location.searchParams.get("prompt"),
        "select_account"
      );
      assert.match(firstGoogleStart.state, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(firstGoogleStart.payload?.state, firstGoogleStart.state);
      assert.equal(firstGoogleStart.payload?.next, "/excalidraw/demo?x=1");
      assert.match(
        firstGoogleStart.payload?.codeVerifier ?? "",
        /^[A-Za-z0-9_-]{43}$/
      );
      assert.equal(
        await computePkceChallenge(
          firstGoogleStart.payload?.codeVerifier ?? ""
        ),
        firstGoogleStart.codeChallenge
      );

      // New Google user: callback creates the account + session and redirects.
      const googleNew = await googleSignIn(
        {
          sub: `google-sub-${runSeed}`,
          email: ` Google.New-${runSeed}@${emailDomain.toUpperCase()} `,
          name: "  Google New  ",
        },
        { next: "/excalidraw/google-room?x=1" }
      );
      assert.equal(
        googleNew.user.email,
        `google.new-${runSeed}@${emailDomain}`
      );
      assert.equal(googleNew.user.displayName, "Google New");
      assert.match(googleNew.user.id, /^usr_/);
      assert.equal(googleNew.redirectLocation, "/excalidraw/google-room?x=1");
      const googleTokenRequest =
        googleStub.tokenRequests[googleStub.tokenRequests.length - 1];
      assert.equal(googleTokenRequest.code, googleNew.code);
      assert.equal(googleTokenRequest.client_id, TEST_GOOGLE_CLIENT_ID);
      assert.equal(googleTokenRequest.client_secret, TEST_GOOGLE_CLIENT_SECRET);
      assert.equal(
        googleTokenRequest.redirect_uri,
        `${base}/api/auth/google/callback`
      );
      assert.equal(googleTokenRequest.grant_type, "authorization_code");
      assert.equal(
        googleTokenRequest.code_verifier,
        googleNew.start.payload?.codeVerifier
      );

      // Same Google subject signs in again: reuses the same user even if the
      // Google email/name claims change.
      const googleReturning = await googleSignIn({
        sub: `google-sub-${runSeed}`,
        email: `different-${runSeed}@${emailDomain}`,
        name: "Different Name",
      });
      assert.equal(googleReturning.user.id, googleNew.user.id);
      assert.equal(googleReturning.user.email, googleNew.user.email);
      assert.equal(googleReturning.user.displayName, "Google New");
      assert.equal(googleReturning.redirectLocation, "/dashboard");
      // Signing out and signing in again uses a fresh session for the same user.
      const googleLogout = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { Cookie: googleReturning.cookie },
      });
      assert.equal(googleLogout.status, 204);
      const googleSignedOut = await fetch(`${base}/api/me`, {
        headers: { Cookie: googleReturning.cookie },
      });
      assert.equal(googleSignedOut.status, 401);

      // Existing magic-link user with the same email is linked, keeping id and
      // saved display name.
      const googleLinked = await googleSignIn({
        sub: `google-link-${runSeed}`,
        email: `ALICE@${emailDomain}`,
        name: "Should Not Overwrite",
      });
      assert.equal(googleLinked.user.id, alice.user.id);
      assert.equal(googleLinked.user.email, alice.user.email);
      assert.equal(googleLinked.user.displayName, "Alice");
      // The linked identity keeps resolving to the same user when the email
      // claim changes later.
      const googleLinkedAgain = await googleSignIn({
        sub: `google-link-${runSeed}`,
        email: `alice-other-${runSeed}@${emailDomain}`,
      });
      assert.equal(googleLinkedAgain.user.id, alice.user.id);

      // Invalid/missing state and Google errors redirect to the login page
      // and clear the state cookie without creating a session.
      const tokenRequestsBeforeErrors = googleStub.tokenRequests.length;
      const badStateStart = await startGoogle();
      const badState = await googleCallback({
        code: nextGoogleCode(),
        state: "B".repeat(43),
        cookie: badStateStart.cookiePair,
      });
      assert.equal(badState.status, 302);
      assert.equal(badState.headers.get("location"), "/login?error=google_failed");
      assert.equal(badState.headers.get("cache-control"), "no-store");
      const badStateCookies = googleCookies(badState);
      assert.equal(badStateCookies.session, null);
      assert.equal(badStateCookies.oauthCleared, true);
      assert.ok(badStateCookies.oauthClearHeader?.includes("Path=/api/auth/google"));
      assert.ok(badStateCookies.oauthClearHeader?.includes("Max-Age=0"));

      const missingCookie = await googleCallback({
        code: nextGoogleCode(),
        state: badStateStart.state,
      });
      assert.equal(missingCookie.status, 302);
      assert.equal(
        missingCookie.headers.get("location"),
        "/login?error=google_failed"
      );
      assert.equal(googleCookies(missingCookie).oauthCleared, true);
      assert.equal(googleCookies(missingCookie).session, null);

      const cancelled = await googleCallback({
        error: "access_denied",
        state: badStateStart.state,
      });
      assert.equal(cancelled.status, 302);
      assert.equal(
        cancelled.headers.get("location"),
        "/login?error=google_cancelled"
      );
      const cancelledCookies = googleCookies(cancelled);
      assert.equal(cancelledCookies.session, null);
      assert.equal(cancelledCookies.oauthCleared, true);
      const providerError = await googleCallback({ error: "server_error" });
      assert.equal(providerError.status, 302);
      assert.equal(
        providerError.headers.get("location"),
        "/login?error=google_failed"
      );
      assert.equal(googleCookies(providerError).oauthCleared, true);
      // Rejected callbacks never reached the token endpoint.
      assert.equal(
        googleStub.tokenRequests.length,
        tokenRequestsBeforeErrors
      );
      } finally {
        googleOAuthTestBaseUrl = null;
        googleStub.stop();
      }
    },
  },
  {
    name: "comments with accounts: signed-in author identity, no-key authors, and owner editor on link-only rooms",
    run: async () => {
      const base = baseUrl();
      const seed = Date.now().toString(36);
      const domain = `comments-${seed}.example.com`;
      const ipBase = (Date.now() % 200) + 1;
      const signIn = async (
        email: string,
        offset: number
      ): Promise<{ cookie: string; user: AccountUser }> => {
        const request = await fetch(`${base}/api/auth/magic-link`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": `198.19.${ipBase}.${offset}`,
          },
          body: JSON.stringify({ email }),
        });
        assert.equal(request.status, 202, `magic link for ${email}`);
        const body = await readJson<{ ok: boolean; devLink?: string }>(request);
        assert.ok(body.devLink, "devLink present when AUTH_DEV_LINKS=1");
        const verify = await fetch(body.devLink, { redirect: "manual" });
        assert.equal(verify.status, 302);
        const setCookie = verify.headers.get("set-cookie");
        assert.ok(setCookie);
        const cookie = setCookie.split(";")[0];
        const me = await fetch(`${base}/api/me`, {
          headers: { Cookie: cookie },
        });
        assert.equal(me.status, 200);
        const user = (await readJson<{ user: AccountUser }>(me)).user;
        return { cookie, user };
      };

      const alice = await signIn(`alice-${seed}@${domain}`, 1);
      const bob = await signIn(`bob-${seed}@${domain}`, 2);

      const patchName = await fetch(`${base}/api/me`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ displayName: "Alice Owner" }),
      });
      assert.equal(patchName.status, 200);
      await patchName.text();

      const room = uniqueRoom("comments-accounts");
      const createRoom = await fetch(`${base}/api/me/rooms`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ roomId: room }),
      });
      assert.equal(createRoom.status, 201);
      await createRoom.text();

      // Anonymous callers still need a comment key; the body userId is ignored.
      const anonNoKey = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "Anonymous",
          authorName: "Anon",
        },
        { clientIp: nextCommentIp() }
      );
      assert.equal(anonNoKey.status, 400);
      assert.equal(
        (await readJson<{ code: string }>(anonNoKey)).code,
        "INVALID_BODY"
      );

      const bobCreateRes = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "Bob signed comment",
          authorName: "Bob Display",
          userId: alice.user.id,
        },
        { cookie: bob.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(bobCreateRes.status, 201);
      const bobThread = await readCommentThread(bobCreateRes);
      assert.deepEqual(bobThread.comments[0].author, {
        name: "Bob Display",
        userId: bob.user.id,
      });
      assert.notEqual(bobThread.comments[0].author.userId, alice.user.id);

      const bobEditRes = await patchComment(
        room,
        bobThread.id,
        bobThread.comments[0].id,
        { body: "Bob edited" },
        { cookie: bob.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(bobEditRes.status, 200);
      const bobEdited = await readCommentThread(bobEditRes);
      assert.equal(bobEdited.comments[0].body, "Bob edited");

      const bobReplyRes = await replyComment(
        room,
        bobThread.id,
        { body: "Bob reply", authorName: "Bob Display" },
        { cookie: bob.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(bobReplyRes.status, 201);
      const bobReplied = await readCommentThread(bobReplyRes);
      assert.deepEqual(bobReplied.comments[1].author, {
        name: "Bob Display",
        userId: bob.user.id,
      });

      // Protect the room: owner keeps editor access with the session cookie.
      const putAuth = await fetch(roomAuthUrl(room), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ token: "comments owner pass" }),
      });
      assert.equal(putAuth.status, 200);
      await putAuth.text();

      // Even owners cannot edit another author's comment body.
      const ownerEditBob = await patchComment(
        room,
        bobThread.id,
        bobThread.comments[0].id,
        { body: "Owner edit" },
        { cookie: alice.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(ownerEditBob.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(ownerEditBob)).code,
        "NOT_COMMENT_AUTHOR"
      );

      // Owner resolves another user's thread with cookie only (no key); the
      // resolver display name comes from the account record.
      const ownerResolve = await patchCommentThread(
        room,
        bobThread.id,
        { resolved: true },
        { cookie: alice.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(ownerResolve.status, 200);
      const ownerResolved = await readCommentThread(ownerResolve);
      assert.equal(ownerResolved.resolved, true);
      assert.equal(ownerResolved.resolvedBy, "Alice Owner");

      // A signed-in viewer can reply without a comment key (protected room
      // public viewing) and the owner can delete the reply as an editor.
      const bobSecondReplyRes = await replyComment(
        room,
        bobThread.id,
        { body: "Bob reply two", authorName: "Bob Display" },
        { cookie: bob.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(bobSecondReplyRes.status, 201);
      const bobSecondReply = await readCommentThread(bobSecondReplyRes);
      const secondReplyId =
        bobSecondReply.comments[bobSecondReply.comments.length - 1].id;
      const ownerDeleteReply = await deleteComment(
        room,
        bobThread.id,
        secondReplyId,
        { cookie: alice.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(ownerDeleteReply.status, 200);
      assert.equal(
        (await readCommentThread(ownerDeleteReply)).comments.length,
        2
      );

      const aliceThreadRes = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "Owner thread",
          authorName: "Alice Owner",
        },
        { cookie: alice.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(aliceThreadRes.status, 201);
      const aliceThread = await readCommentThread(aliceThreadRes);
      assert.deepEqual(aliceThread.comments[0].author, {
        name: "Alice Owner",
        userId: alice.user.id,
      });

      // Non-owner signed-in viewer cannot resolve another user's thread.
      const bobResolveAlice = await patchCommentThread(
        room,
        aliceThread.id,
        { resolved: true },
        { cookie: bob.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(bobResolveAlice.status, 403);
      assert.equal(
        (await readJson<{ code: string }>(bobResolveAlice)).code,
        "NOT_COMMENT_AUTHOR"
      );

      // Switch to link-only: owner retains access with the session cookie;
      // non-owner signed-in users still need a link/passphrase credential.
      const putAccess = await fetch(roomAccessUrl(room), {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ viewAccess: "link" }),
      });
      assert.equal(putAccess.status, 200);
      await putAccess.text();

      const bobLinkOnlyNoCred = await listComments(room, {
        cookie: bob.cookie,
        clientIp: nextCommentIp(),
      });
      assert.equal(bobLinkOnlyNoCred.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(bobLinkOnlyNoCred)).code,
        "LINK_REQUIRED"
      );

      const aliceLinkOnlyList = await listComments(room, {
        cookie: alice.cookie,
        clientIp: nextCommentIp(),
      });
      assert.equal(aliceLinkOnlyList.status, 200);
      assert.equal(
        (await readJson<{ threads: CommentThread[] }>(aliceLinkOnlyList))
          .threads.length,
        2
      );

      const ownerLinkOnlyCreate = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "Owner link-only comment",
          authorName: "Alice Owner",
        },
        { cookie: alice.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(ownerLinkOnlyCreate.status, 201);
      assert.equal(
        (await readCommentThread(ownerLinkOnlyCreate)).comments[0].author
          .userId,
        alice.user.id
      );

      const bobLinkOnlyNoCredCreate = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "Bob without credential",
          authorName: "Bob Display",
        },
        { cookie: bob.cookie, clientIp: nextCommentIp() }
      );
      assert.equal(bobLinkOnlyNoCredCreate.status, 401);
      assert.equal(
        (await readJson<{ code: string }>(bobLinkOnlyNoCredCreate)).code,
        "LINK_REQUIRED"
      );

      // Signed-in identity (cookie) is forwarded even when a passphrase bearer
      // authorizes access on a link-only room.
      const bobPassphraseCreate = await createComment(
        room,
        {
          anchor: commentAnchor(),
          body: "Bob passphrase comment",
          authorName: "Bob Display",
        },
        {
          cookie: bob.cookie,
          bearer: "comments owner pass",
          clientIp: nextCommentIp(),
        }
      );
      assert.equal(bobPassphraseCreate.status, 201);
      assert.deepEqual(
        (await readCommentThread(bobPassphraseCreate)).comments[0].author,
        { name: "Bob Display", userId: bob.user.id }
      );
      const finalList = await readJson<{ threads: CommentThread[] }>(
        await listComments(room, {
          cookie: alice.cookie,
          clientIp: nextCommentIp(),
        })
      );
      assert.equal(finalList.threads.length, 4);
    },
  },
  {
    // Swaps the shared server for one without accounts (accounts disabled path).
    name: "without R2 binding: health reports no file storage, uploads 501, fileRefs rejected, inline sync works",
    run: async () => {
      closeAllSockets();
      await server.stop();
      await sleep(500);
      installTestSceneCapEnv();
      const nextPort = await getFreePort();
      server = await startDevServer(nextPort, { r2: false });
      port = nextPort;

      const health = await fetch(`${baseUrl()}/api/health`);
      assert.equal(health.status, 200);
      assert.deepEqual(await readJson(health), {
        status: "ok",
        fileStorage: false,
        accounts: false,
        google: false,
        magicLink: false,
      });
      for (const [method, path, body] of [
        ["POST", "/api/auth/magic-link", { email: "disabled@example.com" }],
        ["GET", "/api/auth/verify?token=x", null],
        ["POST", "/api/auth/logout", null],
        ["GET", "/api/me", null],
        ["GET", "/api/me/rooms", null],
        ["POST", "/api/me/rooms", {}],
        ["PUT", "/api/me/rooms/some-room/visit", null],
        ["PATCH", "/api/me/rooms/some-room", { pinned: true }],
        ["DELETE", "/api/me/rooms/some-room", null],
      ] as const) {
        const disabled = await fetch(`${baseUrl()}${path}`, {
          method,
          ...(body !== null
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
              }
            : {}),
        });
        assert.equal(disabled.status, 501, `${method} ${path}`);
        const disabledBody = await readJson<{ code: string }>(disabled);
        assert.equal(disabledBody.code, "ACCOUNTS_DISABLED", `${method} ${path}`);
      }

      const room = uniqueRoom("no-r2");
      const upload = await uploadFile(room, "no-r2-file", sampleBytes(3));
      assert.equal(upload.status, 501);
      const uploadBody = await readJson<{ code: string }>(upload);
      assert.equal(uploadBody.code, "FILE_STORAGE_UNAVAILABLE");

      const download = await fetchFile(room, "no-r2-file");
      assert.equal(download.status, 404);
      await download.body?.cancel();

      const a = track(await connect(port, room));
      const b = track(await connect(port, room));
      await requestSetup(a);
      await requestSetup(b);
      a.sendJson({
        type: "elementChange",
        data: [makeElement("no-r2-ref")],
        fileRefs: {
          "no-r2-file": {
            id: "no-r2-file",
            mimeType: "image/png",
            created: 1700000000000,
            size: 32,
            storage: "r2",
          },
        },
      });
      await expectErrorCode(a, "INVALID_FILE_REF");
      await b.expectNoMessage();

      a.sendJson({
        type: "elementChange",
        data: [makeElement("no-r2-inline")],
      });
      const broadcast = await b.nextMessage(
        (message) =>
          message.type === "elementChange" &&
          message.data.some((element) => element.id === "no-r2-inline")
      );
      assert.equal(broadcast.type, "elementChange");
    },
  },
  {
    // wrangler dev exposes the real Workers scheduled handler at /__scheduled
    // when started with --test-scheduled (the Vite dev server does not).
    name: "scheduled account cleanup: expired sessions/tokens/rate limits pruned, live rows and account data kept",
    run: async () => {
      closeAllSockets();
      await server.stop();
      await sleep(500);
      installTestSceneCapEnv();
      applyAccountsMigrations();

      const now = Date.now();
      const seed = `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const userId = `cleanup-user-${seed}`;
      const roomId = `cleanup-room-${seed}`;
      const email = `cleanup-${seed}@example.com`;
      const identitySubject = `cleanup-sub-${seed}`;
      const expiredSession = `cleanup-expired-session-${seed}`;
      const liveSession = `cleanup-live-session-${seed}`;
      const expiredToken = `cleanup-expired-token-${seed}`;
      const usedOldToken = `cleanup-used-old-token-${seed}`;
      const usedRecentToken = `cleanup-used-recent-token-${seed}`;
      const staleLimit = `cleanup-stale-limit-${seed}`;
      const activeLimit = `cleanup-active-limit-${seed}`;
      const liveExpiry = now + 15 * 60 * 1000;

      runWranglerD1(
        [
          "d1",
          "execute",
          "DB",
          "--local",
          "--config",
          "wrangler.accounts.json",
          "--command",
          `INSERT INTO users (id, email, display_name, created_at) VALUES ('${userId}', '${email}', 'Cleanup', 0);
           INSERT INTO rooms (room_id, owner_id, name, created_at, updated_at) VALUES ('${roomId}', '${userId}', 'Cleanup Room', 0, 0);
           INSERT INTO room_members (user_id, room_id, role, last_opened_at, pinned, created_at) VALUES ('${userId}', '${roomId}', 'owner', 0, 0, 0);
           INSERT INTO user_identities (provider, subject, user_id, email, created_at) VALUES ('google', '${identitySubject}', '${userId}', '${email}', 0);
           INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES ('${expiredSession}', '${userId}', 0, 0, 0), ('${liveSession}', '${userId}', 0, ${now + 30 * 24 * 60 * 60 * 1000}, ${now});
           INSERT INTO login_tokens (token_hash, email, next_path, created_at, expires_at, used_at) VALUES ('${expiredToken}', '${email}', '/dashboard', 0, 0, NULL), ('${usedOldToken}', '${email}', '/dashboard', 0, ${liveExpiry}, 0), ('${usedRecentToken}', '${email}', '/dashboard', 0, ${liveExpiry}, ${now});
           INSERT INTO auth_rate_limits (key, window_start, count) VALUES ('${staleLimit}', 0, 5), ('${activeLimit}', ${now}, 5);`,
        ],
        "D1 insert cleanup fixtures"
      );

      const nextPort = await getFreePort();
      const wranglerServer = await startWranglerAccountsServer(nextPort);
      try {
        const scheduledResponse = await fetch(
          `http://127.0.0.1:${nextPort}/__scheduled?cron=${encodeURIComponent("17 3 * * *")}`
        );
        assert.equal(scheduledResponse.status, 200);
        assert.match(await scheduledResponse.text(), /Ran scheduled event/);
        await sleep(500);

        assert.deepEqual(
          queryLocalD1(
            `SELECT token_hash FROM sessions WHERE token_hash IN ('${expiredSession}', '${liveSession}') ORDER BY token_hash`,
            "D1 query cleaned sessions"
          ),
          [{ token_hash: liveSession }]
        );
        assert.deepEqual(
          queryLocalD1(
            `SELECT token_hash FROM login_tokens WHERE token_hash IN ('${expiredToken}', '${usedOldToken}', '${usedRecentToken}') ORDER BY token_hash`,
            "D1 query cleaned login tokens"
          ),
          [{ token_hash: usedRecentToken }]
        );
        assert.deepEqual(
          queryLocalD1(
            `SELECT key FROM auth_rate_limits WHERE key IN ('${staleLimit}', '${activeLimit}') ORDER BY key`,
            "D1 query cleaned rate limits"
          ),
          [{ key: activeLimit }]
        );
        const preserved = queryLocalD1(
          `SELECT (SELECT COUNT(*) FROM users WHERE id = '${userId}') AS users,
                  (SELECT COUNT(*) FROM rooms WHERE room_id = '${roomId}') AS rooms,
                  (SELECT COUNT(*) FROM room_members WHERE user_id = '${userId}' AND room_id = '${roomId}') AS room_members,
                  (SELECT COUNT(*) FROM user_identities WHERE provider = 'google' AND subject = '${identitySubject}') AS user_identities`,
          "D1 query preserved account rows"
        );
        assert.deepEqual(preserved, [
          { users: 1, rooms: 1, room_members: 1, user_identities: 1 },
        ]);
      } finally {
        await wranglerServer.stop();
      }
    },
  },
];

let failed = 0;

try {
  for (const test of tests) {
    try {
      await test.run();
      console.log(`PASS ${test.name}`);
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${test.name}`);
      console.error(error);
    }
  }
} finally {
  closeAllSockets();
  await server.stop();
  restoreDevVars();
  if (!wranglerExistedBefore) {
    rmSync(wranglerDir, { recursive: true, force: true });
  }
}

if (failed > 0) {
  console.error(`\n${failed} integration test(s) failed`);
  console.error(server.output());
  process.exit(1);
}

console.log(`\n${tests.length} integration tests passed`);
process.exit(0);
