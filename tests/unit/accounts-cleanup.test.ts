import { describe, expect, mock, test } from "bun:test";
import type { Database } from "bun:sqlite";
import {
  ACCOUNT_CLEANUP_BATCH_SIZE,
  ACCOUNT_CLEANUP_MAX_BATCHES,
  LOGIN_TOKEN_CLEANUP_GRACE_MS,
  RATE_LIMIT_RETENTION_MS,
  runAccountCleanup,
} from "../../src/worker/accounts/cleanup";
import type { AccountDb } from "../../src/worker/accounts/store";
import { createTestAccountDb } from "./test-d1";

// The Worker entry imports the Durable Object class, which extends the
// Workers-only DurableObject base; stub it so the scheduled handler can be
// imported under Bun.
mock.module("cloudflare:workers", () => ({
  DurableObject: class {},
}));
const { scheduled } = (await import("../../src/worker/index")) as typeof import("../../src/worker/index");

const NOW = 1_800_000_000_000;

const insertSession = (
  raw: Database,
  tokenHash: string,
  expiresAt: number,
  userId = "usr_cleanup"
): void => {
  raw
    .prepare(
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)"
    )
    .run(tokenHash, userId, expiresAt - 1000, expiresAt, expiresAt - 1000);
};

const insertLoginToken = (
  raw: Database,
  tokenHash: string,
  options: {
    email?: string;
    expiresAt: number;
    usedAt?: number | null;
  }
): void => {
  raw
    .prepare(
      "INSERT INTO login_tokens (token_hash, email, next_path, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .run(
      tokenHash,
      options.email ?? "hidden@example.com",
      "/dashboard",
      options.expiresAt - 1000,
      options.expiresAt,
      options.usedAt ?? null
    );
};

const insertRateLimit = (
  raw: Database,
  key: string,
  windowStart: number,
  count = 1
): void => {
  raw
    .prepare(
      "INSERT INTO auth_rate_limits (key, window_start, count) VALUES (?, ?, ?)"
    )
    .run(key, windowStart, count);
};

const countRows = (raw: Database, table: string): number => {
  const row = raw
    .query(`SELECT COUNT(*) AS count FROM ${table}`)
    .get() as { count: number };
  return row.count;
};

const captureConsole = async (
  run: () => Promise<void>
): Promise<{
  logs: Record<string, unknown>[];
  errors: Record<string, unknown>[];
}> => {
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    await run();
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
  return {
    logs: logs.map((line) => JSON.parse(line) as Record<string, unknown>),
    errors: errors.map((line) => JSON.parse(line) as Record<string, unknown>),
  };
};

