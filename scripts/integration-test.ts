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
  rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  PROTOCOL_LIMITS,
  type ServerMessage,
  type SyncElement,
} from "../src/types/event.schema";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerDir = resolve(repoRoot, ".wrangler");
const doStateDir = resolve(
  wranglerDir,
  "state/v3/do/excalidraw-demo-ExcalidrawWebSocketServer"
);
const wranglerExistedBefore = existsSync(wranglerDir);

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

const startDevServer = async (port: number): Promise<DevServer> => {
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

interface Waiter {
  predicate: (message: ServerMessage) => boolean;
  deliver: (message: ServerMessage) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

class TestSocket {
  private readonly messages: ServerMessage[] = [];
  private readonly waiters: Waiter[] = [];
  private readonly ws: WebSocket;

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        return;
      }
      try {
        const parsed = JSON.parse(event.data) as ServerMessage;
        this.onMessage(parsed);
      } catch {
        // ignore unparseable frames
      }
    });
  }

  private onMessage(message: ServerMessage): void {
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
    predicate: (message: ServerMessage) => boolean = () => true,
    timeoutMs = 3000
  ): Promise<ServerMessage> {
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
    predicate: (message: ServerMessage) => boolean = () => true,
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
  roomId: string
): Promise<TestSocket> => {
  const ws = new WebSocket(
    `ws://127.0.0.1:${port}/api/ws/${encodeURIComponent(roomId)}`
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
  return new TestSocket(ws);
};

type ElementChangeMessage = Extract<
  ServerMessage,
  { type: "elementChange" }
>;

const requestSetup = async (
  socket: TestSocket
): Promise<ElementChangeMessage> => {
  socket.sendRaw("setup");
  const message = await socket.nextMessage(
    (candidate) => candidate.type === "elementChange"
  );
  assert.equal(message.type, "elementChange");
  return message;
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
