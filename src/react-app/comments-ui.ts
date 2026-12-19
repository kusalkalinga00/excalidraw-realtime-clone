import type { AccessRole } from "./room-access";
import { formatRetryDelay } from "./room-access";
import {
  MAX_COMMENT_AUTHOR_NAME_LENGTH,
  MAX_COMMENT_BODY_LENGTH,
  MAX_COMMENT_THREADS,
  MAX_COMMENTS_PER_THREAD,
  COMMENT_COORD_LIMIT,
  type Comment,
  type CommentAnchor,
  type CommentThread,
  type CommentsMessage,
} from "./comments-api";
import { formatRelativeTime, safeExactTime, safeIsoTime } from "./relative-time";

export interface Point {
  x: number;
  y: number;
}

/** Matches Excalidraw 0.18 `sceneCoordsToViewportCoords` / `viewportCoordsToSceneCoords` inputs. */
export interface ViewportTransform {
  scrollX: number;
  scrollY: number;
  zoom: number | { value: number };
  offsetLeft?: number;
  offsetTop?: number;
}

const zoomValue = (zoom: ViewportTransform["zoom"]): number =>
  typeof zoom === "number" ? zoom : zoom.value;

/**
 * Scene coordinates → viewport (client) coordinates. Identical to Excalidraw
 * 0.18's exported `sceneCoordsToViewportCoords`, kept pure here so unit tests
 * do not need the browser-only Excalidraw bundle.
 */
export const sceneToViewportCoords = (
  point: Point,
  transform: ViewportTransform
): Point => {
  const zoom = zoomValue(transform.zoom);
  const offsetLeft = transform.offsetLeft ?? 0;
  const offsetTop = transform.offsetTop ?? 0;
  return {
    x: (point.x + transform.scrollX) * zoom + offsetLeft,
    y: (point.y + transform.scrollY) * zoom + offsetTop,
  };
};

/**
 * Viewport (client) coordinates → scene coordinates. Identical to Excalidraw
 * 0.18's exported `viewportCoordsToSceneCoords`.
 */
export const viewportToSceneCoords = (
  point: Point,
  transform: ViewportTransform
): Point => {
  const zoom = zoomValue(transform.zoom);
  const offsetLeft = transform.offsetLeft ?? 0;
  const offsetTop = transform.offsetTop ?? 0;
  return {
    x: (point.x - offsetLeft) / zoom - transform.scrollX,
    y: (point.y - offsetTop) / zoom - transform.scrollY,
  };
};

