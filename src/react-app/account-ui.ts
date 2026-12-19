import { AccountApiError, type DashboardRoom } from "./account-api";

export const DEFAULT_NEXT_PATH = "/dashboard";

/**
 * Accept only same-origin absolute paths for post-login redirects. Protocol
 * relative URLs (`//host`), backslash tricks, control characters, and the
 * login page itself (redirect loop) fall back to `/dashboard`.
 */
export const sanitizeNextPath = (
  value: unknown,
  fallback: string = DEFAULT_NEXT_PATH
): string => {
  if (typeof value !== "string") {
    return fallback;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith("/")) {
    return fallback;
  }
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return fallback;
  }
  if (/\s|\p{Cc}/u.test(trimmed)) {
    return fallback;
  }
  const pathOnly = trimmed.split(/[?#]/, 1)[0];
  if (pathOnly === "/login") {
    return fallback;
  }
  return trimmed;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const EMAIL_MAX_LENGTH = 254;

export type EmailValidationResult =
  | { ok: true; email: string }
  | { ok: false; error: string };

/** Client-side email check mirroring the login form's inline errors. */
export const validateEmailInput = (value: unknown): EmailValidationResult => {
  if (typeof value !== "string" || value.trim().length === 0) {
    return { ok: false, error: "Enter your email address." };
  }
  const email = value.trim();
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  return { ok: true, email };
};

/**
 * `devLink` is only returned by local/test servers with AUTH_DEV_LINKS=1.
 * Allow same-origin paths and http(s) URLs so it is safe as an `href`.
 */
export const isSafeDevLink = (value: unknown): value is string => {
  if (typeof value !== "string") {
    return false;
  }
  const candidate = value.trim();
  if (candidate.length === 0 || /\s|\p{Cc}/u.test(candidate)) {
    return false;
  }
  if (candidate.startsWith("/")) {
    return !candidate.startsWith("//") && !candidate.startsWith("/\\");
  }
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

/** Convert a millisecond retry hint into whole seconds (null when unknown). */
export const formatRetrySeconds = (
  retryAfterMs: number | undefined | null
): number | null => {
  if (
    typeof retryAfterMs !== "number" ||
    !Number.isFinite(retryAfterMs) ||
    retryAfterMs <= 0
  ) {
    return null;
  }
  return Math.max(1, Math.ceil(retryAfterMs / 1000));
};

/** Remaining whole seconds until a rate-limit deadline (0 once elapsed). */
export const remainingRetrySeconds = (
  deadlineMs: number,
  nowMs: number
): number => Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));

export const LOGIN_ERROR_MESSAGES = {
  link_expired:
    "That sign-in link has expired or was already used. Request a new one below.",
  google_failed: "Google sign-in didn't complete. Please try again.",
  google_cancelled: "Google sign-in was cancelled. Please try again.",
} as const;

/** Friendly inline alert copy for `/login?error=...` values. */
export const loginErrorMessage = (error: unknown): string | null => {
  if (typeof error !== "string") {
    return null;
  }
  switch (error) {
    case "link_expired":
      return LOGIN_ERROR_MESSAGES.link_expired;
    case "google_failed":
      return LOGIN_ERROR_MESSAGES.google_failed;
    case "google_cancelled":
      return LOGIN_ERROR_MESSAGES.google_cancelled;
    default:
      return null;
  }
};

export interface MagicLinkErrorInfo {
  message: string;
  retryAfterSeconds: number | null;
}

/** Map magic-link request failures to inline sign-in copy. */
export const mapMagicLinkError = (error: unknown): MagicLinkErrorInfo => {
  if (!(error instanceof AccountApiError)) {
    return {
      message: "Something went wrong. Please try again.",
      retryAfterSeconds: null,
    };
  }
  switch (error.code) {
    case "INVALID_EMAIL":
      return {
        message: "Enter a valid email address.",
        retryAfterSeconds: null,
      };
    case "RATE_LIMITED": {
      const seconds = formatRetrySeconds(error.retryAfterMs);
      return {
        message:
          seconds !== null
            ? `Too many sign-in attempts. Try again in ${seconds}s.`
            : "Too many sign-in attempts. Try again later.",
        retryAfterSeconds: seconds,
      };
    }
    case "EMAIL_SEND_FAILED":
      return {
        message:
          "We couldn't send the sign-in email. Please try again in a moment.",
        retryAfterSeconds: null,
      };
    case "PERSISTENCE_FAILED":
      return {
        message: "Something went wrong on the server. Please try again.",
        retryAfterSeconds: null,
      };
    case "ACCOUNTS_DISABLED":
      return {
        message: "Accounts aren't enabled on this server.",
        retryAfterSeconds: null,
      };
    case "NETWORK_ERROR":
      return {
        message:
          "Couldn't reach the server. Check your connection and try again.",
        retryAfterSeconds: null,
      };
    case "ABORTED":
      return { message: "Request was cancelled.", retryAfterSeconds: null };
    default:
      return {
        message:
          error.message && error.message !== "Request failed"
            ? error.message
            : "Something went wrong. Please try again.",
        retryAfterSeconds: null,
      };
  }
};

/** Map account/dashboard API failures to user-facing copy. */
export const mapAccountErrorMessage = (
  error: unknown,
  fallback: string = "Something went wrong. Please try again."
): string => {
  if (!(error instanceof AccountApiError)) {
    return fallback;
  }
  switch (error.code) {
    case "ACCOUNTS_DISABLED":
      return "Accounts aren't enabled on this server.";
    case "UNAUTHENTICATED":
      return "Your session has expired. Sign in again.";
    case "INVALID_EMAIL":
      return "Enter a valid email address.";
    case "INVALID_BODY":
      return "Check the values you entered and try again.";
    case "INVALID_ROOM_ID":
      return "That room ID isn't valid.";
    case "ROOM_ALREADY_OWNED":
      return "That room is already owned by another account.";
    case "NOT_ROOM_OWNER":
      return "Only the room owner can release ownership.";
    case "RATE_LIMITED": {
      const seconds = formatRetrySeconds(error.retryAfterMs);
      return seconds !== null
        ? `Too many requests. Try again in ${seconds}s.`
        : "Too many requests. Try again later.";
    }
    case "EMAIL_SEND_FAILED":
      return "We couldn't send the email. Try again in a moment.";
    case "ROOM_NOT_FOUND":
      return "That room isn't on your dashboard anymore. Refresh and try again.";
    case "ORIGIN_NOT_ALLOWED":
      return "This request wasn't allowed from this page. Refresh and try again.";
    case "METHOD_NOT_ALLOWED":
      return "That action isn't supported here.";
    case "PERSISTENCE_FAILED":
      return "Something went wrong on the server. Try again.";
    case "INVALID_LOGIN_TOKEN":
      return "That sign-in link is invalid or has expired.";
    case "NETWORK_ERROR":
      return "Couldn't reach the server. Check your connection and try again.";
    case "ABORTED":
      return "Request was cancelled.";
    default:
      return error.message && error.message !== "Request failed"
        ? error.message
        : fallback;
  }
};

const compareNullableDesc = (a: number | null, b: number | null): number => {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  return b - a;
};

/**
 * Pinned first, then lastOpenedAt desc, then createdAt desc (nulls last),
 * matching the server order and keeping optimistic updates stable.
 */
export const sortDashboardRooms = (
  rooms: readonly DashboardRoom[]
): DashboardRoom[] =>
  [...rooms].sort((a, b) => {
    if (a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1;
    }
    const opened = compareNullableDesc(a.lastOpenedAt, b.lastOpenedAt);
    if (opened !== 0) {
      return opened;
    }
    const created = compareNullableDesc(a.createdAt, b.createdAt);
    if (created !== 0) {
      return created;
    }
    return a.roomId.localeCompare(b.roomId);
  });

/** Client-side search over room name (when set) and room id. */
export const filterDashboardRooms = (
  rooms: readonly DashboardRoom[],
  query: string
): DashboardRoom[] => {
  const needle = query.trim().toLowerCase();
  const sorted = sortDashboardRooms(rooms);
  if (needle.length === 0) {
    return sorted;
  }
  return sorted.filter((room) => {
    const name = room.name?.toLowerCase() ?? "";
    return name.includes(needle) || room.roomId.toLowerCase().includes(needle);
  });
};

export interface DashboardRoomGroups {
  pinned: DashboardRoom[];
  unpinned: DashboardRoom[];
}

export const groupDashboardRooms = (
  rooms: readonly DashboardRoom[]
): DashboardRoomGroups => {
  const sorted = sortDashboardRooms(rooms);
  return {
    pinned: sorted.filter((room) => room.pinned),
    unpinned: sorted.filter((room) => !room.pinned),
  };
};

export const dashboardRoomLabel = (
  room: Pick<DashboardRoom, "name" | "roomId">
): string => room.name ?? room.roomId;
