import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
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
import {
  MAX_CONNECTIONS_PER_ROOM,
  MAX_ROOM_NAME_LENGTH,
  MAX_UPLOAD_FILE_BYTES,
  PASSPHRASE_MAX_LENGTH,
  PROTOCOL_LIMITS,
  type AuthStateMessage,
  type ServerMessage,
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
const devVarsPath = resolve(repoRoot, ".dev.vars");
const originalDevVars = existsSync(devVarsPath)
  ? readFileSync(devVarsPath, "utf8")
  : null;
const installTestSceneCapEnv = (): void => {
  const lines = (originalDevVars ?? "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*MAX_SCENE_BYTES\s*=/.test(line));
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  lines.push(`MAX_SCENE_BYTES=${TEST_SCENE_CAP_BYTES}`);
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
  options: { r2?: boolean } = {}
): Promise<DevServer> => {
  const r2 = options.r2 ?? true;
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

      const both = (message: ServerMessage): boolean =>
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

      const winner = (message: ServerMessage): boolean =>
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
      const versionWinner = (message: ServerMessage): boolean =>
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
      const created = (message: ServerMessage): boolean =>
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
      const deleted = (message: ServerMessage): boolean =>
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
      const broadcast = (message: ServerMessage): boolean =>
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
      const first = (message: ServerMessage): boolean =>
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
      assert.deepEqual(await readJson(health), { status: "ok", fileStorage: true });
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
    // Must stay last: it swaps the shared server for one without R2.
    name: "without R2 binding: health reports no file storage, uploads 501, fileRefs rejected, inline sync works",
    run: async () => {
      closeAllSockets();
      await server.stop();
      await sleep(500);
      const nextPort = await getFreePort();
      server = await startDevServer(nextPort, { r2: false });
      port = nextPort;

      const health = await fetch(`${baseUrl()}/api/health`);
      assert.equal(health.status, 200);
      assert.deepEqual(await readJson(health), {
        status: "ok",
        fileStorage: false,
      });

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
