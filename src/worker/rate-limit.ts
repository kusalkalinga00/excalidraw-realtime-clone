import {
  AUTH_IP_RATE_LIMIT,
  AUTH_SOCKET_RATE_LIMIT,
  UPLOAD_IP_RATE_LIMIT,
  WS_RATE_LIMIT,
} from "../types/event.schema";
import type { SocketGrant } from "./share-links";

export type SocketRole = "editor" | "viewer";

export interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface FixedWindowState {
  count: number;
  windowStartMs: number;
}

export interface SocketRateBuckets {
  message: TokenBucketState;
  byte: TokenBucketState;
}

export interface SocketRateLimitState {
  message: TokenBucketState;
  byte: TokenBucketState;
  authFailures: FixedWindowState;
}

export interface SocketAttachmentState {
  role: SocketRole;
  authVersion: number;
  /** Credential provenance; omitted on legacy attachments. null = no access. */
  grant?: SocketGrant | null;
  /** Per-kind link token version for link grants (hibernation-safe). */
  grantVersion?: number;
  /** Deadline for an unauthorized socket to authenticate; null once authorized. */
  authDeadlineAt?: number | null;
  /** Account user id captured at upgrade time (owner grant reconciliation). */
  userId?: string;
  ipHash?: string;
  rateLimit: SocketRateLimitState;
}

export interface SocketAttachmentExtras {
  grant?: SocketGrant | null;
  grantVersion?: number;
  authDeadlineAt?: number | null;
  userId?: string;
}

export const MAX_FIXED_WINDOW_ENTRIES = 1000;

export const createTokenBucket = (
  capacity: number,
  nowMs: number
): TokenBucketState => ({
  tokens: capacity,
  lastRefillMs: nowMs,
});

export const refillTokenBucket = (
  state: TokenBucketState,
  capacity: number,
  refillPerSec: number,
  nowMs: number
): TokenBucketState => {
  const lastRefillMs = Math.max(state.lastRefillMs, nowMs);
  const elapsedMs = Math.max(0, nowMs - state.lastRefillMs);
  const refill = refillPerSec > 0 ? (elapsedMs / 1000) * refillPerSec : 0;
  const tokens = Math.min(
    capacity,
    Math.max(0, state.tokens) + refill
  );
  return { tokens, lastRefillMs };
};

export interface TokenBucketConsumeResult {
  allowed: boolean;
  state: TokenBucketState;
  retryAfterMs: number;
}

/**
 * Refill a token bucket to `nowMs` and consume `cost` tokens if available.
 * A rejected consume does not subtract tokens (the returned state is only the
 * refill projection, which callers may commit or ignore).
 */
export const consumeTokenBucket = (
  state: TokenBucketState,
  capacity: number,
  refillPerSec: number,
  nowMs: number,
  cost: number
): TokenBucketConsumeResult => {
  const refilled = refillTokenBucket(state, capacity, refillPerSec, nowMs);
  const effectiveCost = Math.max(0, cost);
  if (refilled.tokens + 1e-9 >= effectiveCost) {
    return {
      allowed: true,
      state: {
        tokens: Math.max(0, refilled.tokens - effectiveCost),
        lastRefillMs: refilled.lastRefillMs,
      },
      retryAfterMs: 0,
    };
  }
  const deficit = effectiveCost - refilled.tokens;
  const retryAfterMs =
    refillPerSec > 0
      ? Math.ceil((deficit / refillPerSec) * 1000)
      : Number.MAX_SAFE_INTEGER;
  return { allowed: false, state: refilled, retryAfterMs };
};

export const createFixedWindowState = (nowMs: number): FixedWindowState => ({
  count: 0,
  windowStartMs: nowMs,
});

export const isFixedWindowExpired = (
  state: FixedWindowState,
  windowMs: number,
  nowMs: number
): boolean => nowMs < state.windowStartMs || nowMs - state.windowStartMs >= windowMs;

export const getFixedWindowRetryAfterMs = (
  state: FixedWindowState,
  windowMs: number,
  nowMs: number
): number => {
  if (isFixedWindowExpired(state, windowMs, nowMs)) {
    return 0;
  }
  return Math.max(0, state.windowStartMs + windowMs - nowMs);
};

export interface FixedWindowCheckResult {
  blocked: boolean;
  retryAfterMs: number;
}

/** Peek whether a fixed-window counter is currently at/over its limit. */
export const checkFixedWindowLimit = (
  state: FixedWindowState | undefined,
  limit: number,
  windowMs: number,
  nowMs: number
): FixedWindowCheckResult => {
  if (!state || isFixedWindowExpired(state, windowMs, nowMs)) {
    return { blocked: false, retryAfterMs: 0 };
  }
  if (state.count >= limit) {
    return {
      blocked: true,
      retryAfterMs: Math.max(1, getFixedWindowRetryAfterMs(state, windowMs, nowMs)),
    };
  }
  return { blocked: false, retryAfterMs: 0 };
};

