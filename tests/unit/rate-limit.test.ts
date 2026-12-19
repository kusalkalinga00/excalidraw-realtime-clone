import { describe, expect, test } from "bun:test";
import {
  AUTH_IP_RATE_LIMIT,
  AUTH_SOCKET_RATE_LIMIT,
  UPLOAD_IP_RATE_LIMIT,
  WS_RATE_LIMIT,
} from "../../src/types/event.schema";
import {
  checkFixedWindowLimit,
  consumeSocketRateBudget,
  consumeTokenBucket,
  createFixedWindowState,
  createSocketAttachmentState,
  createSocketRateBuckets,
  createTokenBucket,
  getFixedWindowRetryAfterMs,
  getMessageTokenCost,
  isFixedWindowExpired,
  isSocketAttachmentState,
  pruneFixedWindowMap,
  recordFixedWindowAttempt,
  recordFixedWindowMapAttempt,
  refillTokenBucket,
  tryConsumeFixedWindow,
  tryConsumeFixedWindowMap,
} from "../../src/worker/rate-limit";

describe("token bucket", () => {
  test("starts full and consumes with injected clock refills", () => {
    let now = 0;
    const bucket = createTokenBucket(10, now);
    expect(bucket.tokens).toBe(10);

    const first = consumeTokenBucket(bucket, 10, 5, now, 7);
    expect(first.allowed).toBe(true);
    expect(first.state.tokens).toBe(3);
    expect(first.retryAfterMs).toBe(0);

    // 400ms at 5 tokens/sec adds 2 tokens.
    now += 400;
    const refilled = refillTokenBucket(first.state, 10, 5, now);
    expect(refilled.tokens).toBeCloseTo(5, 5);
    expect(refilled.lastRefillMs).toBe(now);

    // Refill is capped at capacity.
    const capped = refillTokenBucket(refilled, 10, 5, now + 60_000);
    expect(capped.tokens).toBe(10);
  });

  test("rejects insufficient tokens without subtracting and reports retry", () => {
    const bucket = { tokens: 2, lastRefillMs: 1000 };
    const result = consumeTokenBucket(bucket, 10, 10, 1000, 7);
    expect(result.allowed).toBe(false);
    expect(result.retryAfterMs).toBe(500);
    expect(result.state.tokens).toBe(2);

    // Rejection does not consume; a smaller cost still succeeds at same time.
    const smaller = consumeTokenBucket(bucket, 10, 10, 1000, 2);
    expect(smaller.allowed).toBe(true);
    expect(smaller.state.tokens).toBe(0);
  });

  test("handles clock moving backwards safely", () => {
    const bucket = { tokens: 4, lastRefillMs: 5000 };
    const result = consumeTokenBucket(bucket, 10, 10, 4000, 1);
    expect(result.allowed).toBe(true);
    expect(result.state.tokens).toBe(3);
    expect(result.state.lastRefillMs).toBe(5000);
  });
});

