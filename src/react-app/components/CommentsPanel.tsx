import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { createCommentNotice, type ClientNotice } from "../client-feedback";
import {
  addAuthoredCommentIds,
  readAuthoredCommentIds,
} from "../comment-authorship";
import {
  CommentsApiError,
  createCommentThread,
  fetchComments,
  type CommentAnchor,
  type CommentThread,
  type CommentsMessage,
} from "../comments-api";
import {
  applyCommentsMessage,
  buildCommentAnchor,
  computeScrollToRevealPin,
  countOpenThreads,
  countResolvedThreads,
  filterThreads,
  formatCommentCount,
  formatCommentExactTime,
  formatCommentIsoTime,
  formatCommentRelativeTime,
  formatReplyCount,
  getAuthorInitial,
  getCommentCount,
  getNewThreadCommenter,
  getReplyCount,
  getThreadAuthorName,
  getThreadExcerpt,
  hitTestElementAt,
  mapCommentsError,
  removeThread,
  resolveCommentAuthorName,
  resolvePinScenePosition,
  sceneToViewportCoords,
  sortThreads,
  upsertThread,
  viewportToSceneCoords,
  type CommentAuthorIdentity,
  type CommentTab,
  type Point,
  type SceneElementLike,
} from "../comments-ui";
import { getGuestDisplayName } from "../presence";
import type { RoomAccessState } from "../room-access";
import CommentDraftPopover from "./CommentDraftPopover";
import CommentPinsLayer, { type CommentPinView } from "./CommentPinsLayer";
import CommentThreadPopover from "./CommentThreadPopover";
import { trapTabKey } from "./comments-popover";
import "./client-feedback.css";

export interface CommentsFeedEvent extends CommentsMessage {
  seq: number;
}

export interface CommentsPanelProps {
  roomId: string;
  access: RoomAccessState;
  userId: string;
  displayName: string | null;
  accountUserId: string | null;
  excalidrawAPI: ExcalidrawImperativeAPI | null;
  getCredential: () => { token: string } | null;
  /** Latest `comments` WS broadcasts forwarded by the room component. */
  commentsEvents?: readonly CommentsFeedEvent[];
  /** Bumped on socket (re)open so comments missed while offline refetch. */
  syncKey?: number;
  onNotice?: (notice: ClientNotice) => void;
}

interface DraftState {
  anchor: CommentAnchor;
  scenePoint: Point;
}

interface PendingCreate {
  anchorKey: string;
  body: string;
  authorName: string;
}

const EMPTY_COMMENTS_EVENTS: readonly CommentsFeedEvent[] = [];

const anchorKeyOf = (anchor: CommentAnchor): string =>
  `${anchor.x}|${anchor.y}|${anchor.elementId ?? ""}`;

const readSceneElements = (
  api: ExcalidrawImperativeAPI
): readonly SceneElementLike[] => {
  try {
    return api
      .getSceneElementsIncludingDeleted()
      .slice() as unknown as readonly SceneElementLike[];
  } catch {
    return [];
  }
};

const readAppState = (api: ExcalidrawImperativeAPI) => {
  try {
    return api.getAppState();
  } catch {
    return null;
  }
};

const isCompactViewport = (): boolean => {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 480px)").matches
    );
  } catch {
    return false;
  }
};

const CommentsIcon = () => (
  <svg
    className="excal-client-comments__icon"
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M3 3.5h10A1.5 1.5 0 0 1 14.5 5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5v-2.5H3A1.5 1.5 0 0 1 1.5 10V5A1.5 1.5 0 0 1 3 3.5Z" />
  </svg>
);

/**
 * HUD Comments chip + comment placement mode, right-side panel (bottom sheet
 * on phones), click-through pin overlay, draft composer, and thread popover.
 */