/** Minimal element shape needed for pin anchoring and hit testing. */
export interface SceneElementLike {
  id: string;
  type?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  angle?: number;
  isDeleted?: boolean;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Clamp a comment coordinate to the protocol's ±1e7 limit. */
export const clampCommentCoordinate = (value: number): number => {
  if (!isFiniteNumber(value)) {
    return 0;
  }
  return Math.min(
    COMMENT_COORD_LIMIT,
    Math.max(-COMMENT_COORD_LIMIT, value)
  );
};

/**
 * Resolve a thread's anchor to scene coordinates. Element-anchored threads
 * store an offset from the element's current top-left; when the element is
 * missing or tombstoned (its anchor was already converted to absolute by the
 * server), fall back to the stored coords.
 */
export const resolvePinScenePosition = (
  thread: Pick<CommentThread, "anchor">,
  elements: readonly SceneElementLike[]
): Point => {
  const { anchor } = thread;
  if (anchor.elementId) {
    const element = elements.find((item) => item.id === anchor.elementId);
    if (element && !element.isDeleted) {
      return { x: element.x + anchor.x, y: element.y + anchor.y };
    }
  }
  return { x: anchor.x, y: anchor.y };
};

const isPointInsideElement = (
  element: SceneElementLike,
  point: Point
): boolean => {
  const width = isFiniteNumber(element.width) ? element.width : 0;
  const height = isFiniteNumber(element.height) ? element.height : 0;
  const halfWidth = Math.abs(width) / 2;
  const halfHeight = Math.abs(height) / 2;
  const centerX = element.x + width / 2;
  const centerY = element.y + height / 2;
  let dx = point.x - centerX;
  let dy = point.y - centerY;
  const angle = isFiniteNumber(element.angle) ? element.angle : 0;
  if (angle !== 0) {
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const rotatedX = dx * cos - dy * sin;
    const rotatedY = dx * sin + dy * cos;
    dx = rotatedX;
    dy = rotatedY;
  }
  return Math.abs(dx) <= halfWidth && Math.abs(dy) <= halfHeight;
};

/**
 * Topmost live element under a scene point (reverse paint order, bounding box
 * with rotation around the element center). Excalidraw 0.18 does not export
 * its internal hit-testing helper, so comment anchoring uses this pure check.
 */
export const hitTestElementAt = (
  elements: readonly SceneElementLike[],
  point: Point
): SceneElementLike | null => {
  for (let index = elements.length - 1; index >= 0; index -= 1) {
    const element = elements[index];
    if (!element || element.isDeleted) {
      continue;
    }
    if (isPointInsideElement(element, point)) {
      return element;
    }
  }
  return null;
};

/**
 * Build a thread anchor from a scene point: element-relative offset when the
 * point hits a live element, otherwise absolute scene coordinates.
 */
export const buildCommentAnchor = (
  scenePoint: Point,
  element: SceneElementLike | null
): CommentAnchor => {
  if (element) {
    return {
      x: clampCommentCoordinate(scenePoint.x - element.x),
      y: clampCommentCoordinate(scenePoint.y - element.y),
      elementId: element.id,
    };
  }
  return {
    x: clampCommentCoordinate(scenePoint.x),
    y: clampCommentCoordinate(scenePoint.y),
    elementId: null,
  };
};

export interface CommentPermissionInput {
  role: AccessRole | null | undefined;
  owner?: boolean;
  isAuthor?: boolean;
}

/** Owner grants count as editors for comment moderation. */
export const isCommentEditor = (
  input: Pick<CommentPermissionInput, "role" | "owner">
): boolean => input.owner === true || input.role === "editor";

/** Any author (including viewers) can edit their own comment body. */
export const canEditComment = (input: CommentPermissionInput): boolean =>
  input.isAuthor === true;

/** Authors or editors can delete a comment (deleting the first deletes the thread). */
export const canDeleteComment = (input: CommentPermissionInput): boolean =>
  input.isAuthor === true || isCommentEditor(input);

/** Editors or the thread author can delete the whole thread. */
export const canDeleteThread = (input: CommentPermissionInput): boolean =>
  input.isAuthor === true || isCommentEditor(input);

/** Editors or the thread author can resolve/reopen a thread. */
export const canResolveThread = (input: CommentPermissionInput): boolean =>
  input.isAuthor === true || isCommentEditor(input);

/** Editors or the thread author can move a thread's anchor. */
export const canMoveThread = canResolveThread;

export interface CommentAuthorIdentity {
  userId?: string | null;
  authoredCommentIds?: ReadonlySet<string>;
}

/** Own comment = signed-in account id matches, or this browser authored it. */
export const isOwnComment = (
  comment: Pick<Comment, "id" | "author">,
  identity: CommentAuthorIdentity
): boolean => {
  const userId = identity.userId;
  if (
    typeof userId === "string" &&
    userId.length > 0 &&
    comment.author.userId === userId
  ) {
    return true;
  }
  return identity.authoredCommentIds?.has(comment.id) === true;
};

export const isThreadAuthor = (
  thread: Pick<CommentThread, "comments">,
  identity: CommentAuthorIdentity
): boolean => {
  const first = thread.comments[0];
  return first ? isOwnComment(first, identity) : false;
};

/** Newest `updatedAt` first; ties fall back to newest `createdAt`, then id. */
export const sortThreads = (
  threads: readonly CommentThread[]
): CommentThread[] =>
  threads
    .slice()
    .sort(
      (a, b) =>
        b.updatedAt - a.updatedAt ||
        b.createdAt - a.createdAt ||
        a.id.localeCompare(b.id)
    );

export type CommentTab = "open" | "resolved";

export const filterThreads = (
  threads: readonly CommentThread[],
  tab: CommentTab
): CommentThread[] => {
  const wantResolved = tab === "resolved";
  return threads.filter((thread) => thread.resolved === wantResolved);
};

export const countOpenThreads = (
  threads: readonly CommentThread[]
): number => threads.reduce((total, thread) => (thread.resolved ? total : total + 1), 0);

export const countResolvedThreads = (
  threads: readonly CommentThread[]
): number =>
  threads.reduce((total, thread) => (thread.resolved ? total + 1 : total), 0);

export const upsertThread = (
  threads: readonly CommentThread[],
  thread: CommentThread
): CommentThread[] =>
  sortThreads([...threads.filter((item) => item.id !== thread.id), thread]);

export const removeThread = (
  threads: readonly CommentThread[],
  threadId: string
): CommentThread[] => threads.filter((thread) => thread.id !== threadId);

/** Apply a live `comments` WS message to the local thread list. */
export const applyCommentsMessage = (
  threads: readonly CommentThread[],
  message: CommentsMessage
): CommentThread[] => {
  if (!message.thread) {
    return removeThread(threads, message.threadId);
  }
  const without = threads.filter(
    (thread) =>
      thread.id !== message.threadId && thread.id !== message.thread?.id
  );
  return sortThreads([...without, message.thread]);
};

/** Author display name for the new-thread toast, or null for own/other events. */
export const getNewThreadCommenter = (
  message: Pick<CommentsMessage, "reason" | "thread">,
  options: { isOwnThread?: boolean; currentUserId?: string | null } = {}
): string | null => {
  if (message.reason !== "created" || !message.thread) {
    return null;
  }
  if (options.isOwnThread) {
    return null;
  }
  const author = message.thread.comments[0]?.author;
  if (!author) {
    return null;
  }
  if (
    options.currentUserId &&
    author.userId !== null &&
    author.userId === options.currentUserId
  ) {
    return null;
  }
  return author.name;
};

/** Collapse whitespace and truncate the first comment to a list excerpt. */
export const getThreadExcerpt = (
  thread: Pick<CommentThread, "comments">,
  maxLength: number = 120
): string => {
  const body = thread.comments[0]?.body ?? "";
  const normalized = body.replace(/\s+/g, " ").trim();
  const limit = Math.max(1, Math.floor(maxLength));
  const chars = Array.from(normalized);
  if (chars.length <= limit) {
    return normalized;
  }
  return `${chars.slice(0, limit - 1).join("").trimEnd()}…`;
};

export const getThreadAuthorName = (
  thread: Pick<CommentThread, "comments">
): string => {
  const name = thread.comments[0]?.author.name?.trim();
  return name && name.length > 0 ? name : "Guest";
};

/** First code point of an author name, uppercased, for pins. */
export const getAuthorInitial = (name: string | null | undefined): string => {
  const trimmed = typeof name === "string" ? name.trim() : "";
  const first = Array.from(trimmed)[0];
  return first ? first.toUpperCase() : "?";
};

export const getCommentCount = (
  thread: Pick<CommentThread, "comments">
): number => thread.comments.length;

export const getReplyCount = (
  thread: Pick<CommentThread, "comments">
): number => Math.max(0, thread.comments.length - 1);

export const formatCommentCount = (count: number): string => {
  const safe = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return `${safe} ${safe === 1 ? "comment" : "comments"}`;
};

export const formatReplyCount = (count: number): string => {
  const safe = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (safe === 0) {
    return "No replies";
  }
  return `${safe} ${safe === 1 ? "reply" : "replies"}`;
};

/** Relative list timestamp (reuses the shared recent-room/dashboard formatter). */
export const formatCommentRelativeTime = (
  timestamp: number,
  now: number = Date.now()
): string => {
  if (!isFiniteNumber(timestamp) || !isFiniteNumber(now)) {
    return "";
  }
  return formatRelativeTime(timestamp, now);
};

export const formatCommentExactTime = (timestamp: number): string | undefined =>
  isFiniteNumber(timestamp) ? safeExactTime(timestamp) : undefined;

export const formatCommentIsoTime = (
  timestamp: number
): string | undefined => (isFiniteNumber(timestamp) ? safeIsoTime(timestamp) : undefined);

export type CommentBodyValidation =
  | { ok: true; value: string }
  | { ok: false; error: string };

export const countCommentCodePoints = (value: string): number =>
  Array.from(value).length;

const hasDisallowedCommentControlChar = (value: string): boolean => {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x09) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};