describe("socket rate budget", () => {
  test("consumes message and byte buckets atomically", () => {
    const now = 10_000;
    const buckets = createSocketRateBuckets(now);
    expect(buckets.message.tokens).toBe(WS_RATE_LIMIT.messageCapacity);
    expect(buckets.byte.tokens).toBe(WS_RATE_LIMIT.byteCapacity);

    const result = consumeSocketRateBudget(buckets, 5, 1024, now);
    expect(result.allowed).toBe(true);
    expect(result.buckets.message.tokens).toBe(
      WS_RATE_LIMIT.messageCapacity - 5
    );
    expect(result.buckets.byte.tokens).toBe(
      WS_RATE_LIMIT.byteCapacity - 1024
    );
  });

  test("rejects budget without consuming either bucket and reports max retry", () => {
    const now = 1000;
    const buckets = {
      message: { tokens: 100, lastRefillMs: now },
      byte: { tokens: 10, lastRefillMs: now },
    };
    const result = consumeSocketRateBudget(buckets, 5, 2048, now);
    expect(result.allowed).toBe(false);
    expect(result.buckets).toBe(buckets);
    // Byte deficit 2038 at 1MiB/s => ~2ms.
    expect(result.retryAfterMs).toBeGreaterThan(0);
    expect(result.retryAfterMs).toBeLessThanOrEqual(10);
  });

  test("classifies expensive frames before parsing and charges base cost otherwise", () => {
    expect(getMessageTokenCost("setup")).toBe(1);
    expect(
      getMessageTokenCost(
        JSON.stringify({ type: "pointer", data: { userId: "u", x: 0, y: 0 } })
      )
    ).toBe(1);
    expect(
      getMessageTokenCost(
        JSON.stringify({ type: "elementChange", data: [] })
      )
    ).toBe(WS_RATE_LIMIT.elementChangeMessageCost);
    expect(
      getMessageTokenCost(JSON.stringify({ type: "auth", token: "secret" }))
    ).toBe(WS_RATE_LIMIT.authMessageCost);
    expect(getMessageTokenCost("{not-json")).toBe(1);
    // Escaped user data does not spoof the expensive classifier.
    expect(
      getMessageTokenCost(
        JSON.stringify({
          type: "pointer",
          data: { userId: 'x"type":"elementChange"', x: 0, y: 0 },
        })
      )
    ).toBe(1);
  });

  test("a burst of elementChange frames exhausts capacity at the configured cost", () => {
    const now = 0;
    let buckets = createSocketRateBuckets(now);
    let accepted = 0;
    for (let i = 0; i < 100; i += 1) {
      const result = consumeSocketRateBudget(
        buckets,
        WS_RATE_LIMIT.elementChangeMessageCost,
        1,
        now
      );
      if (!result.allowed) {
        break;
      }
      accepted += 1;
      buckets = result.buckets;
    }
    expect(accepted).toBe(
      Math.floor(
        WS_RATE_LIMIT.messageCapacity / WS_RATE_LIMIT.elementChangeMessageCost
      )
    );
    // After a full second, refill allows one more at least.
    const later = consumeSocketRateBudget(
      buckets,
      WS_RATE_LIMIT.elementChangeMessageCost,
      1,
      now + 1000
    );
    expect(later.allowed).toBe(true);
  });

  test("sustains max-rate scene sync plus pointer traffic without rate limiting", () => {
    // Client throttle allows up to 20 elementChange/s (50ms) and ~30
    // pointer frames/s. Simulate 10 seconds of that sustained mix.
    let now = 0;
    let buckets = createSocketRateBuckets(now);
    let elementChangesSent = 0;
    let pointersSent = 0;
    const totalFrames = 500;
    for (let frame = 0; frame < totalFrames; frame += 1) {
      now = Math.round((frame * 1000) / 50);
      const isElementChange = frame % 5 < 2;
      const cost = isElementChange
        ? WS_RATE_LIMIT.elementChangeMessageCost
        : 1;
      const result = consumeSocketRateBudget(buckets, cost, 64, now);
      expect(result.allowed).toBe(true);
      buckets = result.buckets;
      if (isElementChange) {
        elementChangesSent += 1;
      } else {
        pointersSent += 1;
      }
    }
    expect(elementChangesSent).toBe(200);
    expect(pointersSent).toBe(300);
    expect(now).toBe(9_980);
  });
});

describe("fixed window throttling", () => {
  test("tracks attempts within window and resets after expiry", () => {
    const windowMs = 60_000;
    let now = 1000;
    let state = createFixedWindowState(now);
    for (let i = 0; i < 5; i += 1) {
      expect(checkFixedWindowLimit(state, 5, windowMs, now).blocked).toBe(false);
      state = recordFixedWindowAttempt(state, windowMs, now);
    }
    const blocked = checkFixedWindowLimit(state, 5, windowMs, now);
    expect(blocked.blocked).toBe(true);
    expect(blocked.retryAfterMs).toBe(60_000);
    expect(getFixedWindowRetryAfterMs(state, windowMs, now + 10_000)).toBe(
      50_000
    );

    now += windowMs;
    expect(isFixedWindowExpired(state, windowMs, now)).toBe(true);
    expect(checkFixedWindowLimit(state, 5, windowMs, now).blocked).toBe(false);
    const next = recordFixedWindowAttempt(state, windowMs, now);
    expect(next).toEqual({ count: 1, windowStartMs: now });
  });

  test("tryConsumeFixedWindow enforces max attempts and retry", () => {
    const limit = UPLOAD_IP_RATE_LIMIT.maxUploads;
    const windowMs = UPLOAD_IP_RATE_LIMIT.windowMs;
    const now = 5000;
    let state = undefined as ReturnType<typeof createFixedWindowState> | undefined;
    for (let i = 0; i < limit; i += 1) {
      const result = tryConsumeFixedWindow(state, limit, windowMs, now);
      expect(result.allowed).toBe(true);
      state = result.state;
    }
    const denied = tryConsumeFixedWindow(state, limit, windowMs, now + 1500);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBe(windowMs - 1500);
    const renewed = tryConsumeFixedWindow(state, limit, windowMs, now + windowMs);
    expect(renewed.allowed).toBe(true);
    expect(renewed.state.count).toBe(1);
  });

  test("fixed window map prunes expired entries and caps size", () => {
    const map = new Map<string, { count: number; windowStartMs: number }>();
    const windowMs = 60_000;
    const now = 100_000;
    map.set("expired", { count: 5, windowStartMs: now - 60_001 });
    map.set("oldest", { count: 1, windowStartMs: now - 50 });
    map.set("middle", { count: 1, windowStartMs: now - 20 });
    map.set("newest", { count: 1, windowStartMs: now - 10 });

    pruneFixedWindowMap(map, windowMs, now, 2);
    expect([...map.keys()].sort()).toEqual(["middle", "newest"]);

    const recorded = recordFixedWindowMapAttempt(
      map,
      "new-key",
      windowMs,
      now,
      2
    );
    expect(recorded.count).toBe(1);
    expect(map.size).toBe(2);
    expect(map.has("new-key")).toBe(true);
    expect(map.has("newest")).toBe(true);

    const existing = recordFixedWindowMapAttempt(
      map,
      "newest",
      windowMs,
      now + 100,
      2
    );
    expect(existing.count).toBe(2);
    expect(map.size).toBe(2);

    // tryConsumeFixedWindowMap enforces cap even when an existing key expired.
    const uploadMap = new Map<string, { count: number; windowStartMs: number }>();
    uploadMap.set("expired", { count: 30, windowStartMs: now - windowMs - 1 });
    uploadMap.set("kept", { count: 1, windowStartMs: now });
    const consumed = tryConsumeFixedWindowMap(
      uploadMap,
      "fresh",
      30,
      windowMs,
      now,
      2
    );
    expect(consumed.allowed).toBe(true);
    expect(consumed.state.count).toBe(1);
    expect(uploadMap.size).toBe(2);
    expect(uploadMap.has("fresh")).toBe(true);
    expect(uploadMap.has("expired")).toBe(false);

    const updatedExisting = tryConsumeFixedWindowMap(
      uploadMap,
      "fresh",
      30,
      windowMs,
      now,
      2
    );
    expect(updatedExisting.allowed).toBe(true);
    expect(updatedExisting.state.count).toBe(2);
    expect(uploadMap.size).toBe(2);
  });

  test("exposes configured throttle defaults", () => {
    expect(AUTH_SOCKET_RATE_LIMIT).toEqual({ maxFailures: 5, windowMs: 60_000 });
    expect(AUTH_IP_RATE_LIMIT).toEqual({
      maxFailures: 10,
      windowMs: 300_000,
    });
    expect(UPLOAD_IP_RATE_LIMIT).toEqual({
      maxUploads: 30,
      windowMs: 60_000,
    });
  });
});