const CommentsPanel = ({
  roomId,
  access,
  userId,
  displayName,
  accountUserId,
  excalidrawAPI,
  getCredential,
  commentsEvents = EMPTY_COMMENTS_EVENTS,
  syncKey = 0,
  onNotice,
}: CommentsPanelProps) => {
  const authorName = resolveCommentAuthorName(
    displayName,
    getGuestDisplayName(userId)
  );

  const getCredentialRef = useRef(getCredential);
  getCredentialRef.current = getCredential;
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;
  const accountUserIdRef = useRef(accountUserId);
  accountUserIdRef.current = accountUserId;
  const mountedRef = useRef(true);

  const baseId = useId();
  const panelId = `${baseId}-panel`;
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;

  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [commentMode, setCommentMode] = useState(false);
  const [activeTab, setActiveTab] = useState<CommentTab>("open");
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [panelStatus, setPanelStatus] = useState<string | null>(null);
  const [authoredIds, setAuthoredIds] = useState<Set<string>>(() =>
    readAuthoredCommentIds()
  );
  const [, forceViewportTick] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const authoredIdsRef = useRef(authoredIds);
  authoredIdsRef.current = authoredIds;
  const selectedThreadIdRef = useRef(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;
  const panelOpenRef = useRef(panelOpen);
  panelOpenRef.current = panelOpen;
  const commentModeRef = useRef(commentMode);
  commentModeRef.current = commentMode;
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const lastEventSeqRef = useRef(0);
  const lastSyncKeyRef = useRef(syncKey);
  const pendingCreatesRef = useRef<PendingCreate[]>([]);
  const draftRef = useRef<DraftState | null>(draft);
  draftRef.current = draft;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const rememberOwn = useCallback((ids: readonly string[]) => {
    const valid = ids.filter(
      (id) => typeof id === "string" && id.length > 0
    );
    if (valid.length === 0) {
      return;
    }
    const next = addAuthoredCommentIds(valid);
    authoredIdsRef.current = next;
    setAuthoredIds(next);
  }, []);

  const loadThreads = useCallback(
    async (options: { silent?: boolean } = {}): Promise<void> => {
      const requestSeq = loadSeqRef.current + 1;
      loadSeqRef.current = requestSeq;
      loadAbortRef.current?.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;
      if (!options.silent) {
        setLoading(true);
      }
      try {
        const result = await fetchComments(roomId, {
          authToken: getCredentialRef.current()?.token ?? null,
          signal: controller.signal,
        });
        if (!mountedRef.current || requestSeq !== loadSeqRef.current) {
          return;
        }
        setThreads(sortThreads(result));
        setLoaded(true);
        setLoadError(null);
        setLoading(false);
      } catch (error) {
        if (!mountedRef.current || requestSeq !== loadSeqRef.current) {
          return;
        }
        if (error instanceof CommentsApiError && error.aborted) {
          return;
        }
        setLoading(false);
        setLoadError(mapCommentsError(error, "load"));
      }
    },
    [roomId]
  );

  const closeComments = useCallback(
    (options: { returnFocus?: boolean } = {}): void => {
      const wasActive =
        panelOpenRef.current ||
        commentModeRef.current ||
        selectedThreadIdRef.current !== null;
      panelOpenRef.current = false;
      commentModeRef.current = false;
      selectedThreadIdRef.current = null;
      setPanelOpen(false);
      setCommentMode(false);
      setSelectedThreadId(null);
      setDraft(null);
      setPanelStatus(null);
      if (options.returnFocus && wasActive) {
        requestAnimationFrame(() => {
          if (mountedRef.current) {
            chipRef.current?.focus();
          }
        });
      }
    },
    []
  );

  const openComments = useCallback((): void => {
    panelOpenRef.current = true;
    commentModeRef.current = true;
    setPanelOpen(true);
    setCommentMode(true);
    setPanelStatus(null);
    if (!loadedRef.current && !loadingRef.current) {
      void loadThreads();
    }
  }, [loadThreads]);

  const closePopover = useCallback((restoreFocus = true): void => {
    selectedThreadIdRef.current = null;
    setSelectedThreadId(null);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        if (!mountedRef.current) {
          return;
        }
        const trigger = returnFocusRef.current;
        const destination =
          trigger && trigger.isConnected ? trigger : chipRef.current;
        destination?.focus({ preventScroll: true });
      });
    }
  }, []);

  const handleCancelDraft = useCallback((): void => {
    setDraft(null);
    requestAnimationFrame(() => {
      if (mountedRef.current) {
        chipRef.current?.focus();
      }
    });
  }, []);

  const handleRetryLoad = async (): Promise<void> => {
    const hadFocusInPanel =
      document.activeElement instanceof Node &&
      panelRef.current?.contains(document.activeElement) === true;
    await loadThreads();
    if (!mountedRef.current || !hadFocusInPanel) {
      return;
    }
    requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) {
        return;
      }
      const firstItem = panel.querySelector<HTMLElement>("[data-thread-id]");
      (firstItem ?? panel).focus({ preventScroll: true });
    });
  };

  // Initial list fetch (needed for the HUD open-thread count and pins).
  useEffect(() => {
    void loadThreads();
    return () => {
      loadSeqRef.current += 1;
      loadAbortRef.current?.abort();
    };
  }, [loadThreads]);

  // Refetch after a socket reconnect to pick up missed comment broadcasts.
  useEffect(() => {
    if (syncKey === lastSyncKeyRef.current) {
      return;
    }
    lastSyncKeyRef.current = syncKey;
    void loadThreads({ silent: true });
  }, [syncKey, loadThreads]);

  // Reposition pins/popovers on every Excalidraw change/scroll/zoom, throttled
  // to one render per animation frame.
  useEffect(() => {
    if (!excalidrawAPI) {
      return;
    }
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) {
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = null;
        if (mountedRef.current) {
          forceViewportTick((value) => value + 1);
        }
      });
    };
    const unsubscribeChange = excalidrawAPI.onChange(schedule);
    const unsubscribeScroll = excalidrawAPI.onScrollChange(schedule);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      unsubscribeChange();
      unsubscribeScroll();
      window.removeEventListener("resize", schedule);
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [excalidrawAPI]);

  // Live `comments` WS updates + "<name> commented" toasts for others' threads.
  // Every event newer than the last processed sequence is applied in order so
  // frames batched into one React render are never skipped.
  useEffect(() => {
    const newEvents = commentsEvents
      .filter((item) => item.seq > lastEventSeqRef.current)
      .sort((a, b) => a.seq - b.seq);
    if (newEvents.length === 0) {
      return;
    }
    lastEventSeqRef.current = newEvents[newEvents.length - 1]!.seq;
    for (const event of newEvents) {
      const eventThread = event.thread;
      let autoOwnThread = false;
      if (event.reason === "created" && eventThread) {
        const first = eventThread.comments[0];
        if (first) {
          const pending = pendingCreatesRef.current;
          const matchIndex = pending.findIndex(
            (item) =>
              item.body === first.body &&
              item.authorName === first.author.name &&
              item.anchorKey === anchorKeyOf(eventThread.anchor)
          );
          if (matchIndex !== -1) {
            pending.splice(matchIndex, 1);
            rememberOwn([first.id]);
            autoOwnThread = true;
          }
        }
      }
      const alreadyOwned = eventThread
        ? eventThread.comments.some((comment) =>
            authoredIdsRef.current.has(comment.id)
          )
        : false;
      setThreads((current) => applyCommentsMessage(current, event));
      if (eventThread) {
        setLoaded(true);
      } else if (selectedThreadIdRef.current === event.threadId) {
        selectedThreadIdRef.current = null;
        setSelectedThreadId(null);
        setPanelStatus("That comment thread was deleted.");
        requestAnimationFrame(() => {
          if (mountedRef.current) {
            chipRef.current?.focus();
          }
        });
      }
      const commenter = getNewThreadCommenter(event, {
        isOwnThread: autoOwnThread || alreadyOwned,
        currentUserId: accountUserIdRef.current,
      });
      if (commenter && eventThread) {
        onNoticeRef.current?.(createCommentNotice(commenter, eventThread.id));
      }
    }
  }, [commentsEvents, rememberOwn]);

  // Close a popover whose thread vanished from the list (e.g. after refetch).
  useEffect(() => {
    if (!selectedThreadId || !loaded) {
      return;
    }
    if (threads.some((thread) => thread.id === selectedThreadId)) {
      return;
    }
    selectedThreadIdRef.current = null;
    setSelectedThreadId(null);
  }, [selectedThreadId, threads, loaded]);

  // Move focus into the panel when it opens.
  useEffect(() => {
    if (!panelOpen) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (mountedRef.current) {
        panelRef.current?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [panelOpen]);

  // Clicking another HUD control closes comments (canvas clicks keep it open).
  useEffect(() => {
    if (!panelOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (
        containerRef.current?.contains(target) ||
        panelRef.current?.contains(target)
      ) {
        return;
      }
      if (
        target instanceof Element &&
        (target.closest("[data-comment-pin]") ||
          target.closest("[data-comment-popover]"))
      ) {
        return;
      }
      if (target instanceof Element && target.closest(".excal-client-hud")) {
        closeComments({ returnFocus: false });
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [panelOpen, closeComments]);

  // Escape fallback when focus is outside the panel/popover/draft composer.
  useEffect(() => {
    if (
      !panelOpen &&
      !commentMode &&
      selectedThreadId === null &&
      draft === null
    ) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      const target = event.target;
      if (target instanceof Node) {
        if (panelRef.current?.contains(target)) {
          return;
        }
        if (
          target instanceof Element &&
          target.closest("[data-comment-popover]")
        ) {
          return;
        }
      }
      event.preventDefault();
      if (draftRef.current !== null) {
        handleCancelDraft();
        return;
      }
      if (selectedThreadIdRef.current !== null) {
        closePopover(true);
        return;
      }
      if (commentModeRef.current || panelOpenRef.current) {
        closeComments({ returnFocus: true });
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    panelOpen,
    commentMode,
    selectedThreadId,
    draft,
    handleCancelDraft,
    closePopover,
    closeComments,
  ]);

  const handleChipClick = () => {
    if (panelOpen || commentMode) {
      closeComments({ returnFocus: false });
      return;
    }
    openComments();
  };

  const handleClosePanel = () => {
    closeComments({ returnFocus: true });
  };

  const changeTab = (tab: CommentTab) => {
    setActiveTab(tab);
    setPanelStatus(null);
    if (selectedThreadIdRef.current !== null) {
      selectedThreadIdRef.current = null;
      setSelectedThreadId(null);
    }
  };

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    tab: CommentTab
  ) => {
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    let next: CommentTab;
    if (event.key === "Home") {
      next = "open";
    } else if (event.key === "End") {
      next = "resolved";
    } else {
      next = tab === "open" ? "resolved" : "open";
    }
    changeTab(next);
    requestAnimationFrame(() => {
      const buttons = Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>("[data-comment-tab]") ??
          []
      );
      const target = buttons.find(
        (element) => element.getAttribute("data-comment-tab") === next
      );
      target?.focus();
    });
  };

  const handlePanelKeyDownCapture = (
    event: ReactKeyboardEvent<HTMLDivElement>
  ) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeComments({ returnFocus: true });
      return;
    }
    if (event.key === "Tab" && trapTabKey(panelRef.current, event)) {
      event.stopPropagation();
    }
  };

  const revealThread = (thread: CommentThread) => {
    const api = excalidrawAPI;
    if (!api) {
      return;
    }
    const elements = readSceneElements(api);
    const scenePoint = resolvePinScenePosition(thread, elements);
    const appState = readAppState(api);
    if (!appState) {
      return;
    }
    const compact = isCompactViewport();
    const insets = compact
      ? { bottom: Math.min(420, appState.height * 0.52) }
      : { right: Math.min(390, appState.width) };
    const scroll = computeScrollToRevealPin(
      scenePoint,
      {
        width: appState.width,
        height: appState.height,
        zoom: appState.zoom.value,
      },
      insets
    );
    api.updateScene({
      appState: {
        scrollX: scroll.scrollX,
        scrollY: scroll.scrollY,
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    requestAnimationFrame(() => {
      if (mountedRef.current) {
        forceViewportTick((value) => value + 1);
      }
    });
  };

  const handleThreadItemClick = (
    thread: CommentThread,
    trigger: HTMLButtonElement
  ) => {
    returnFocusRef.current = trigger;
    setDraft(null);
    setPanelStatus(null);
    revealThread(thread);
    selectedThreadIdRef.current = thread.id;
    setSelectedThreadId(thread.id);
  };

  const handlePinClick = (threadId: string, button: HTMLButtonElement) => {
    returnFocusRef.current = button;
    setDraft(null);
    setPanelStatus(null);
    if (selectedThreadIdRef.current === threadId) {
      closePopover(true);
      return;
    }
    selectedThreadIdRef.current = threadId;
    setSelectedThreadId(threadId);
  };

  const handleThreadUpdated = (updated: CommentThread) => {
    setThreads((current) => upsertThread(current, updated));
    setLoaded(true);
  };

  const handleThreadRemoved = (threadId: string) => {
    setThreads((current) => removeThread(current, threadId));
    if (selectedThreadIdRef.current === threadId) {
      selectedThreadIdRef.current = null;
      setSelectedThreadId(null);
      requestAnimationFrame(() => {
        if (mountedRef.current) {
          chipRef.current?.focus();
        }
      });
    }
    setPanelStatus("Comment thread deleted.");
  };

  const handleOverlayClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || draftRef.current !== null) {
      return;
    }
    const api = excalidrawAPI;
    if (!api) {
      return;
    }
    const appState = readAppState(api);
    if (!appState) {
      return;
    }
    const scenePoint = viewportToSceneCoords(
      { x: event.clientX, y: event.clientY },
      {
        scrollX: appState.scrollX,
        scrollY: appState.scrollY,
        zoom: appState.zoom,
        offsetLeft: appState.offsetLeft,
        offsetTop: appState.offsetTop,
      }
    );
    const elements = readSceneElements(api);
    const element = hitTestElementAt(elements, scenePoint);
    const anchor = buildCommentAnchor(scenePoint, element);
    setPanelStatus(null);
    setDraft({ anchor, scenePoint });
  };

  const handleCreateThread = async (input: {
    anchor: CommentAnchor;
    body: string;
    authorName: string;
  }): Promise<CommentThread> => {
    const pending: PendingCreate = {
      anchorKey: anchorKeyOf(input.anchor),
      body: input.body,
      authorName: input.authorName,
    };
    pendingCreatesRef.current.push(pending);
    try {
      const created = await createCommentThread(roomId, input, {
        authToken: getCredentialRef.current()?.token ?? null,
      });
      pendingCreatesRef.current = pendingCreatesRef.current.filter(
        (item) => item !== pending
      );
      const firstId = created.comments[0]?.id;
      if (firstId) {
        rememberOwn([firstId]);
      }
      setThreads((current) => upsertThread(current, created));
      setLoaded(true);
      setLoadError(null);
      return created;
    } catch (error) {
      pendingCreatesRef.current = pendingCreatesRef.current.filter(
        (item) => item !== pending
      );
      throw error;
    }
  };

  const handleDraftCreated = (created: CommentThread) => {
    setDraft(null);
    setPanelStatus("Comment added.");
    setActiveTab("open");
    requestAnimationFrame(() => {
      if (!mountedRef.current) {
        return;
      }
      const root = panelRef.current;
      const items = root
        ? Array.from(
            root.querySelectorAll<HTMLElement>("[data-thread-id]")
          )
        : [];
      const target =
        items.find(
          (element) => element.getAttribute("data-thread-id") === created.id
        ) ?? chipRef.current;
      target?.focus({ preventScroll: true });
    });
  };

  const api = excalidrawAPI;
  const sceneElements = api ? readSceneElements(api) : [];
  const appState = api ? readAppState(api) : null;
  const viewportTransform = appState
    ? {
        scrollX: appState.scrollX,
        scrollY: appState.scrollY,
        zoom: appState.zoom,
        offsetLeft: appState.offsetLeft,
        offsetTop: appState.offsetTop,
      }
    : null;

  const openCount = countOpenThreads(threads);
  const resolvedCount = countResolvedThreads(threads);
  const tabThreads = filterThreads(threads, activeTab);
  const showResolvedPins = panelOpen && activeTab === "resolved";
  const pinThreads = threads.filter(
    (thread) => !thread.resolved || showResolvedPins
  );
  const pins: CommentPinView[] = viewportTransform
    ? pinThreads.map((thread) => {
        const scenePoint = resolvePinScenePosition(thread, sceneElements);
        const viewport = sceneToViewportCoords(scenePoint, viewportTransform);
        const author = getThreadAuthorName(thread);
        const count = getCommentCount(thread);
        return {
          id: thread.id,
          x: viewport.x,
          y: viewport.y,
          initial: getAuthorInitial(author),
          count,
          active: thread.id === selectedThreadId,
          resolved: thread.resolved,
          label: thread.resolved
            ? `Resolved comment thread${
                thread.resolvedBy ? ` by ${thread.resolvedBy}` : ""
              } (started by ${author}), ${formatCommentCount(count)}`
            : `Open comment thread by ${author}, ${formatCommentCount(count)}`,
        };
      })
    : [];
  const draftPosition: Point | null =
    draft && viewportTransform
      ? sceneToViewportCoords(
          resolvePinScenePosition({ anchor: draft.anchor }, sceneElements),
          viewportTransform
        )
      : null;
  const selectedThread = selectedThreadId
    ? threads.find((thread) => thread.id === selectedThreadId) ?? null
    : null;
  const selectedAnchor: Point | null =
    selectedThread && viewportTransform
      ? sceneToViewportCoords(
          resolvePinScenePosition(selectedThread, sceneElements),
          viewportTransform
        )
      : null;
  const identity: CommentAuthorIdentity = {
    userId: accountUserId,
    authoredCommentIds: authoredIds,
  };
  const now = Date.now();

  const overlays = (
    <>
      {commentMode ? (
        <div
          className="excal-client-comments__capture"
          data-comment-capture="true"
          aria-hidden="true"
          onClick={handleOverlayClick}
        >
          <div className="excal-client-comments__mode-hint">
            Click the canvas to add a comment
          </div>
        </div>
      ) : null}

      <CommentPinsLayer
        pins={pins}
        draft={draftPosition}
        onPinClick={handlePinClick}
      />

      {panelOpen ? (
        <div
          ref={panelRef}
          id={panelId}
          className="excal-client-comments__panel"
          role="dialog"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          aria-busy={loading ? "true" : undefined}
          tabIndex={-1}
          data-comment-panel="true"
          onKeyDownCapture={handlePanelKeyDownCapture}
        >
          <div className="excal-client-comments__header">
            <div className="excal-client-comments__header-text">
              <h2 id={titleId} className="excal-client-comments__title">
                Comments
              </h2>
              <p
                id={descriptionId}
                className="excal-client-comments__description"
              >
                Pin feedback to the canvas. Anyone with the room link can
                comment.
              </p>
            </div>
            <button
              type="button"
              className="excal-client-comments__close"
              aria-label="Close comments"
              title="Close"
              onClick={handleClosePanel}
            >
              ×
            </button>
          </div>

          <div
            className="excal-client-comments__tabs"
            role="tablist"
            aria-label="Comment threads"
          >
            {(["open", "resolved"] as const).map((tab) => {
              const selected = activeTab === tab;
              const count = tab === "open" ? openCount : resolvedCount;
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  id={`${baseId}-tab-${tab}`}
                  data-comment-tab={tab}
                  className={`excal-client-comments__tab${
                    selected ? " excal-client-comments__tab--active" : ""
                  }`}
                  aria-selected={selected}
                  aria-controls={`${baseId}-tabpanel`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => changeTab(tab)}
                  onKeyDown={(event) => handleTabKeyDown(event, tab)}
                >
                  <span>{tab === "open" ? "Open" : "Resolved"}</span>
                  <span className="excal-client-comments__tab-count">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div
            className="excal-client-comments__body"
            id={`${baseId}-tabpanel`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-${activeTab}`}
          >
            {panelStatus ? (
              <p className="excal-client-comments__status" role="status">
                {panelStatus}
              </p>
            ) : null}

            {loading && loaded ? (
              <p
                className="excal-client-comments__refreshing"
                role="status"
              >
                Refreshing comments…
              </p>
            ) : null}

            {loadError ? (
              <div className="excal-client-comments__error-block">
                <p
                  className="excal-client-comments__error"
                  role="alert"
                >
                  {loadError}
                </p>
                <button
                  type="button"
                  className="excal-client-comments__button"
                  disabled={loading}
                  onClick={() => {
                    void handleRetryLoad();
                  }}
                >
                  {loading ? "Loading…" : "Try again"}
                </button>
              </div>
            ) : null}

            {loading && !loaded && threads.length === 0 ? (
              <p className="excal-client-comments__hint" role="status">
                Loading comments…
              </p>
            ) : null}

            {!loading && !loadError && tabThreads.length === 0 ? (
              <p className="excal-client-comments__empty">
                {activeTab === "open"
                  ? "No open comments yet. Click anywhere on the canvas to add one."
                  : "No resolved comments yet. Resolve a thread to keep it here."}
              </p>
            ) : null}

            {tabThreads.length > 0 ? (
              <ul className="excal-client-comments__list">
                {tabThreads.map((thread) => {
                  const active = thread.id === selectedThreadId;
                  const first = thread.comments[0];
                  return (
                    <li key={thread.id} className="excal-client-comments__entry">
                      <button
                        type="button"
                        className={`excal-client-comments__item${
                          active
                            ? " excal-client-comments__item--active"
                            : ""
                        }`}
                        data-thread-id={thread.id}
                        aria-haspopup="dialog"
                        aria-expanded={active}
                        onClick={(event) =>
                          handleThreadItemClick(thread, event.currentTarget)
                        }
                      >
                        <span className="excal-client-comments__item-head">
                          <span className="excal-client-comments__item-author">
                            {getThreadAuthorName(thread)}
                          </span>
                          {first ? (
                            <time
                              className="excal-client-comments__item-time"
                              dateTime={formatCommentIsoTime(first.createdAt)}
                              title={formatCommentExactTime(first.createdAt)}
                            >
                              {formatCommentRelativeTime(first.createdAt, now)}
                            </time>
                          ) : null}
                        </span>
                        <span className="excal-client-comments__item-excerpt">
                          {getThreadExcerpt(thread)}
                        </span>
                        <span className="excal-client-comments__item-meta">
                          <span>{formatReplyCount(getReplyCount(thread))}</span>
                          {thread.resolved ? (
                            <span>
                              {` · Resolved${
                                thread.resolvedBy
                                  ? ` by ${thread.resolvedBy}`
                                  : ""
                              }`}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}

      {draft && draftPosition ? (
        <CommentDraftPopover
          key={`${draft.anchor.elementId ?? "abs"}:${draft.anchor.x}:${
            draft.anchor.y
          }`}
          anchorPosition={draftPosition}
          authorName={authorName}
          onCreate={(body) =>
            handleCreateThread({ anchor: draft.anchor, body, authorName })
          }
          onCreated={handleDraftCreated}
          onCancel={handleCancelDraft}
        />
      ) : null}

      {selectedThread && selectedAnchor ? (
        <CommentThreadPopover
          roomId={roomId}
          thread={selectedThread}
          anchor={selectedAnchor}
          role={access.role}
          owner={access.owner === true}
          identity={identity}
          authorName={authorName}
          getCredential={getCredential}
          onThreadUpdated={handleThreadUpdated}
          onThreadRemoved={handleThreadRemoved}
          onAuthoredComment={(commentId) => rememberOwn([commentId])}
          onClose={(restoreFocus = true) => closePopover(restoreFocus)}
        />
      ) : null}
    </>
  );

  return (
    <>
      <div className="excal-client-comments" ref={containerRef}>
        <button
          ref={chipRef}
          type="button"
          className={`excal-client-comments__chip${
            panelOpen ? " excal-client-comments__chip--active" : ""
          }`}
          title="Comments"
          aria-haspopup="dialog"
          aria-expanded={panelOpen}
          aria-controls={panelOpen ? panelId : undefined}
          onClick={handleChipClick}
        >
          <CommentsIcon />
          <span className="excal-client-comments__label">Comments</span>
          <span className="excal-client-comments__count" aria-hidden="true">
            {openCount}
          </span>
          <span className="excal-client-comments__sr-only">
            {`${openCount} open ${openCount === 1 ? "thread" : "threads"}`}
          </span>
        </button>
      </div>
      {typeof document !== "undefined"
        ? createPortal(overlays, document.body)
        : null}
    </>
  );
};

export default CommentsPanel;
