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
import { CircleCheck, MessageSquare } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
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
import SidePanel from "./SidePanel";
import { trapTabKey } from "./comments-popover";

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
          target.closest("[data-comment-popover]") ||
          target.closest('[role="menu"]') ||
          target.closest('[data-slot="dropdown-menu-content"]'))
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
          (target.closest("[data-comment-popover]") ||
            target.closest('[role="menu"]') ||
            target.closest('[data-slot="dropdown-menu-content"]'))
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
          className="fixed inset-0 z-[19] cursor-crosshair touch-none bg-transparent"
          data-comment-capture="true"
          aria-hidden="true"
          onClick={handleOverlayClick}
        >
          <div className="pointer-events-none fixed top-[144px] left-1/2 -translate-x-1/2 rounded-full border border-amber-500/40 bg-background/90 px-2.5 py-1 text-xs leading-tight font-medium whitespace-nowrap text-amber-700 shadow-md backdrop-blur-md dark:text-amber-300 max-[640px]:top-24 max-[640px]:px-2 max-[640px]:text-[11px]">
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
        <SidePanel
          panelRef={panelRef}
          id={panelId}
          titleId={titleId}
          descriptionId={descriptionId}
          title="Comments"
          description="Pin feedback to the canvas. Anyone with the room link can comment."
          closeLabel="Close comments"
          closeTitle="Close"
          onClose={handleClosePanel}
          busy={loading}
          data-comment-panel="true"
          onKeyDownCapture={handlePanelKeyDownCapture}
        >
          <div className="flex shrink-0 flex-col gap-2.5 px-4 pt-3 pb-2 max-[640px]:px-3">
            <div
              className="inline-flex w-full items-center gap-1 rounded-lg bg-muted p-1 text-muted-foreground"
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
                    className={cn(
                      "inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring",
                      selected
                        ? "bg-background text-foreground shadow-sm dark:bg-input/30"
                        : "hover:text-foreground"
                    )}
                    aria-selected={selected}
                    aria-controls={`${baseId}-tabpanel`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => changeTab(tab)}
                    onKeyDown={(event) => handleTabKeyDown(event, tab)}
                  >
                    <span>{tab === "open" ? "Open" : "Resolved"}</span>
                    <Badge
                      variant="secondary"
                      className={cn(
                        "h-4 min-w-4 justify-center px-1 text-[10px] leading-none",
                        selected &&
                          "border-amber-500/30 bg-amber-500/15 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300"
                      )}
                    >
                      {count}
                    </Badge>
                  </button>
                );
              })}
            </div>
          </div>

          <ScrollArea className="min-h-0 flex-1">
            <div
              className="flex flex-col gap-2.5 px-4 pt-1 pb-5 max-[640px]:px-3 max-[640px]:pb-4"
              id={`${baseId}-tabpanel`}
              role="tabpanel"
              aria-labelledby={`${baseId}-tab-${activeTab}`}
            >
              {panelStatus ? (
                <p
                  className="text-xs leading-relaxed font-medium text-emerald-600 wrap-anywhere dark:text-emerald-400"
                  role="status"
                >
                  {panelStatus}
                </p>
              ) : null}

              {loading && loaded ? (
                <p
                  className="text-[11px] leading-snug text-muted-foreground"
                  role="status"
                >
                  Refreshing comments…
                </p>
              ) : null}

              {loadError ? (
                <div className="flex flex-col items-start gap-2">
                  <p
                    className="w-full rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
                    role="alert"
                  >
                    {loadError}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="max-[640px]:h-10"
                    disabled={loading}
                    onClick={() => {
                      void handleRetryLoad();
                    }}
                  >
                    {loading ? "Loading…" : "Try again"}
                  </Button>
                </div>
              ) : null}

              {loading && !loaded && threads.length === 0 ? (
                <p
                  className="text-xs leading-relaxed text-muted-foreground wrap-anywhere"
                  role="status"
                >
                  Loading comments…
                </p>
              ) : null}

              {!loading && !loadError && tabThreads.length === 0 ? (
                <div className="flex flex-col items-center gap-1.5 rounded-xl border border-dashed border-border bg-muted/30 px-4 py-6 text-center">
                  {activeTab === "open" ? (
                    <MessageSquare
                      className="size-5 text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : (
                    <CircleCheck
                      className="size-5 text-muted-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <p className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
                    {activeTab === "open"
                      ? "No open comments yet. Click anywhere on the canvas to add one."
                      : "No resolved comments yet. Resolve a thread to keep it here."}
                  </p>
                </div>
              ) : null}

              {tabThreads.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {tabThreads.map((thread) => {
                    const active = thread.id === selectedThreadId;
                    const first = thread.comments[0];
                    return (
                      <li key={thread.id} className="min-w-0">
                        <button
                          type="button"
                          className={cn(
                            "flex w-full min-w-0 items-start gap-2.5 rounded-lg border border-border bg-card p-3 text-left text-foreground transition-colors hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                            active && "border-ring ring-2 ring-ring/30"
                          )}
                          data-thread-id={thread.id}
                          aria-haspopup="dialog"
                          aria-expanded={active}
                          onClick={(event) =>
                            handleThreadItemClick(thread, event.currentTarget)
                          }
                        >
                          <Avatar size="sm" className="mt-0.5">
                            <AvatarFallback className="text-[10px] font-semibold">
                              {getAuthorInitial(getThreadAuthorName(thread))}
                            </AvatarFallback>
                          </Avatar>
                          <span className="flex min-w-0 flex-1 flex-col gap-1">
                            <span className="flex w-full min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                              <span className="text-xs font-semibold wrap-anywhere">
                                {getThreadAuthorName(thread)}
                              </span>
                              {first ? (
                                <time
                                  className="text-[11px] whitespace-nowrap text-muted-foreground"
                                  dateTime={formatCommentIsoTime(
                                    first.createdAt
                                  )}
                                  title={formatCommentExactTime(
                                    first.createdAt
                                  )}
                                >
                                  {formatCommentRelativeTime(
                                    first.createdAt,
                                    now
                                  )}
                                </time>
                              ) : null}
                            </span>
                            <span className="text-[12.5px] leading-snug text-foreground/90 wrap-anywhere">
                              {getThreadExcerpt(thread)}
                            </span>
                            <span className="flex flex-wrap text-[11px] leading-snug text-muted-foreground wrap-anywhere">
                              <span>
                                {formatReplyCount(getReplyCount(thread))}
                              </span>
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
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          </ScrollArea>
        </SidePanel>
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
      <div
        className="pointer-events-auto relative inline-flex shrink-0 items-center"
        ref={containerRef}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              ref={chipRef}
              type="button"
              variant="outline"
              size="sm"
              data-active={panelOpen ? "true" : undefined}
              className="h-6 touch-manipulation gap-1.5 rounded-full border-border/80 bg-popover/90 px-2.5 text-xs font-medium text-popover-foreground shadow-sm backdrop-blur-md motion-reduce:transition-none hover:bg-accent hover:text-accent-foreground data-[active=true]:border-primary/50 data-[active=true]:bg-primary/10 has-[>svg]:px-2.5 max-[1080px]:h-5 max-[1080px]:gap-1 max-[1080px]:px-2 max-[1080px]:has-[>svg]:px-2 max-[1080px]:text-[11px] max-[480px]:gap-[3px] max-[480px]:px-1.5 max-[480px]:has-[>svg]:px-1.5 max-[481px]:gap-[3px] max-[481px]:px-1.5 max-[481px]:has-[>svg]:px-1.5"
              aria-label={`Comments, ${openCount} open ${
                openCount === 1 ? "thread" : "threads"
              }`}
              aria-haspopup="dialog"
              aria-expanded={panelOpen}
              aria-controls={panelOpen ? panelId : undefined}
              onClick={handleChipClick}
            >
              <MessageSquare
                className="size-3.5 max-[1080px]:size-[11px]"
                aria-hidden="true"
              />
              <span className="max-[480px]:hidden max-[481px]:hidden">Comments</span>
              <span
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-amber-500/30 bg-amber-500/15 px-1 text-[10px] leading-none font-semibold text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300 max-[1080px]:h-3.5 max-[1080px]:min-w-3.5 max-[1080px]:px-0.5 max-[1080px]:text-[9.5px] max-[480px]:h-[13px] max-[480px]:min-w-[13px] max-[480px]:px-0.5 max-[480px]:text-[9px] max-[481px]:h-[13px] max-[481px]:min-w-[13px] max-[481px]:px-0.5 max-[481px]:text-[9px]"
                aria-hidden="true"
              >
                {openCount}
              </span>
              <span className="sr-only">
                {`${openCount} open ${openCount === 1 ? "thread" : "threads"}`}
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Comments</TooltipContent>
        </Tooltip>
      </div>
      {typeof document !== "undefined"
        ? createPortal(overlays, document.body)
        : null}
    </>
  );
};

export default CommentsPanel;