export const recordFixedWindowAttempt = (
  state: FixedWindowState,
  windowMs: number,
  nowMs: number
): FixedWindowState => {
  if (isFixedWindowExpired(state, windowMs, nowMs)) {
    return { count: 1, windowStartMs: nowMs };
  }
  return { count: state.count + 1, windowStartMs: state.windowStartMs };
};

export interface FixedWindowConsumeResult {
  allowed: boolean;
  state: FixedWindowState;
  retryAfterMs: number;
}

/** Atomically check-and-increment a fixed-window attempt counter. */
export const tryConsumeFixedWindow = (
  state: FixedWindowState | undefined,
  limit: number,
  windowMs: number,
  nowMs: number
): FixedWindowConsumeResult => {
  const current =
    !state || isFixedWindowExpired(state, windowMs, nowMs)
      ? createFixedWindowState(nowMs)
      : state;
  if (current.count >= limit) {
    return {
      allowed: false,
      state: current,
      retryAfterMs: Math.max(
        1,
        getFixedWindowRetryAfterMs(current, windowMs, nowMs)
      ),
    };
  }
  return {
    allowed: true,
    state: { count: current.count + 1, windowStartMs: current.windowStartMs },
    retryAfterMs: 0,
  };
};

export const resetFixedWindowState = (nowMs: number): FixedWindowState =>
  createFixedWindowState(nowMs);

/**
 * Drop expired fixed-window entries and evict the oldest windows when the map
 * would exceed `maxEntries` (reserving `reserveSlots` for a new key).
 */
export const pruneFixedWindowMap = <T extends FixedWindowState>(
  map: Map<string, T>,
  windowMs: number,
  nowMs: number,
  maxEntries = MAX_FIXED_WINDOW_ENTRIES,
  reserveSlots = 0
): void => {
  for (const [key, state] of map) {
    if (isFixedWindowExpired(state, windowMs, nowMs)) {
      map.delete(key);
    }
  }
  const targetSize = Math.max(0, maxEntries - reserveSlots);
  while (map.size > targetSize) {
    let oldestKey: string | undefined;
    let oldestStart = Number.POSITIVE_INFINITY;
    for (const [key, state] of map) {
      if (state.windowStartMs < oldestStart) {
        oldestStart = state.windowStartMs;
        oldestKey = key;
      }
    }
    if (oldestKey === undefined) {
      break;
    }
    map.delete(oldestKey);
  }
};

export const recordFixedWindowMapAttempt = <T extends FixedWindowState>(
  map: Map<string, T>,
  key: string,
  windowMs: number,
  nowMs: number,
  maxEntries = MAX_FIXED_WINDOW_ENTRIES
): FixedWindowState => {
  let existing = map.get(key);
  if (existing && isFixedWindowExpired(existing, windowMs, nowMs)) {
    map.delete(key);
    existing = undefined;
  }
  pruneFixedWindowMap(map, windowMs, nowMs, maxEntries, existing ? 0 : 1);
  const previous = existing ?? createFixedWindowState(nowMs);
  const next = recordFixedWindowAttempt(previous, windowMs, nowMs);
  map.set(key, next as T);
  return next;
};

/** Fixed-window check-and-increment stored in a bounded map. */
export const tryConsumeFixedWindowMap = <T extends FixedWindowState>(
  map: Map<string, T>,
  key: string,
  limit: number,
  windowMs: number,
  nowMs: number,
  maxEntries = MAX_FIXED_WINDOW_ENTRIES
): FixedWindowConsumeResult => {
  let existing = map.get(key);
  if (existing && isFixedWindowExpired(existing, windowMs, nowMs)) {
    map.delete(key);
    existing = undefined;
  }
  const result = tryConsumeFixedWindow(existing, limit, windowMs, nowMs);
  if (!result.allowed) {
    return result;
  }
  pruneFixedWindowMap(map, windowMs, nowMs, maxEntries, existing ? 0 : 1);
  map.set(key, result.state as T);
  return result;
};

export const createSocketRateLimitState = (
  nowMs: number
): SocketRateLimitState => ({
  message: createTokenBucket(WS_RATE_LIMIT.messageCapacity, nowMs),
  byte: createTokenBucket(WS_RATE_LIMIT.byteCapacity, nowMs),
  authFailures: createFixedWindowState(nowMs),
});

export const createSocketRateBuckets = (nowMs: number): SocketRateBuckets => ({
  message: createTokenBucket(WS_RATE_LIMIT.messageCapacity, nowMs),
  byte: createTokenBucket(WS_RATE_LIMIT.byteCapacity, nowMs),
});

const expensiveMessageTypePattern =
  /"type"\s*:\s*"(?:elementChange|auth)"\s*[,}]/;

/**
 * Pre-parse message-token cost classifier. Expensive event types cost more
 * tokens; all other frames (including malformed ones) consume the base cost.
 */