/**
 * Validate a comment body before sending. Mirrors the server: trimmed,
 * non-empty, ≤2000 code points, and no control characters except newline/tab.
 */
export const validateCommentBodyInput = (
  input: unknown
): CommentBodyValidation => {
  if (typeof input !== "string") {
    return { ok: false, error: "Write a comment first." };
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Write a comment first." };
  }
  if (hasDisallowedCommentControlChar(trimmed)) {
    return {
      ok: false,
      error: "Comments can't include control characters.",
    };
  }
  if (countCommentCodePoints(trimmed) > MAX_COMMENT_BODY_LENGTH) {
    return {
      ok: false,
      error: `Comments can be up to ${MAX_COMMENT_BODY_LENGTH} characters.`,
    };
  }
  return { ok: true, value: trimmed };
};

/** Resolve the author name sent with comments: display name, guest fallback. */
export const resolveCommentAuthorName = (
  displayName: string | null | undefined,
  guestFallback: string | null | undefined
): string => {
  const candidates = [displayName, guestFallback];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") {
      continue;
    }
    const cleaned = candidate.replace(/\p{Cc}/gu, " ").trim();
    if (cleaned.length > 0) {
      return Array.from(cleaned)
        .slice(0, MAX_COMMENT_AUTHOR_NAME_LENGTH)
        .join("")
        .trim();
    }
  }
  return "Guest";
};