describe("account cleanup", () => {
  test("sessions: deletes expires_at <= now and keeps live sessions", async () => {
    const { db, raw } = createTestAccountDb();
    insertSession(raw, "expired-before", NOW - 1);
    insertSession(raw, "expired-at-now", NOW);
    insertSession(raw, "live-after", NOW + 1);

    const { logs } = await captureConsole(async () => {
      const result = await runAccountCleanup(db, NOW);
      expect(result).toEqual({
        sessions: 2,
        loginTokens: 0,
        authRateLimits: 0,
      });
    });

    const remaining = raw
      .query("SELECT token_hash FROM sessions ORDER BY token_hash")
      .all() as Array<{ token_hash: string }>;
    expect(remaining.map((row) => row.token_hash)).toEqual(["live-after"]);
    expect(logs).toEqual([
      {
        event: "cleanup.done",
        sessions: 2,
        loginTokens: 0,
        authRateLimits: 0,
      },
    ]);
  });

  test("login tokens: expired and used rules use the 1-day grace boundary", async () => {
    const { db, raw } = createTestAccountDb();
    const cutoff = NOW - LOGIN_TOKEN_CLEANUP_GRACE_MS;
    const liveExpiry = NOW + 60_000;

    // Expiry rule: expires_at <= now - grace is deleted.
    insertLoginToken(raw, "expired-before-cutoff", {
      expiresAt: cutoff - 1,
    });
    insertLoginToken(raw, "expired-at-cutoff", { expiresAt: cutoff });
    insertLoginToken(raw, "expired-after-cutoff", { expiresAt: cutoff + 1 });

    // Used rule: used_at <= now - grace is deleted even while unexpired.
    insertLoginToken(raw, "used-before-cutoff", {
      expiresAt: liveExpiry,
      usedAt: cutoff - 1,
    });
    insertLoginToken(raw, "used-at-cutoff", {
      expiresAt: liveExpiry,
      usedAt: cutoff,
    });
    insertLoginToken(raw, "used-after-cutoff", {
      expiresAt: liveExpiry,
      usedAt: cutoff + 1,
    });

    // Unused, unexpired token survives.
    insertLoginToken(raw, "fresh-unused", { expiresAt: liveExpiry });

    const { logs } = await captureConsole(async () => {
      const result = await runAccountCleanup(db, NOW);
      expect(result.loginTokens).toBe(4);
    });

    const remaining = raw
      .query("SELECT token_hash FROM login_tokens ORDER BY token_hash")
      .all() as Array<{ token_hash: string }>;
    expect(remaining.map((row) => row.token_hash)).toEqual([
      "expired-after-cutoff",
      "fresh-unused",
      "used-after-cutoff",
    ]);
    // Only counts are logged, never token hashes or emails.
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain("hidden@example.com");
    expect(serialized).not.toContain("used-at-cutoff");
  });

  test("rate limits: deletes rows strictly older than longest window plus margin", async () => {
    const { db, raw } = createTestAccountDb();
    const cutoff = NOW - RATE_LIMIT_RETENTION_MS;

    insertRateLimit(raw, "older", cutoff - 1, 5);
    insertRateLimit(raw, "boundary", cutoff, 5);
    insertRateLimit(raw, "newer", cutoff + 1, 5);
    insertRateLimit(raw, "active", NOW, 5);

    const { logs } = await captureConsole(async () => {
      const result = await runAccountCleanup(db, NOW);
      expect(result.authRateLimits).toBe(1);
    });

    const remaining = raw
      .query("SELECT key FROM auth_rate_limits ORDER BY key")
      .all() as Array<{ key: string }>;
    expect(remaining.map((row) => row.key)).toEqual([
      "active",
      "boundary",
      "newer",
    ]);
    expect(logs).toEqual([
      {
        event: "cleanup.done",
        sessions: 0,
        loginTokens: 0,
        authRateLimits: 1,
      },
    ]);
  });

  test("never deletes users, rooms, room_members, or user_identities", async () => {
    const { db, raw } = createTestAccountDb();
    raw
      .prepare(
        "INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, ?, ?)"
      )
      .run("usr_old", "old@example.com", "Old", 0);
    raw
      .prepare(
        "INSERT INTO rooms (room_id, owner_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
      .run("old-room", "usr_old", "Old Room", 0, 0);
    raw
      .prepare(
        "INSERT INTO room_members (user_id, room_id, role, last_opened_at, pinned, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run("usr_old", "old-room", "owner", 0, 0, 0);
    raw
      .prepare(
        "INSERT INTO user_identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)"
      )
      .run("google", "sub-old", "usr_old", "old@example.com", 0);
    insertSession(raw, "expired", 0, "usr_old");
    insertLoginToken(raw, "expired", { expiresAt: 0 });
    insertRateLimit(raw, "stale", 0);

    const { logs } = await captureConsole(async () => {
      const result = await runAccountCleanup(db, NOW);
      expect(result).toEqual({
        sessions: 1,
        loginTokens: 1,
        authRateLimits: 1,
      });
    });

    expect(countRows(raw, "users")).toBe(1);
    expect(countRows(raw, "rooms")).toBe(1);
    expect(countRows(raw, "room_members")).toBe(1);
    expect(countRows(raw, "user_identities")).toBe(1);
    expect(countRows(raw, "sessions")).toBe(0);
    expect(countRows(raw, "login_tokens")).toBe(0);
    expect(countRows(raw, "auth_rate_limits")).toBe(0);
    expect(logs).toHaveLength(1);
  });

  test("deletes across more than one bounded batch until drained", async () => {
    const { db, raw } = createTestAccountDb();
    for (let index = 0; index < 5; index += 1) {
      insertSession(raw, `expired-${index}`, NOW - 100 - index);
    }
    insertSession(raw, "live", NOW + 100);

    const { logs } = await captureConsole(async () => {
      const result = await runAccountCleanup(db, NOW, {
        batchSize: 2,
        maxBatches: 20,
      });
      expect(result.sessions).toBe(5);
    });

    expect(countRows(raw, "sessions")).toBe(1);
    expect(logs[0]).toEqual({
      event: "cleanup.done",
      sessions: 5,
      loginTokens: 0,
      authRateLimits: 0,
    });
  });

  test("stops at the per-table batch cap and leaves remaining rows for the next run", async () => {
    const { db, raw } = createTestAccountDb();
    const cutoff = NOW - LOGIN_TOKEN_CLEANUP_GRACE_MS;
    for (let index = 0; index < 12; index += 1) {
      insertSession(raw, `expired-session-${index}`, NOW - 1);
      insertLoginToken(raw, `expired-token-${index}`, {
        expiresAt: cutoff - 1,
      });
    }

    const { logs } = await captureConsole(async () => {
      const result = await runAccountCleanup(db, NOW, {
        batchSize: 5,
        maxBatches: 2,
      });
      expect(result).toEqual({
        sessions: 10,
        loginTokens: 10,
        authRateLimits: 0,
      });
    });

    expect(countRows(raw, "sessions")).toBe(2);
    expect(countRows(raw, "login_tokens")).toBe(2);
    expect(logs).toHaveLength(1);

    // A follow-up run drains the rest.
    await captureConsole(async () => {
      const result = await runAccountCleanup(db, NOW, {
        batchSize: 5,
        maxBatches: 2,
      });
      expect(result).toEqual({
        sessions: 2,
        loginTokens: 2,
        authRateLimits: 0,
      });
    });
    expect(countRows(raw, "sessions")).toBe(0);
    expect(countRows(raw, "login_tokens")).toBe(0);
  });

  test("default cap is 20 batches of 500 rows per table", async () => {
    const { db, raw } = createTestAccountDb();
    const total = ACCOUNT_CLEANUP_BATCH_SIZE * ACCOUNT_CLEANUP_MAX_BATCHES + 3;
    raw.exec("BEGIN");
    for (let index = 0; index < total; index += 1) {
      insertSession(raw, `expired-${index}`, NOW - 1);
    }
    raw.exec("COMMIT");

    await captureConsole(async () => {
      const result = await runAccountCleanup(db, NOW);
      expect(result.sessions).toBe(
        ACCOUNT_CLEANUP_BATCH_SIZE * ACCOUNT_CLEANUP_MAX_BATCHES
      );
    });

    expect(countRows(raw, "sessions")).toBe(3);
  });

  test("a failing table logs cleanup.failed and other tables still clean", async () => {
    const { db, raw } = createTestAccountDb();
    insertSession(raw, "expired-session", NOW - 1);
    insertLoginToken(raw, "expired-token", {
      email: "secret@example.com",
      expiresAt: 0,
    });
    insertRateLimit(raw, "stale-limit", 0);

    const failingDb: AccountDb = {
      prepare(query: string) {
        if (query.includes("FROM sessions")) {
          throw new Error("sessions unavailable");
        }
        return db.prepare(query);
      },
    };

    const { logs, errors } = await captureConsole(async () => {
      const result = await runAccountCleanup(failingDb, NOW);
      expect(result).toEqual({
        sessions: 0,
        loginTokens: 1,
        authRateLimits: 1,
      });
    });

    expect(countRows(raw, "sessions")).toBe(1);
    expect(countRows(raw, "login_tokens")).toBe(0);
    expect(countRows(raw, "auth_rate_limits")).toBe(0);
    expect(errors).toEqual([
      {
        event: "cleanup.failed",
        table: "sessions",
        error: "sessions unavailable",
      },
    ]);
    expect(logs).toEqual([
      {
        event: "cleanup.done",
        sessions: 0,
        loginTokens: 1,
        authRateLimits: 1,
      },
    ]);
    const serialized = JSON.stringify({ logs, errors });
    expect(serialized).not.toContain("secret@example.com");
    expect(serialized).not.toContain("expired-token");
  });
});

describe("scheduled account cleanup handler", () => {
  const makeController = (
    scheduledTime = NOW
  ): ScheduledController =>
    ({
      scheduledTime,
      cron: "17 3 * * *",
      noRetry() {},
    }) as unknown as ScheduledController;

  const makeContext = (
    waiting: Promise<unknown>[]
  ): ExecutionContext =>
    ({
      waitUntil(promise: Promise<unknown>) {
        waiting.push(promise);
      },
      passThroughOnException() {},
    }) as unknown as ExecutionContext;

  test("logs cleanup.skipped and returns when DB is absent", async () => {
    const waiting: Promise<unknown>[] = [];
    const { logs, errors } = await captureConsole(async () => {
      await scheduled(
        makeController(),
        {} as unknown as Env,
        makeContext(waiting)
      );
    });
    expect(waiting).toHaveLength(0);
    expect(errors).toEqual([]);
    expect(logs).toEqual([
      { event: "cleanup.skipped", reason: "accounts_disabled" },
    ]);
  });

  test("runs cleanup through ctx.waitUntil when DB is present", async () => {
    const { db, raw } = createTestAccountDb();
    insertSession(raw, "expired-before", NOW - 1);
    insertSession(raw, "live-after", NOW + 1);
    const waiting: Promise<unknown>[] = [];

    const { logs, errors } = await captureConsole(async () => {
      await scheduled(
        makeController(NOW),
        { DB: db } as unknown as Env,
        makeContext(waiting)
      );
      expect(waiting).toHaveLength(1);
      await Promise.all(waiting);
    });

    expect(errors).toEqual([]);
    expect(countRows(raw, "sessions")).toBe(1);
    expect(logs).toEqual([
      {
        event: "cleanup.done",
        sessions: 1,
        loginTokens: 0,
        authRateLimits: 0,
      },
    ]);
  });
});
