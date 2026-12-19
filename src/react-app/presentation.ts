import {
  getGuestDisplayName,
  getRemoteCollaboratorProfile,
} from "./presence";

/** Presenter heartbeat interval (also drives "follow the presenter" sync). */
export const PRESENTATION_HEARTBEAT_MS = 5000;
/** Followers drop a presenter when no heartbeat/slide frame arrives this long. */
export const PRESENTER_STALE_MS = 15000;
/** Presenter control bar auto-hide delay. */
export const PRESENTATION_BAR_HIDE_MS = 2500;

export type PresentationAction = "start" | "slide" | "stop";

export interface PresentationMessageData {
  userId: string;
  action: PresentationAction;
  slideId: string | null;
  slideIndex: number;
  slideCount: number;
  username?: string;
}

export interface ActivePresenter {
  userId: string;
  username: string | null;
  slideId: string | null;
  slideIndex: number;
  slideCount: number;
  /** When this presenter most recently started presenting. */
  startedAt: number;
  /** Last presentation frame received from this presenter. */
  lastSeenAt: number;
}

export interface PresentationViewport {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export interface PresentationKeyInput {
  key: string;
  code?: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export type PresentationKeyAction =
  | "next"
  | "previous"
  | "first"
  | "last"
  | "exit";

/**
 * Apply one `presentation` WS frame to the currently displayed presenter.
 *
 * - `start` always makes that user the active (most recent) presenter.
 * - `slide` updates the active presenter, or adopts the sender when there is
 *   no active presenter (late joiners receive heartbeat/slide frames without
 *   having seen the original `start`).
 * - `stop` clears the presenter only when sent by the active presenter.
 * - Frames from other presenters while someone is active are ignored so
 *   multiple presenters show the most recent one.
 */
export const applyPresentationMessage = (
  current: ActivePresenter | null,
  data: PresentationMessageData,
  now: number
): ActivePresenter | null => {
  if (data.action === "stop") {
    if (current && current.userId === data.userId) {
      return null;
    }
    return current;
  }

  if (data.action === "start") {
    if (current && current.userId === data.userId) {
      return {
        ...current,
        slideId: data.slideId,
        slideIndex: data.slideIndex,
        slideCount: data.slideCount,
        username: data.username ?? current.username,
        lastSeenAt: now,
      };
    }
    return {
      userId: data.userId,
      username: data.username ?? null,
      slideId: data.slideId,
      slideIndex: data.slideIndex,
      slideCount: data.slideCount,
      startedAt: now,
      lastSeenAt: now,
    };
  }

  // action === "slide"
  if (current && current.userId !== data.userId) {
    return current;
  }
  return {
    userId: data.userId,
    username: data.username ?? current?.username ?? null,
    slideId: data.slideId,
    slideIndex: data.slideIndex,
    slideCount: data.slideCount,
    startedAt: current?.startedAt ?? now,
    lastSeenAt: now,
  };
};

export const isPresenterStale = (
  presenter: ActivePresenter | null,
  now: number
): boolean =>
  presenter !== null && now - presenter.lastSeenAt >= PRESENTER_STALE_MS;

/** Friendly display name for a presenter (sent username, else Guest XXXX). */
export const getPresenterDisplayName = (
  presenter: Pick<ActivePresenter, "userId" | "username">
): string =>
  getRemoteCollaboratorProfile(presenter.userId, presenter.username).username;

export const getPresenterFallbackName = (userId: string): string =>
  getGuestDisplayName(userId);

/** Clamp a 0-based slide index into `[0, slideCount - 1]` (0 when empty). */
export const clampSlideIndex = (index: number, slideCount: number): number => {
  if (!Number.isFinite(slideCount) || slideCount <= 0) {
    return 0;
  }
  const last = Math.floor(slideCount) - 1;
  if (!Number.isFinite(index)) {
    return 0;
  }
  return Math.min(last, Math.max(0, Math.trunc(index)));
};

/** Resolve the next/previous/first/last slide index; null for empty decks. */
export const getPresentationTargetIndex = (
  action: "next" | "previous" | "first" | "last",
  currentIndex: number,
  slideCount: number
): number | null => {
  if (!Number.isFinite(slideCount) || slideCount <= 0) {
    return null;
  }
  const count = Math.floor(slideCount);
  const current = clampSlideIndex(currentIndex, count);
  switch (action) {
    case "first":
      return 0;
    case "last":
      return count - 1;
    case "next":
      return Math.min(count - 1, current + 1);
    case "previous":
      return Math.max(0, current - 1);
  }
};

/** Map a keydown to presenter navigation/exit, or null when unrelated. */
export const resolvePresentationKeyAction = (
  input: PresentationKeyInput
): PresentationKeyAction | null => {
  if (input.altKey || input.ctrlKey || input.metaKey) {
    return null;
  }
  const key = input.key;
  const code = input.code;
  if (
    key === "ArrowRight" ||
    key === "PageDown" ||
    key === " " ||
    key === "Spacebar" ||
    code === "Space"
  ) {
    return "next";
  }
  if (key === "ArrowLeft" || key === "PageUp") {
    return "previous";
  }
  if (key === "Home") {
    return "first";
  }
  if (key === "End") {
    return "last";
  }
  if (key === "Escape" || key === "Esc") {
    return "exit";
  }
  return null;
};

/** True when a keydown is the room-wide `Alt+P` present shortcut. */
export const isPresentShortcut = (input: PresentationKeyInput): boolean => {
  if (!input.altKey || input.ctrlKey || input.metaKey) {
    return false;
  }
  return input.code === "KeyP" || input.key.toLowerCase() === "p";
};

/** Compare two viewports; used to detect manual pans/zooms while following. */
export const viewportMatches = (
  current: PresentationViewport,
  expected: PresentationViewport,
  scrollEpsilon = 1,
  zoomEpsilon = 0.001
): boolean =>
  Math.abs(current.scrollX - expected.scrollX) <= scrollEpsilon &&
  Math.abs(current.scrollY - expected.scrollY) <= scrollEpsilon &&
  Math.abs(current.zoom - expected.zoom) <= zoomEpsilon;