describe("socket attachment state", () => {
  test("creates and validates serializable attachment state", () => {
    const state = createSocketAttachmentState("viewer", 3, 1234, "iphash");
    expect(state.role).toBe("viewer");
    expect(state.authVersion).toBe(3);
    expect(state.ipHash).toBe("iphash");
    expect(isSocketAttachmentState(state)).toBe(true);
    expect(
      isSocketAttachmentState(JSON.parse(JSON.stringify(state)))
    ).toBe(true);

    expect(isSocketAttachmentState(null)).toBe(false);
    expect(isSocketAttachmentState({ role: "viewer" })).toBe(false);
    expect(
      isSocketAttachmentState({ ...state, role: "admin" })
    ).toBe(false);
    expect(
      isSocketAttachmentState({
        ...state,
        rateLimit: { ...state.rateLimit, message: null },
      })
    ).toBe(false);
  });

  test("validates optional grant, token version, and auth deadline fields", () => {
    const state = createSocketAttachmentState("editor", 2, 1000, "ip", {
      grant: "edit-link",
      grantVersion: 3,
      authDeadlineAt: null,
    });
    expect(state.grant).toBe("edit-link");
    expect(state.grantVersion).toBe(3);
    expect(state.authDeadlineAt).toBeNull();
    expect(isSocketAttachmentState(state)).toBe(true);
    expect(
      isSocketAttachmentState(
        JSON.parse(JSON.stringify(state)) as unknown
      )
    ).toBe(true);

    const pending = createSocketAttachmentState("viewer", 0, 1000, "ip", {
      grant: null,
      authDeadlineAt: 11_000,
    });
    expect(pending.grant).toBeNull();
    expect(pending.authDeadlineAt).toBe(11_000);
    expect(isSocketAttachmentState(pending)).toBe(true);

    for (const bad of [
      { ...state, grant: "admin" },
      { ...state, grantVersion: -1 },
      { ...state, grantVersion: "1" },
      { ...state, authDeadlineAt: "soon" },
      { ...state, authDeadlineAt: Number.POSITIVE_INFINITY },
      { ...state, userId: 42 },
    ]) {
      expect(isSocketAttachmentState(bad)).toBe(false);
    }

    const owner = createSocketAttachmentState("editor", 0, 1000, "ip", {
      grant: "owner",
      authDeadlineAt: null,
      userId: "usr_1",
    });
    expect(owner.grant).toBe("owner");
    expect(owner.userId).toBe("usr_1");
    expect(isSocketAttachmentState(owner)).toBe(true);
    expect(
      isSocketAttachmentState(
        JSON.parse(JSON.stringify(owner)) as unknown
      )
    ).toBe(true);
    expect(
      isSocketAttachmentState({ ...owner, grant: 5 })
    ).toBe(false);
  });
});