export const getMessageTokenCost = (
  raw: string
): number => {
  if (expensiveMessageTypePattern.test(raw)) {
    return Math.max(
      WS_RATE_LIMIT.elementChangeMessageCost,
      WS_RATE_LIMIT.authMessageCost
    );
  }
  return 1;
};

export interface SocketRateBudgetResult {
  allowed: boolean;
  buckets: SocketRateBuckets;
  retryAfterMs: number;
}

/**
 * Consume both the message and byte buckets atomically. If either bucket is
 * insufficient, neither is consumed and the caller drops the frame.
 */
export const consumeSocketRateBudget = (
  buckets: SocketRateBuckets,
  messageCost: number,
  byteCost: number,
  nowMs: number
): SocketRateBudgetResult => {
  const message = consumeTokenBucket(
    buckets.message,
    WS_RATE_LIMIT.messageCapacity,
    WS_RATE_LIMIT.messageRefillPerSec,
    nowMs,
    messageCost
  );
  const byte = consumeTokenBucket(
    buckets.byte,
    WS_RATE_LIMIT.byteCapacity,
    WS_RATE_LIMIT.byteRefillPerSec,
    nowMs,
    byteCost
  );
  if (!message.allowed || !byte.allowed) {
    return {
      allowed: false,
      buckets,
      retryAfterMs: Math.max(
        message.allowed ? 0 : message.retryAfterMs,
        byte.allowed ? 0 : byte.retryAfterMs
      ),
    };
  }
  return {
    allowed: true,
    buckets: { message: message.state, byte: byte.state },
    retryAfterMs: 0,
  };
};

export const createSocketAttachmentState = (
  role: SocketRole,
  authVersion: number,
  nowMs: number,
  ipHash?: string,
  extras: SocketAttachmentExtras = {}
): SocketAttachmentState => ({
  role,
  authVersion,
  ...(ipHash ? { ipHash } : {}),
  ...(extras.grant !== undefined ? { grant: extras.grant } : {}),
  ...(extras.grantVersion !== undefined
    ? { grantVersion: extras.grantVersion }
    : {}),
  ...(extras.authDeadlineAt !== undefined
    ? { authDeadlineAt: extras.authDeadlineAt }
    : {}),
  ...(extras.userId !== undefined ? { userId: extras.userId } : {}),
  rateLimit: createSocketRateLimitState(nowMs),
});

export const AUTH_RATE_LIMIT_DEFAULTS = {
  socket: AUTH_SOCKET_RATE_LIMIT,
  ip: AUTH_IP_RATE_LIMIT,
  upload: UPLOAD_IP_RATE_LIMIT,
} as const;

const SOCKET_GRANT_SET = new Set<string>([
  "owner",
  "passphrase",
  "edit-link",
  "view-link",
  "public",
]);

export const isSocketAttachmentState = (
  value: unknown
): value is SocketAttachmentState => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<SocketAttachmentState>;
  if (candidate.role !== "editor" && candidate.role !== "viewer") {
    return false;
  }
  if (
    typeof candidate.authVersion !== "number" ||
    !Number.isFinite(candidate.authVersion)
  ) {
    return false;
  }
  if (
    candidate.grant !== undefined &&
    candidate.grant !== null &&
    (typeof candidate.grant !== "string" ||
      !SOCKET_GRANT_SET.has(candidate.grant))
  ) {
    return false;
  }
  if (
    candidate.grantVersion !== undefined &&
    (typeof candidate.grantVersion !== "number" ||
      !Number.isFinite(candidate.grantVersion) ||
      candidate.grantVersion < 0)
  ) {
    return false;
  }
  if (
    candidate.authDeadlineAt !== undefined &&
    candidate.authDeadlineAt !== null &&
    (typeof candidate.authDeadlineAt !== "number" ||
      !Number.isFinite(candidate.authDeadlineAt))
  ) {
    return false;
  }
  const rate = candidate.rateLimit;
  if (typeof rate !== "object" || rate === null) {
    return false;
  }
  const isBucket = (bucket: unknown): boolean => {
    if (typeof bucket !== "object" || bucket === null) {
      return false;
    }
    const b = bucket as Partial<TokenBucketState>;
    return (
      typeof b.tokens === "number" &&
      Number.isFinite(b.tokens) &&
      typeof b.lastRefillMs === "number" &&
      Number.isFinite(b.lastRefillMs)
    );
  };
  const isWindow = (window: unknown): boolean => {
    if (typeof window !== "object" || window === null) {
      return false;
    }
    const w = window as Partial<FixedWindowState>;
    return (
      typeof w.count === "number" &&
      Number.isFinite(w.count) &&
      typeof w.windowStartMs === "number" &&
      Number.isFinite(w.windowStartMs)
    );
  };
  return (
    isBucket(rate.message) &&
    isBucket(rate.byte) &&
    isWindow(rate.authFailures) &&
    (candidate.ipHash === undefined || typeof candidate.ipHash === "string") &&
    (candidate.userId === undefined || typeof candidate.userId === "string")
  );
};
