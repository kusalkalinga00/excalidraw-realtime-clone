import {
  MAGIC_LINK_EMAIL_RATE_LIMIT,
  MAGIC_LINK_IP_RATE_LIMIT,
} from "../../types/account.schema";
import { getErrorMessage } from "../http";
import { logError, logEvent } from "../log";
import { GOOGLE_START_IP_RATE_LIMIT } from "./google";
import type { AccountDb } from "./store";

/** Used or expired login tokens are kept this long for diagnosis. */
export const LOGIN_TOKEN_CLEANUP_GRACE_MS = 24 * 60 * 60 * 1000;

/** Derive the longest fixed window in use so active limits never reset. */
export const LONGEST_RATE_LIMIT_WINDOW_MS = Math.max(
  MAGIC_LINK_EMAIL_RATE_LIMIT.windowMs,
  MAGIC_LINK_IP_RATE_LIMIT.windowMs,
  GOOGLE_START_IP_RATE_LIMIT.windowMs
);

/** Extra safety margin beyond the longest rate-limit window. */
export const RATE_LIMIT_CLEANUP_MARGIN_MS = 60 * 60 * 1000;

export const RATE_LIMIT_RETENTION_MS =
  LONGEST_RATE_LIMIT_WINDOW_MS + RATE_LIMIT_CLEANUP_MARGIN_MS;

export const ACCOUNT_CLEANUP_BATCH_SIZE = 500;
export const ACCOUNT_CLEANUP_MAX_BATCHES = 20;

export interface AccountCleanupOptions {
  batchSize?: number;
  maxBatches?: number;
}

export interface AccountCleanupResult {
  sessions: number;
  loginTokens: number;
  authRateLimits: number;
}

type CleanupTable = "sessions" | "login_tokens" | "auth_rate_limits";

/**
 * Delete rows matching `whereSql` in bounded batches. Stops when a batch
 * deletes fewer than `batchSize` rows or `maxBatches` is reached, keeping a
 * single cleanup run well inside Worker subrequest/time limits.
 */
const deleteInBatches = async (
  db: AccountDb,
  table: CleanupTable,
  whereSql: string,
  params: unknown[],
  options: Required<AccountCleanupOptions>
): Promise<number> => {
  const sql = `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${whereSql} LIMIT ?)`;
  let deleted = 0;
  for (let batch = 0; batch < options.maxBatches; batch += 1) {
    const result = await db
      .prepare(sql)
      .bind(...params, options.batchSize)
      .run();
    const changes =
      typeof result.meta?.changes === "number" ? result.meta.changes : 0;
    deleted += changes;
    if (changes < options.batchSize) {
      break;
    }
  }
  return deleted;
};

/**
 * Prune expired account rows from D1. All timestamps are epoch milliseconds,
 * matching the account schema and store. Only sessions, login_tokens, and
 * auth_rate_limits are touched; users, rooms, room_members, and
 * user_identities are never deleted. A failure in one table is logged and
 * does not prevent the other tables from being cleaned.
 */
export const runAccountCleanup = async (
  db: AccountDb,
  nowMs: number,
  options: AccountCleanupOptions = {}
): Promise<AccountCleanupResult> => {
  const resolvedOptions: Required<AccountCleanupOptions> = {
    batchSize: options.batchSize ?? ACCOUNT_CLEANUP_BATCH_SIZE,
    maxBatches: options.maxBatches ?? ACCOUNT_CLEANUP_MAX_BATCHES,
  };
  const loginTokenCutoff = nowMs - LOGIN_TOKEN_CLEANUP_GRACE_MS;
  const rateLimitCutoff = nowMs - RATE_LIMIT_RETENTION_MS;

  const specs: Array<{
    key: keyof AccountCleanupResult;
    table: CleanupTable;
    whereSql: string;
    params: unknown[];
  }> = [
    {
      key: "sessions",
      table: "sessions",
      whereSql: "expires_at <= ?",
      params: [nowMs],
    },
    {
      key: "loginTokens",
      table: "login_tokens",
      whereSql:
        "(expires_at <= ? OR (used_at IS NOT NULL AND used_at <= ?))",
      params: [loginTokenCutoff, loginTokenCutoff],
    },
    {
      key: "authRateLimits",
      table: "auth_rate_limits",
      whereSql: "window_start < ?",
      params: [rateLimitCutoff],
    },
  ];

  const result: AccountCleanupResult = {
    sessions: 0,
    loginTokens: 0,
    authRateLimits: 0,
  };

  for (const spec of specs) {
    try {
      result[spec.key] = await deleteInBatches(
        db,
        spec.table,
        spec.whereSql,
        spec.params,
        resolvedOptions
      );
    } catch (error) {
      logError("cleanup.failed", {
        table: spec.table,
        error: getErrorMessage(error),
      });
    }
  }

  logEvent("cleanup.done", { ...result });
  return result;
};