export interface PopoverPositionInput {
  anchor: Point;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  margin?: number;
}

export interface PopoverPosition {
  left: number;
  top: number;
  placement: "right" | "left" | "center";
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max));

/**
 * Place a popover beside a pin and keep it inside the viewport: prefer the
 * right side, then the left, then clamp horizontally; vertically center on the
 * pin and clamp.
 */
export const computePopoverPosition = (
  input: PopoverPositionInput
): PopoverPosition => {
  const gap = input.gap ?? 18;
  const margin = input.margin ?? 8;
  const { anchor, width, height, viewportWidth, viewportHeight } = input;
  let left: number;
  let placement: PopoverPosition["placement"];
  if (anchor.x + gap + width <= viewportWidth - margin) {
    left = anchor.x + gap;
    placement = "right";
  } else if (
    anchor.x - gap - width >= margin &&
    anchor.x - gap <= viewportWidth - margin
  ) {
    left = anchor.x - gap - width;
    placement = "left";
  } else {
    left = anchor.x - width / 2;
    placement = "center";
  }
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  const maxTop = Math.max(margin, viewportHeight - height - margin);
  return {
    left: clamp(left, margin, maxLeft),
    top: clamp(anchor.y - height / 2, margin, maxTop),
    placement,
  };
};

export interface ScrollToRevealInsets {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface PinViewportSize {
  width: number;
  height: number;
  zoom: number;
}

/**
 * Scroll offsets that center a scene point in the unobscured part of the
 * canvas (for example left of an open right-side comments panel, or above a
 * bottom sheet on small screens).
 */
export const computeScrollToRevealPin = (
  scenePoint: Point,
  viewport: PinViewportSize,
  insets: ScrollToRevealInsets = {}
): { scrollX: number; scrollY: number } => {
  const zoom =
    isFiniteNumber(viewport.zoom) && viewport.zoom > 0 ? viewport.zoom : 1;
  const width =
    isFiniteNumber(viewport.width) && viewport.width > 0
      ? viewport.width
      : 0;
  const height =
    isFiniteNumber(viewport.height) && viewport.height > 0
      ? viewport.height
      : 0;
  const left = Math.max(0, insets.left ?? 0);
  const right = Math.max(0, insets.right ?? 0);
  const top = Math.max(0, insets.top ?? 0);
  const bottom = Math.max(0, insets.bottom ?? 0);
  const usableWidth = Math.max(1, width - left - right);
  const usableHeight = Math.max(1, height - top - bottom);
  const targetX = left + usableWidth / 2;
  const targetY = top + usableHeight / 2;
  return {
    scrollX: targetX / zoom - scenePoint.x,
    scrollY: targetY / zoom - scenePoint.y,
  };
};

export type CommentErrorAction =
  | "load"
  | "create"
  | "reply"
  | "edit"
  | "delete-comment"
  | "delete-thread"
  | "resolve"
  | "reopen"
  | "move";

interface CommentFailureLike {
  code?: unknown;
  status?: unknown;
  retryAfterMs?: unknown;
  network?: unknown;
  aborted?: unknown;
}

const FALLBACK_BY_ACTION: Record<CommentErrorAction, string> = {
  load: "Couldn't load comments. Try again.",
  create: "Couldn't add your comment. Try again.",
  reply: "Couldn't post your reply. Try again.",
  edit: "Couldn't save your edit. Try again.",
  "delete-comment": "Couldn't delete that comment. Try again.",
  "delete-thread": "Couldn't delete that thread. Try again.",
  resolve: "Couldn't resolve that thread. Try again.",
  reopen: "Couldn't reopen that thread. Try again.",
  move: "Couldn't move that thread. Try again.",
};

/** Map comment API failures to concise inline copy (never echoes request data). */
export const mapCommentsError = (
  error: unknown,
  action: CommentErrorAction = "load"
): string => {
  const failure: CommentFailureLike =
    typeof error === "object" && error !== null
      ? (error as CommentFailureLike)
      : {};
  const rawCode = typeof failure.code === "string" ? failure.code : "";
  const code = rawCode.trim().toUpperCase();
  const status =
    typeof failure.status === "number" && Number.isFinite(failure.status)
      ? failure.status
      : undefined;

  if (code === "ABORTED" || failure.aborted === true) {
    return "Request was cancelled.";
  }
  if (failure.network === true || code === "NETWORK_ERROR") {
    return "Couldn't reach the room. Check your connection and try again.";
  }
  if (code === "RATE_LIMITED" || status === 429) {
    const retry = failure.retryAfterMs;
    return typeof retry === "number" && Number.isFinite(retry) && retry > 0
      ? `Too many requests. Try again in ${formatRetryDelay(retry)}.`
      : "Too many requests. Try again in a minute.";
  }
  if (code === "COMMENT_LIMIT") {
    if (action === "create") {
      return `This room has reached the limit of ${MAX_COMMENT_THREADS} comment threads. Delete a thread to add another.`;
    }
    if (action === "reply") {
      return `This thread has reached the limit of ${MAX_COMMENTS_PER_THREAD} comments.`;
    }
    return "This room has reached its comment limit.";
  }
  if (code === "COMMENT_NOT_FOUND") {
    return "That comment no longer exists. Refresh and try again.";
  }
  if (code === "THREAD_NOT_FOUND" || status === 404) {
    return "That comment thread no longer exists. Refresh and try again.";
  }
  if (code === "NOT_COMMENT_AUTHOR") {
    switch (action) {
      case "edit":
        return "Only the author can edit this comment.";
      case "delete-comment":
        return "Only the author or an editor can delete this comment.";
      case "delete-thread":
        return "Only the thread author or an editor can delete this thread.";
      case "resolve":
      case "reopen":
        return "Only the thread author or an editor can resolve or reopen this thread.";
      case "move":
        return "Only the thread author or an editor can move this thread.";
      default:
        return "You don't have permission to change this comment.";
    }
  }
  if (code === "INVALID_ROOM_ID") {
    return "That room link isn't valid.";
  }
  if (code === "INVALID_COMMENT") {
    return "That comment isn't valid. Check the text and try again.";
  }
  if (code === "INVALID_BODY" || status === 400) {
    return "Check your comment and try again.";
  }
  if (code === "INVALID_TOKEN" || status === 401) {
    return action === "load"
      ? "Couldn't load comments. Your access to this room may have expired."
      : "Your room access is no longer valid. Reload the room and try again.";
  }
  if (code === "LINK_REQUIRED" || code === "INVALID_LINK") {
    return "You need a valid room link to view or add comments.";
  }
  if (code === "PERSISTENCE_FAILED" || (status !== undefined && status >= 500)) {
    return action === "load"
      ? "Couldn't load comments. The room had a problem. Try again."
      : "The room couldn't save that comment. Try again.";
  }
  if (code === "INVALID_RESPONSE") {
    return "The room sent an unexpected response. Try again.";
  }
  if (status === 403) {
    return mapCommentsError({ code: "NOT_COMMENT_AUTHOR" }, action);
  }
  return FALLBACK_BY_ACTION[action];
};
