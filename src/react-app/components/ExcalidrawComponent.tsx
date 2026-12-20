import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  reconcileElements,
  restoreElements,
  useHandleLibrary,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BinaryFileData,
  Collaborator,
  ExcalidrawImperativeAPI,
  NormalizedZoomValue,
  OnUserFollowedPayload,
  SocketId,
  ToolType,
  UIOptions,
} from "@excalidraw/excalidraw/types";
import useBufferedWebSocket from "../hooks/socket";
import {
  MAX_UPLOAD_LIMIT_LABEL,
  INLINE_LIMIT_LABEL,
  clearServerNotices,
  createAccessSuccessNotice,
  createBlockedFileNotice,
  createDownloadFailedNotice,
  createSavedLinkInvalidNotice,
  createSavedPassphraseInvalidNotice,
  createServerErrorNotice,
  createShareLinkCopiedNotice,
  createVersionRestoredNotice,
  createViewOnlyNotice,
  dismissNotice,
  upsertNotice,
  type ClientNotice,
} from "../client-feedback";
import {
  deleteRoomAuth,
  downloadRoomFile,
  putRoomAuth,
  uploadRoomFile,
} from "../access-api";
import {
  FILE_TRANSFER_CONCURRENCY,
  MAX_FILE_TRANSFER_ATTEMPTS,
  bytesToDataUrl,
  classifyDownloadFailure,
  isAuthStopStatus,
  isRetryableFileTransferFailure,
  FILE_STORAGE_UNAVAILABLE_CODE,
  nextFileTransferRetryDelayMs,
  partitionFilesForSync,
  pruneConfirmedFileRefs,
  selectFileRefsToSend,
  type UploadCandidate,
} from "../file-transfer";
import {
  VIEWPORT_MIN_SEND_INTERVAL_MS,
  computeViewportBounds,
  fitViewportBounds,
} from "../follow";
import {
  DISPLAY_NAME_CHANGE_EVENT,
  getDisplayName,
  getGuestDisplayName,
  getRemoteCollaboratorProfile,
  type DisplayNameChangeDetail,
} from "../presence";
import { useAccount } from "../account-context";
import { resolvePresenceDisplayName } from "../account-state";
import { useTheme, useThemePreference } from "../theme-context";
import {
  INITIAL_ROOM_ACCESS,
  canEditRoom,
  clearStoredAccessToken,
  getRoomCredential,
  mapAccessErrorMessage,
  readStoredAccessToken,
  resolveServerAccess,
  validateNewPassphraseInput,
  validateUnlockPassphraseInput,
  writeStoredAccessToken,
  type RoomAccessState,
} from "../room-access";
import {
  buildRoomPath,
  consumeLinkFragment,
  getCreatedRoomLinks,
  getStoredLinkKind,
  getStoredLinkToken,
  parseLinkFragment,
  parseShareLinkInput,
  removeStoredLinkKind,
  removeStoredLinkToken,
  setStoredLinkKind,
  setStoredLinkToken,
  writeCreatedRoomLinks,
  type CreatedRoomLinks,
  type StoredLinkKind,
} from "../link-tokens";
import { fetchSnapshots, type RoomServerMessage } from "../history-api";
import { formatRestoredVersionNotice } from "../history-ui";
import {
  createRoomLink,
  deleteRoomLink,
  fetchRoomLinks,
  updateRoomAccess,
  type RoomLinksResponse,
} from "../links-api";
import {
  mapShareLinksError,
  reconcileCreatedLinkTokens,
  shouldDropStoredLinkToken,
} from "../share-links-ui";
import { decodeRoomIdParam } from "../room-router";
import { formatRoomTitle } from "../room-title";
import { fetchRoomMeta, updateRoomMeta } from "../room-meta-api";
import {
  mapRoomNameErrorMessage,
  mergeRoomMeta,
  type RoomNameSaveResult,
} from "../room-name";
import { recordRecentRoom } from "../recent-rooms";
import { createLibraryStorageAdapter } from "../library-storage";
import AccessControl, { type AccessDialogResult } from "./AccessControl";
import ConnectionBadge from "./ConnectionBadge";
import DashboardButton from "./DashboardButton";
import DisplayNameControl from "./DisplayNameControl";
import NoticeToasts from "./NoticeToasts";
import PrivateRoomCard from "./PrivateRoomCard";
import RoomLoading from "./RoomLoading";
import RoomName from "./RoomName";
import ShareDialog, { type ShareActionResult } from "./ShareDialog";
import CommentsPanel, {
  type CommentsFeedEvent,
} from "./CommentsPanel";
import VersionHistoryPanel, {
  type SnapshotsFeedEvent,
} from "./VersionHistoryPanel";
import SlidesPanel from "./SlidesPanel";
import {
  PresentationControlBar,
  PresenterBanner,
} from "./PresentationControls";
import {
  PRESENTATION_BAR_HIDE_MS,
  PRESENTATION_HEARTBEAT_MS,
  applyPresentationMessage,
  clampSlideIndex,
  getPresentationTargetIndex,
  getPresenterDisplayName,
  isPresentShortcut,
  isPresenterStale,
  resolvePresentationKeyAction,
  viewportMatches,
  type ActivePresenter,
  type PresentationKeyAction,
  type PresentationViewport,
} from "../presentation";
import {
  getOrderedSlides,
  type ExcalidrawElementLike,
} from "../slides";
import {
  PointerEventSchema,
  type BufferEventType,
  type ExcalidrawElementChange,
  type FollowEvent,
  type PointerEvent,
  type PresentationEvent,
  type RoomLinksState,
  type RoomMeta,
  type ShareLinkKind,
  type StoredFileRef,
  type SyncElement,
  type SyncFile,
  type ViewAccess,
  type ViewportEvent,
} from "../../types/event.schema";
import {
  buildPostApplyBaseMap,
  collectLiveReferencedFileIds,
  createEmptyRejectedSceneChange,
  elementSignature,
  hasRejectedSceneChange,
  isRetryableServerError,
  isSameFile,
  nextPersistenceRetryDelayMs,
  omitElementsReferencingFiles,
  pruneRejectedSceneChange,
  recordRejectedSceneChange,
  selectElementsToSend,
  selectFilesToSend,
  type RejectedSceneChange,
} from "../../types/scene";

const SYNC_THROTTLE_MS = 50;
const CURSOR_TTL_MS = 15000;
const PRESENCE_HEARTBEAT_MS = 5000;
const CURSOR_SWEEP_INTERVAL_MS = 5000;
const USER_ID_STORAGE_KEY = "excalidraw-userId";

interface SavedPresentationAppState {
  scrollX: number;
  scrollY: number;
  zoom: ReturnType<ExcalidrawImperativeAPI["getAppState"]>["zoom"];
  viewModeEnabled: boolean;
  zenModeEnabled: boolean;
  frameRendering: ReturnType<
    ExcalidrawImperativeAPI["getAppState"]
  >["frameRendering"];
  activeToolType: string;
}

const toSceneSlides = (api: ExcalidrawImperativeAPI) =>
  getOrderedSlides(
    api
      .getSceneElementsIncludingDeleted()
      .slice() as unknown as readonly ExcalidrawElementLike[]
  );

let cachedTabUserId: string | null = null;

/** Personal shape library persisted per browser (not synced to the room). */
const LIBRARY_STORAGE_ADAPTER = createLibraryStorageAdapter();

const createUserId = (): string =>
  `u-${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;

/**
 * Per-tab user id, initialized synchronously (lazily) so pointer events never
 * carry a null/empty userId. Uses sessionStorage so separate tabs are distinct
 * collaborators while a reload keeps the same identity.
 */
const getTabUserId = (): string => {
  if (cachedTabUserId) {
    return cachedTabUserId;
  }
  try {
    const stored = window.sessionStorage.getItem(USER_ID_STORAGE_KEY);
    if (stored) {
      cachedTabUserId = stored;
      return stored;
    }
    const created = createUserId();
    window.sessionStorage.setItem(USER_ID_STORAGE_KEY, created);
    cachedTabUserId = created;
    return created;
  } catch {
    cachedTabUserId = createUserId();
    return cachedTabUserId;
  }
};

const toSyncElements = (elements: readonly unknown[]): SyncElement[] =>
  elements as SyncElement[];

const buildLocalPointerEvent = (
  userId: string,
  pointer: { x: number; y: number; tool: "pointer" | "laser" },
  button: "up" | "down",
  displayName: string | null
): PointerEvent =>
  PointerEventSchema.parse({
    type: "pointer",
    data: {
      userId,
      x: pointer.x,
      y: pointer.y,
      tool: pointer.tool,
      button,
      ...(displayName ? { username: displayName } : {}),
    },
  });

interface UploadTask {
  fileId: string;
  taskKey: string;
  file: SyncFile;
  bytes: Uint8Array;
  mimeType: string;
  status: "queued" | "uploading" | "retrying" | "failed";
  attempt: number;
  controller: AbortController;
  retryTimer: ReturnType<typeof setTimeout> | null;
  cancelled: boolean;
  errorMessage: string | null;
  failedDueToNetwork: boolean;
}

interface DownloadTask {
  ref: StoredFileRef;
  controller: AbortController;
  cancelled: boolean;
  attempt: number;
}

const buildUploadTaskKey = (file: SyncFile): string =>
  `${file.id}:${file.created}:${file.mimeType}:${file.dataURL.length}`;

const mapUploadFailureMessage = (failure: {
  status?: number;
  code?: string;
}): string => {
  if (failure.code === FILE_STORAGE_UNAVAILABLE_CODE) {
    return `Large images (over ${INLINE_LIMIT_LABEL}) aren't supported on this server. The image stays local to this device.`;
  }
  if (failure.code === "ROOM_STORAGE_LIMIT") {
    return "Room image storage is full. The image stays local to this device.";
  }
  if (failure.code === "FILE_TOO_LARGE" || failure.status === 413) {
    return `Image too large to sync (over the ${MAX_UPLOAD_LIMIT_LABEL} limit). It stays local to this device.`;
  }
  if (
    failure.code === "UNSUPPORTED_MEDIA_TYPE" ||
    failure.status === 415
  ) {
    return "Unsupported image type. It stays local to this device.";
  }
  if (isAuthStopStatus(failure.status)) {
    return "Upload needs editing access. The image stays local to this device.";
  }
  if (failure.code === "RATE_LIMITED" || failure.status === 429) {
    return "Couldn't upload image: the room is busy. It stays local to this device.";
  }
  return "Couldn't upload image. It stays local to this device.";
};

const sleepWithAbort = (delayMs: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });

// Excalidraw disables the toggleTheme action whenever `theme` is controlled;
// the custom MainMenu ToggleTheme item needs that action enabled to render.
const EXCALIDRAW_UI_OPTIONS: UIOptions = {
  canvasActions: { toggleTheme: true },
};

const ExcalidrawComponent = () => {
  const { drawId: drawIdParam } = useParams({
    from: "/excalidraw/$drawId",
  });
  const drawId = decodeRoomIdParam(drawIdParam);
  const navigate = useNavigate();

  const [userId] = useState<string>(() => getTabUserId());
  const account = useAccount();
  const theme = useTheme();
  const [themePreference, setThemePreference] = useThemePreference();
  const [localDisplayName, setLocalDisplayNameState] = useState<string | null>(
    () => getDisplayName()
  );
  // Signed-in accounts use their saved display name (null → derived Guest
  // name); signed-out and accounts-disabled users keep the local fallback.
  const displayName = resolvePresenceDisplayName(
    {
      enabled: account.enabled,
      status: account.status,
      user: account.user,
    },
    localDisplayName
  );
  const displayNameRef = useRef(displayName);
  displayNameRef.current = displayName;
  const [notices, setNotices] = useState<ClientNotice[]>([]);
  const [snapshotsEvent, setSnapshotsEvent] =
    useState<SnapshotsFeedEvent | null>(null);
  const snapshotsEventSeqRef = useRef(0);
  const [commentsEvents, setCommentsEvents] = useState<CommentsFeedEvent[]>([]);
  const commentsEventSeqRef = useRef(0);
  const [commentsSyncKey, setCommentsSyncKey] = useState(0);
  const [presenting, setPresenting] = useState(false);
  const [presentationInfo, setPresentationInfo] = useState<{
    slideId: string | null;
    index: number;
    count: number;
  }>({ slideId: null, index: 0, count: 0 });
  const [presentationBarVisible, setPresentationBarVisible] = useState(true);
  const [presentationLaserActive, setPresentationLaserActive] = useState(false);
  const [activePresenter, setActivePresenter] = useState<ActivePresenter | null>(
    null
  );
  const [followingPresenterId, setFollowingPresenterId] = useState<
    string | null
  >(null);
  const [followingSlide, setFollowingSlide] = useState<{
    index: number;
    count: number;
  } | null>(null);
  const restoredNoticeAbortRef = useRef<AbortController | null>(null);
  const [roomMeta, setRoomMeta] = useState<RoomMeta | null>(null);
  const [pendingRoomName, setPendingRoomName] = useState<{
    name: string | null;
  } | null>(null);
  const roomRenameIdRef = useRef(0);
  // Bumped on every socket open so meta changes missed while disconnected
  // (their broadcast went to no one) are refetched after reconnect.
  const [metaFetchKey, setMetaFetchKey] = useState(0);
  const [excalidrawAPI, setExcalidrawAPI] =
    useState<ExcalidrawImperativeAPI | null>(null);
  const [initialLinkToken] = useState<string | null>(() => {
    try {
      const fragmentToken = parseLinkFragment(window.location.hash);
      if (fragmentToken) {
        return fragmentToken;
      }
    } catch {
      // Ignore environments without window location; storage lookup still works.
    }
    return getStoredLinkToken(drawId);
  });
  const [initialAccessToken] = useState<string | null>(() =>
    readStoredAccessToken(drawId)
  );
  const [initialStoredLinkKind] = useState<StoredLinkKind | null>(() =>
    getStoredLinkKind(drawId)
  );
  const storedLinkKindRef = useRef<StoredLinkKind | null>(
    initialStoredLinkKind
  );
  const [linkToken, setLinkTokenState] = useState<string | null>(
    initialLinkToken
  );
  const linkTokenRef = useRef<string | null>(initialLinkToken);
  const updateLinkToken = useCallback(
    (token: string | null, kind?: StoredLinkKind) => {
      linkTokenRef.current = token;
      setLinkTokenState(token);
      if (token) {
        setStoredLinkToken(drawId, token);
        if (kind) {
          storedLinkKindRef.current = kind;
          setStoredLinkKind(drawId, kind);
        } else {
          storedLinkKindRef.current = null;
          removeStoredLinkKind(drawId);
        }
      } else {
        storedLinkKindRef.current = null;
        removeStoredLinkToken(drawId);
      }
    },
    [drawId]
  );
  const rememberStoredLinkKind = useCallback(
    (kind: StoredLinkKind) => {
      if (storedLinkKindRef.current === kind) {
        return;
      }
      storedLinkKindRef.current = kind;
      setStoredLinkKind(drawId, kind);
    },
    [drawId]
  );
  const [access, setAccessState] = useState<RoomAccessState>(
    INITIAL_ROOM_ACCESS
  );
  const accessRef = useRef<RoomAccessState>(INITIAL_ROOM_ACCESS);
  const accessTokenRef = useRef<string | null>(initialAccessToken);
  const autoAuthPendingRef = useRef(false);
  const pendingMutationRef = useRef<{ type: "set" | "remove" } | null>(null);
  const forceReplaceNextSnapshotRef = useRef(false);
  const suppressNextAutoDowngradeRef = useRef(false);
  const requestSetupRef = useRef<() => boolean>(() => false);

  const [linksState, setLinksState] = useState<RoomLinksState | null>(null);
  const linksStateRef = useRef<RoomLinksState | null>(null);
  const viewAccessRef = useRef<ViewAccess | null>(null);
  const [createdLinks, setCreatedLinks] = useState<CreatedRoomLinks>(() =>
    getCreatedRoomLinks(drawId)
  );
  const createdLinksRef = useRef<CreatedRoomLinks>(createdLinks);
  const [linksLoadError, setLinksLoadError] = useState<string | null>(null);
  const [linksLoading, setLinksLoading] = useState(false);
  const linksRequestIdRef = useRef(0);

  const [privateVisible, setPrivateVisible] = useState(false);
  const [privateError, setPrivateError] = useState<string | null>(null);
  const [privateBusy, setPrivateBusy] = useState(false);
  const awaitingPrivateAuthRef = useRef<
    { kind: "passphrase"; passphrase: string } | { kind: "link" } | null
  >(null);
  const lastAutoReconnectTokenRef = useRef<string | null>(null);
  const stopSocketRef = useRef<((reason?: string) => void) | null>(null);
  const reconnectSocketRef = useRef<(() => void) | null>(null);
  const terminalReasonRef = useRef<string | null>(null);
  const inFlightLinkMutationRef = useRef(false);

  const persistCreatedLinks = useCallback(
    (next: CreatedRoomLinks) => {
      createdLinksRef.current = next;
      setCreatedLinks(next);
      writeCreatedRoomLinks(drawId, next);
    },
    [drawId]
  );

  const applyAuthViewAccess = useCallback((next: ViewAccess) => {
    viewAccessRef.current = next;
    const current = linksStateRef.current;
    if (current && current.viewAccess !== next) {
      const updated = { ...current, viewAccess: next };
      linksStateRef.current = updated;
      setLinksState(updated);
    }
  }, []);

  const getCurrentLinkKind = useCallback((): StoredLinkKind | null => {
    const token = linkTokenRef.current;
    if (!token) {
      return null;
    }
    const created = createdLinksRef.current;
    if (created.view === token) {
      return "view";
    }
    if (created.edit === token) {
      return "edit";
    }
    return storedLinkKindRef.current;
  }, []);

  const applyLinksState = useCallback(
    (next: RoomLinksState) => {
      const previous = linksStateRef.current;
      if (
        linkTokenRef.current &&
        shouldDropStoredLinkToken({
          kind: getCurrentLinkKind(),
          previous,
          next,
        })
      ) {
        updateLinkToken(null);
      }
      const reconciled = reconcileCreatedLinkTokens(
        createdLinksRef.current,
        previous,
        next
      );
      if (
        reconciled.view !== createdLinksRef.current.view ||
        reconciled.edit !== createdLinksRef.current.edit
      ) {
        persistCreatedLinks(reconciled);
      }
      linksStateRef.current = next;
      viewAccessRef.current = next.viewAccess;
      setLinksState(next);
    },
    [getCurrentLinkKind, persistCreatedLinks, updateLinkToken]
  );

  const refreshLinks = useCallback(async (): Promise<RoomLinksState | null> => {
    const requestId = linksRequestIdRef.current + 1;
    linksRequestIdRef.current = requestId;
    setLinksLoading(true);
    const result = await fetchRoomLinks(drawId);
    if (requestId !== linksRequestIdRef.current) {
      return linksStateRef.current;
    }
    setLinksLoading(false);
    if (result.ok) {
      setLinksLoadError(null);
      applyLinksState(result.state);
      return result.state;
    }
    if (!result.aborted) {
      setLinksLoadError(mapShareLinksError(result, "load"));
    }
    return null;
  }, [drawId, applyLinksState]);

  const getCredential = useCallback(
    () => getRoomCredential(accessTokenRef.current, linkTokenRef.current),
    []
  );

  useEffect(() => {
    try {
      consumeLinkFragment(drawId, window);
    } catch {
      // Ignore environments without window history.
    }
  }, [drawId]);

  const updateAccessState = useCallback((next: RoomAccessState) => {
    accessRef.current = next;
    setAccessState(next);
  }, []);

  const applyServerRoomMeta = useCallback((incoming: RoomMeta) => {
    setRoomMeta((current) => mergeRoomMeta(current, incoming));
  }, []);

  const clearAccessToken = useCallback(() => {
    accessTokenRef.current = null;
    clearStoredAccessToken(drawId);
  }, [drawId]);

  const storeAccessToken = useCallback(
    (token: string) => {
      accessTokenRef.current = token;
      writeStoredAccessToken(drawId, token);
    },
    [drawId]
  );

  const pushNotice = useCallback((notice: ClientNotice) => {
    setNotices((current) => upsertNotice(current, notice));
  }, []);

  const handleDismissNotice = useCallback((noticeId: string) => {
    setNotices((current) => dismissNotice(current, noticeId));
  }, []);

  /**
   * Broadcast to everyone that a version was restored. Resolves the restored
   * version's timestamp from the snapshot list; falls back to "restored an
   * earlier version" when it can't be looked up.
   */
  const showRestoredVersionNotice = useCallback(
    async (by: string | null, snapshotId: string) => {
      if (restoredNoticeAbortRef.current) {
        restoredNoticeAbortRef.current.abort();
      }
      const controller = new AbortController();
      restoredNoticeAbortRef.current = controller;
      let createdAt: number | null = null;
      try {
        const list = await fetchSnapshots(drawId, {
          authToken: getCredential()?.token ?? null,
          signal: controller.signal,
        });
        const match = list.find((item) => item.id === snapshotId);
        createdAt = match?.createdAt ?? null;
      } catch {
        createdAt = null;
      }
      if (controller.signal.aborted) {
        return;
      }
      if (restoredNoticeAbortRef.current === controller) {
        restoredNoticeAbortRef.current = null;
      }
      pushNotice(
        createVersionRestoredNotice(
          formatRestoredVersionNotice({ by, createdAt })
        )
      );
    },
    [drawId, getCredential, pushNotice]
  );

  const clearRecoveredServerNotices = useCallback(() => {
    setNotices((current) => {
      const next = clearServerNotices(current);
      return next.length === current.length ? current : next;
    });
  }, []);

  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const sendEventRef = useRef<((event: BufferEventType) => void) | null>(null);

  useHandleLibrary({ excalidrawAPI, adapter: LIBRARY_STORAGE_ADAPTER });

  const hydratedRef = useRef(false);
  const [hydrated, setHydrated] = useState(false);
  const pendingSnapshotRef = useRef<ExcalidrawElementChange | null>(null);
  const baseElementsRef = useRef<Map<string, SyncElement>>(new Map());
  const baseFilesRef = useRef<Map<string, SyncFile>>(new Map());
  const baseFileRefsRef = useRef<Map<string, StoredFileRef>>(new Map());
  const uploadedFileRefsRef = useRef<Map<string, StoredFileRef>>(new Map());
  const sentFileRefsRef = useRef<Map<string, StoredFileRef>>(new Map());
  const sentElementsRef = useRef<Map<string, string>>(new Map());
  const sentFilesRef = useRef<Map<string, SyncFile>>(new Map());
  const rejectedSceneChangeRef = useRef<RejectedSceneChange>(
    createEmptyRejectedSceneChange()
  );
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistenceRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const persistenceRetryAttemptRef = useRef(0);
  const blockedFileWarningsRef = useRef<Map<string, string>>(new Map());
  const uploadTasksRef = useRef<Map<string, UploadTask>>(new Map());
  // Set once the server reports it has no large-image storage (no R2 bucket).
  const fileStorageUnavailableRef = useRef(false);
  const uploadQueueRef = useRef<UploadTask[]>([]);
  const activeUploadsRef = useRef(0);
  const uploadNoticeSignatureRef = useRef("");
  const activeDownloadsRef = useRef<Map<string, DownloadTask>>(new Map());
  const abortAllTransfersRef = useRef<() => void>(() => {});
  const cursorTimestampsRef = useRef<Map<string, number>>(new Map());
  const lastPointerRef = useRef<{
    x: number;
    y: number;
    tool: "pointer" | "laser";
    button: "up" | "down";
  } | null>(null);
  /** Remote users following this local user (from received `follow` frames). */
  const followersRef = useRef<Set<string>>(new Set());
  /** Remote user this local user is currently following. */
  const followedUserIdRef = useRef<string | null>(null);
  const viewportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastViewportSentAtRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const presentingRef = useRef(false);
  const savedPresentationAppStateRef =
    useRef<SavedPresentationAppState | null>(null);
  const presentationSlideIdRef = useRef<string | null>(null);
  const presentationIndexRef = useRef(0);
  const presentationHeartbeatTimerRef = useRef<ReturnType<
    typeof setInterval
  > | null>(null);
  const presentationBarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const fullscreenEnteredRef = useRef(false);
  const activePresenterRef = useRef<ActivePresenter | null>(null);
  const followingPresenterIdRef = useRef<string | null>(null);
  const followViewportGuardRef = useRef<{
    until: number;
    expected: PresentationViewport | null;
  }>({ until: 0, expected: null });
  const followGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const startPresentingRef = useRef<(slideId?: string | null) => void>(
    () => {}
  );
  const stopPresentingRef = useRef<() => void>(() => {});

  /**
   * Keep the local user in Excalidraw's collaborator map so the avatar list
   * shows them with their current display name (or Guest fallback).
   */
  const syncLocalCollaborator = useCallback(
    (api: ExcalidrawImperativeAPI, name: string | null) => {
      const selfId = userId as SocketId;
      const collaborators = new Map(api.getAppState().collaborators);
      const existing = collaborators.get(selfId);
      const profile = getRemoteCollaboratorProfile(userId, name);
      const localCollaborator: Collaborator = {
        ...existing,
        ...profile,
        socketId: selfId,
        isCurrentUser: true,
      };
      collaborators.set(selfId, localCollaborator);
      api.updateScene({
        collaborators,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    },
    [userId]
  );

  const flushLocalChanges = () => {
    const api = apiRef.current;
    const send = sendEventRef.current;
    if (!api || !send || !hydratedRef.current) {
      return;
    }

    const rawCurrentFiles = api.getFiles() as unknown as Record<
      string,
      SyncFile
    >;
    const currentFileIds = new Set(Object.keys(rawCurrentFiles));
    const partition = partitionFilesForSync(rawCurrentFiles);

    for (const fileId of blockedFileWarningsRef.current.keys()) {
      if (!currentFileIds.has(fileId)) {
        blockedFileWarningsRef.current.delete(fileId);
      }
    }

    const uploadOmissionIds = new Set<string>();
    for (const blocked of partition.blocked) {
      uploadOmissionIds.add(blocked.fileId);
      if (
        blockedFileWarningsRef.current.get(blocked.fileId) === blocked.reason
      ) {
        continue;
      }
      blockedFileWarningsRef.current.set(blocked.fileId, blocked.reason);
      pushNotice(createBlockedFileNotice(blocked.fileId, blocked.reason));
    }

    const uploadCandidatesById = new Map<string, UploadCandidate>(
      partition.uploads.map((candidate) => [candidate.fileId, candidate])
    );

    // Cancel uploads for files that were removed, turned inline/blocked, are
    // already server-known via fileRefs, or whose content changed.
    let uploadTasksChanged = false;
    for (const task of Array.from(uploadTasksRef.current.values())) {
      const candidate = uploadCandidatesById.get(task.fileId);
      const shouldCancel =
        !candidate ||
        baseFileRefsRef.current.has(task.fileId) ||
        buildUploadTaskKey(candidate.file) !== task.taskKey;
      if (shouldCancel) {
        cancelUploadTask(task);
        uploadTasksChanged = true;
      }
    }

    let enqueuedUpload = false;
    for (const candidate of partition.uploads) {
      const fileId = candidate.fileId;
      if (baseFileRefsRef.current.has(fileId)) {
        // Server already knows this file as an R2 ref (including downloaded
        // files); never upload or inline it again.
        continue;
      }
      if (uploadedFileRefsRef.current.has(fileId)) {
        // Upload succeeded and the server-returned ref is ready to announce.
        continue;
      }
      if (uploadTasksRef.current.has(fileId)) {
        // Pending, retrying, or terminally failed: keep image elements local
        // and out of outgoing frames until the ref exists server-side.
        uploadOmissionIds.add(fileId);
        continue;
      }
      if (!canEditRoom(accessRef.current)) {
        uploadOmissionIds.add(fileId);
        continue;
      }
      const task: UploadTask = {
        fileId,
        taskKey: buildUploadTaskKey(candidate.file),
        file: candidate.file,
        bytes: candidate.bytes,
        mimeType: candidate.mimeType,
        status: "queued",
        attempt: 0,
        controller: new AbortController(),
        retryTimer: null,
        cancelled: false,
        errorMessage: null,
        failedDueToNetwork: false,
      };
      uploadTasksRef.current.set(fileId, task);
      uploadQueueRef.current.push(task);
      uploadOmissionIds.add(fileId);
      enqueuedUpload = true;
    }
    if (uploadTasksChanged || enqueuedUpload) {
      updateUploadNotice();
    }
    if (enqueuedUpload) {
      pumpUploadQueue();
    }

    const currentSceneElements = toSyncElements(
      api.getSceneElementsIncludingDeleted()
    );
    const knownAllowedFileIds = new Set<string>([
      ...baseFileRefsRef.current.keys(),
      ...baseFilesRef.current.keys(),
      ...Object.keys(partition.inline),
      ...uploadedFileRefsRef.current.keys(),
    ]);
    const validImageElements = currentSceneElements.filter((element) => {
      const candidate = element as { type?: unknown; fileId?: unknown };
      if (candidate.type !== "image") {
        return true;
      }
      // Drop transient image placeholders whose fileId isn't assigned yet;
      // they are re-sent once Excalidraw links them to a real file.
      return typeof candidate.fileId === "string" && candidate.fileId.length > 0;
    });
    for (const element of validImageElements) {
      const candidate = element as { type?: unknown; fileId?: unknown };
      if (
        candidate.type === "image" &&
        typeof candidate.fileId === "string" &&
        !knownAllowedFileIds.has(candidate.fileId)
      ) {
        uploadOmissionIds.add(candidate.fileId);
      }
    }

    const currentElements = omitElementsReferencingFiles(
      validImageElements,
      uploadOmissionIds
    );
    const liveReferencedFileIds = collectLiveReferencedFileIds(currentElements);
    const hadRejectedChange = hasRejectedSceneChange(
      rejectedSceneChangeRef.current
    );
    const rejectedChange = pruneRejectedSceneChange({
      rejected: rejectedSceneChangeRef.current,
      elements: currentElements,
      files: rawCurrentFiles,
      baseElements: baseElementsRef.current,
      baseFiles: baseFilesRef.current,
      baseFileRefs: baseFileRefsRef.current,
    });
    rejectedSceneChangeRef.current = rejectedChange;

    const elements = selectElementsToSend(
      currentElements,
      baseElementsRef.current,
      sentElementsRef.current
    ).filter(
      (element) =>
        rejectedChange.elements.get(element.id) !== elementSignature(element)
    );
    // Files may only accompany live elements selected in this outgoing change;
    // this lets a changed/restored image resend its rejected file while a
    // repeated onChange for an unchanged rejected payload stays blocked.
    const selectedLiveFileIds = collectLiveReferencedFileIds(elements);

    const inlineFilesForSend: Record<string, SyncFile> = {};
    for (const [fileId, file] of Object.entries(partition.inline)) {
      if (baseFileRefsRef.current.has(fileId)) {
        continue;
      }
      // Excalidraw retains image files for deleted elements (for undo);
      // tombstone-only or orphaned files must not bloat the outgoing scene.
      if (!liveReferencedFileIds.has(fileId)) {
        continue;
      }
      if (
        rejectedChange.files.has(fileId) &&
        !selectedLiveFileIds.has(fileId)
      ) {
        continue;
      }
      inlineFilesForSend[fileId] = file;
    }
    const files = selectFilesToSend(
      inlineFilesForSend,
      baseFilesRef.current,
      sentFilesRef.current
    );
    const fileList = Object.values(files);

    const eligibleFileRefs = Array.from(
      uploadedFileRefsRef.current.values()
    ).filter(
      (ref) =>
        liveReferencedFileIds.has(ref.id) &&
        (!rejectedChange.fileRefs.has(ref.id) ||
          selectedLiveFileIds.has(ref.id))
    );
    const fileRefs = selectFileRefsToSend(
      eligibleFileRefs,
      baseFileRefsRef.current,
      sentFileRefsRef.current
    );
    const fileRefList = Object.values(fileRefs);

    if (
      elements.length === 0 &&
      fileList.length === 0 &&
      fileRefList.length === 0
    ) {
      if (hadRejectedChange && !hasRejectedSceneChange(rejectedChange)) {
        // The rejected content was removed (for example undoing the paste),
        // so the local scene matches the server again.
        clearRecoveredServerNotices();
      }
      return;
    }

    for (const element of elements) {
      sentElementsRef.current.set(element.id, elementSignature(element));
    }
    for (const file of fileList) {
      sentFilesRef.current.set(file.id, file);
    }
    for (const ref of fileRefList) {
      sentFileRefsRef.current.set(ref.id, ref);
    }

    send({
      type: "elementChange",
      data: elements,
      ...(fileList.length > 0 ? { files } : {}),
      ...(fileRefList.length > 0 ? { fileRefs } : {}),
    });
  };

  const scheduleSync = () => {
    if (!hydratedRef.current || syncTimerRef.current !== null) {
      return;
    }
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null;
      flushLocalChanges();
    }, SYNC_THROTTLE_MS);
  };

  const clearPersistenceRetry = () => {
    if (persistenceRetryTimerRef.current !== null) {
      clearTimeout(persistenceRetryTimerRef.current);
      persistenceRetryTimerRef.current = null;
    }
  };

  const schedulePersistenceRetry = () => {
    if (!hydratedRef.current || persistenceRetryTimerRef.current !== null) {
      return;
    }
    const delay = nextPersistenceRetryDelayMs(
      persistenceRetryAttemptRef.current
    );
    persistenceRetryAttemptRef.current += 1;
    persistenceRetryTimerRef.current = setTimeout(() => {
      persistenceRetryTimerRef.current = null;
      scheduleSync();
    }, delay);
  };

  const updateUploadNotice = () => {
    const tasks = Array.from(uploadTasksRef.current.values());
    const hasActive = tasks.some((task) => task.status !== "failed");
    const anyRetrying = tasks.some((task) => task.status === "retrying");
    let next: ClientNotice | null = null;
    if (hasActive) {
      next = {
        id: "file-upload",
        tone: "warning",
        message: anyRetrying ? "Retrying image upload…" : "Uploading image…",
      };
    } else {
      const failed = tasks.filter(
        (task) => task.status === "failed" && task.errorMessage
      );
      const latest = failed[failed.length - 1];
      if (latest?.errorMessage) {
        next = {
          id: "file-upload",
          tone: "warning",
          message: latest.errorMessage,
          autoDismissMs: 10_000,
        };
      }
    }
    const signature = next
      ? `${next.tone}:${next.message}:${next.autoDismissMs ?? ""}`
      : "";
    if (signature === uploadNoticeSignatureRef.current) {
      return;
    }
    uploadNoticeSignatureRef.current = signature;
    setNotices((current) =>
      next ? upsertNotice(current, next) : dismissNotice(current, "file-upload")
    );
  };

  const cancelUploadTask = (task: UploadTask) => {
    task.cancelled = true;
    if (task.retryTimer !== null) {
      clearTimeout(task.retryTimer);
      task.retryTimer = null;
    }
    try {
      task.controller.abort();
    } catch {
      // ignore
    }
    if (uploadTasksRef.current.get(task.fileId) === task) {
      uploadTasksRef.current.delete(task.fileId);
    }
    uploadQueueRef.current = uploadQueueRef.current.filter(
      (item) => item !== task
    );
  };

  const abortUploadTasks = () => {
    for (const task of Array.from(uploadTasksRef.current.values())) {
      cancelUploadTask(task);
    }
    uploadTasksRef.current.clear();
    uploadQueueRef.current = [];
    updateUploadNotice();
  };

  const runUploadTask = async (task: UploadTask) => {
    try {
      if (
        task.cancelled ||
        uploadTasksRef.current.get(task.fileId) !== task
      ) {
        return;
      }
      if (fileStorageUnavailableRef.current) {
        task.status = "failed";
        task.failedDueToNetwork = false;
        task.errorMessage = mapUploadFailureMessage({
          code: FILE_STORAGE_UNAVAILABLE_CODE,
        });
        updateUploadNotice();
        return;
      }
      task.attempt += 1;
      task.status = task.attempt > 1 ? "retrying" : "uploading";
      updateUploadNotice();
      const authToken = getCredential()?.token ?? null;
      const result = await uploadRoomFile(
        drawId,
        {
          file: task.file,
          bytes: task.bytes,
          mimeType: task.mimeType,
          authToken,
        },
        { signal: task.controller.signal }
      );
      if (
        task.cancelled ||
        uploadTasksRef.current.get(task.fileId) !== task
      ) {
        return;
      }
      if (result.ok) {
        uploadedFileRefsRef.current.set(task.fileId, result.fileRef);
        uploadTasksRef.current.delete(task.fileId);
        updateUploadNotice();
        scheduleSync();
        return;
      }
      if (result.aborted) {
        return;
      }
      if (
        isRetryableFileTransferFailure(result) &&
        task.attempt < MAX_FILE_TRANSFER_ATTEMPTS
      ) {
        task.status = "retrying";
        updateUploadNotice();
        const delay = nextFileTransferRetryDelayMs(
          task.attempt - 1,
          result.retryAfterMs
        );
        task.retryTimer = setTimeout(() => {
          task.retryTimer = null;
          if (
            task.cancelled ||
            uploadTasksRef.current.get(task.fileId) !== task
          ) {
            return;
          }
          task.status = "queued";
          uploadQueueRef.current.push(task);
          updateUploadNotice();
          pumpUploadQueue();
        }, delay);
        return;
      }
      if (result.code === FILE_STORAGE_UNAVAILABLE_CODE) {
        fileStorageUnavailableRef.current = true;
      }
      task.status = "failed";
      task.failedDueToNetwork = Boolean(result.network);
      task.errorMessage = mapUploadFailureMessage({
        status: result.status,
        code: result.code,
      });
      updateUploadNotice();
    } catch (error) {
      if (
        task.cancelled ||
        uploadTasksRef.current.get(task.fileId) !== task
      ) {
        return;
      }
      console.error("Failed to upload room image", error);
      task.status = "failed";
      task.failedDueToNetwork =
        typeof navigator !== "undefined" && navigator.onLine === false;
      task.errorMessage =
        "Couldn't upload image. It stays local to this device.";
      updateUploadNotice();
    } finally {
      activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1);
      pumpUploadQueue();
    }
  };

  const pumpUploadQueue = () => {
    while (activeUploadsRef.current < FILE_TRANSFER_CONCURRENCY) {
      const task = uploadQueueRef.current.shift();
      if (!task) {
        break;
      }
      if (
        task.cancelled ||
        uploadTasksRef.current.get(task.fileId) !== task
      ) {
        continue;
      }
      activeUploadsRef.current += 1;
      void runUploadTask(task);
    }
  };

  /**
   * Retry uploads that exhausted their attempts while the network was down
   * once connectivity returns (browser online event or socket reconnect).
   * Server/HTTP terminal failures stay local-only until the file changes or the
   * room reloads.
   */
  const requeueNetworkFailedUploads = () => {
    if (!canEditRoom(accessRef.current)) {
      return;
    }
    let requeued = false;
    for (const task of uploadTasksRef.current.values()) {
      if (
        task.status !== "failed" ||
        !task.failedDueToNetwork ||
        task.cancelled
      ) {
        continue;
      }
      task.failedDueToNetwork = false;
      task.attempt = 0;
      task.errorMessage = null;
      task.status = "queued";
      task.controller = new AbortController();
      uploadQueueRef.current.push(task);
      requeued = true;
    }
    if (requeued) {
      updateUploadNotice();
      pumpUploadQueue();
    }
  };
  const requeueNetworkFailedUploadsRef = useRef(requeueNetworkFailedUploads);
  requeueNetworkFailedUploadsRef.current = requeueNetworkFailedUploads;

  const abortDownloadTasks = () => {
    const tasks = Array.from(activeDownloadsRef.current.values());
    activeDownloadsRef.current.clear();
    for (const task of tasks) {
      task.cancelled = true;
      try {
        task.controller.abort();
      } catch {
        // ignore
      }
    }
  };

  const runDownloadTask = async (task: DownloadTask) => {
    try {
      while (true) {
        if (
          task.cancelled ||
          activeDownloadsRef.current.get(task.ref.id) !== task
        ) {
          return;
        }
        const result = await downloadRoomFile(drawId, task.ref.id, {
          signal: task.controller.signal,
          authToken: getCredential()?.token ?? null,
        });
        if (
          task.cancelled ||
          activeDownloadsRef.current.get(task.ref.id) !== task
        ) {
          return;
        }
        if (result.ok) {
          const api = apiRef.current;
          if (!api) {
            return;
          }
          const dataURL = bytesToDataUrl(result.bytes, task.ref.mimeType);
          const file = {
            id: task.ref.id,
            mimeType: task.ref.mimeType,
            dataURL,
            created: task.ref.created,
            ...(task.ref.version !== undefined
              ? { version: task.ref.version }
              : {}),
            lastRetrieved: Date.now(),
          } as unknown as BinaryFileData;
          try {
            api.addFiles([file]);
            api.updateScene({
              elements: api.getSceneElementsIncludingDeleted(),
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          } catch (error) {
            console.error("Failed to add downloaded room file", error);
          }
          setNotices((current) =>
            dismissNotice(current, `file-download:${task.ref.id}`)
          );
          return;
        }
        if (result.aborted) {
          return;
        }
        const disposition = classifyDownloadFailure({
          attempt: task.attempt,
          status: result.status,
          network: result.network,
        });
        if (disposition === "terminal") {
          pushNotice(createDownloadFailedNotice(task.ref.id));
          return;
        }
        const delay = nextFileTransferRetryDelayMs(
          task.attempt,
          result.retryAfterMs
        );
        task.attempt += 1;
        await sleepWithAbort(delay, task.controller.signal);
      }
    } catch (error) {
      if (task.cancelled) {
        return;
      }
      console.error("Failed to download room image", error);
      pushNotice(createDownloadFailedNotice(task.ref.id));
    } finally {
      if (activeDownloadsRef.current.get(task.ref.id) === task) {
        activeDownloadsRef.current.delete(task.ref.id);
      }
    }
  };

  const enqueueMissingDownloads = (
    api: ExcalidrawImperativeAPI,
    refs: StoredFileRef[]
  ) => {
    if (refs.length === 0) {
      return;
    }
    let presentFiles: Record<string, unknown> = {};
    try {
      presentFiles = api.getFiles() as unknown as Record<string, unknown>;
    } catch {
      presentFiles = {};
    }
    for (const ref of refs) {
      if (presentFiles && presentFiles[ref.id]) {
        continue;
      }
      if (activeDownloadsRef.current.has(ref.id)) {
        continue;
      }
      const task: DownloadTask = {
        ref,
        controller: new AbortController(),
        cancelled: false,
        attempt: 0,
      };
      activeDownloadsRef.current.set(ref.id, task);
      void runDownloadTask(task);
    }
  };

  abortAllTransfersRef.current = () => {
    abortUploadTasks();
    abortDownloadTasks();
  };

  const handleExternalDowngrade = (requestFreshSnapshot: boolean) => {
    clearAccessToken();
    autoAuthPendingRef.current = false;
    suppressNextAutoDowngradeRef.current = false;
    abortUploadTasks();
    uploadedFileRefsRef.current.clear();
    sentFileRefsRef.current.clear();
    sentElementsRef.current.clear();
    sentFilesRef.current.clear();
    rejectedSceneChangeRef.current = createEmptyRejectedSceneChange();
    pushNotice(createViewOnlyNotice());
    if (requestFreshSnapshot) {
      forceReplaceNextSnapshotRef.current = true;
      requestSetupRef.current();
    }
  };

  const applyRemoteSnapshot = (event: ExcalidrawElementChange) => {
    lastAutoReconnectTokenRef.current = null;
    const api = apiRef.current;
    if (!api) {
      pendingSnapshotRef.current = event;
      return;
    }

    let forceReplace = forceReplaceNextSnapshotRef.current;
    forceReplaceNextSnapshotRef.current = false;
    if (event.auth && !pendingMutationRef.current) {
      const resolution = resolveServerAccess(accessRef.current, event.auth);
      if (resolution.clearStoredToken) {
        clearAccessToken();
      }
      updateAccessState(resolution.next);
      autoAuthPendingRef.current = false;
      if (resolution.transition === "downgrade") {
        if (suppressNextAutoDowngradeRef.current) {
          // A transient auto-auth failure (e.g. rate limit) keeps the saved
          // passphrase for the next reconnect instead of wiping it.
          suppressNextAutoDowngradeRef.current = false;
        } else {
          handleExternalDowngrade(false);
          forceReplace = true;
        }
      } else {
        suppressNextAutoDowngradeRef.current = false;
      }
    }

    const localElements = api.getSceneElementsIncludingDeleted();
    let reconciledElements: typeof localElements;
    let restoredRemoteElements: ReturnType<typeof restoreElements>;
    try {
      restoredRemoteElements = restoreElements(
        event.data as unknown as Parameters<typeof restoreElements>[0],
        null
      );
      if (forceReplace) {
        reconciledElements = restoredRemoteElements as unknown as typeof localElements;
      } else {
        reconciledElements = reconcileElements(
          localElements,
          restoredRemoteElements as unknown as Parameters<
            typeof reconcileElements
          >[1],
          api.getAppState()
        ) as unknown as typeof localElements;
      }
    } catch (error) {
      console.error("Failed to reconcile remote scene", error);
      return;
    }

    const remoteElements = toSyncElements(event.data);
    const remoteFiles = (event.files ?? {}) as Record<string, SyncFile>;
    const remoteFileRefs = (event.fileRefs ?? {}) as Record<
      string,
      StoredFileRef
    >;

    if (forceReplace) {
      baseElementsRef.current = new Map(
        toSyncElements(restoredRemoteElements).map((element) => [
          element.id,
          element,
        ])
      );
      abortUploadTasks();
      uploadedFileRefsRef.current.clear();
      sentFileRefsRef.current.clear();
      sentElementsRef.current.clear();
      sentFilesRef.current.clear();
      rejectedSceneChangeRef.current = createEmptyRejectedSceneChange();
    } else {
      baseElementsRef.current = buildPostApplyBaseMap(
        remoteElements,
        toSyncElements(reconciledElements),
        toSyncElements(localElements),
        toSyncElements(restoredRemoteElements)
      );
    }
    baseFilesRef.current = new Map(
      Object.values(remoteFiles).map((file) => [file.id, file])
    );
    baseFileRefsRef.current = new Map(
      Object.values(remoteFileRefs).map((ref) => [ref.id, ref])
    );
    if (!forceReplace) {
      pruneConfirmedFileRefs(
        uploadedFileRefsRef.current,
        sentFileRefsRef.current,
        baseFileRefsRef.current
      );
    }

    for (const [id, signature] of sentElementsRef.current) {
      const base = baseElementsRef.current.get(id);
      if (base && elementSignature(base) === signature) {
        sentElementsRef.current.delete(id);
      }
    }
    for (const [id, sentFile] of sentFilesRef.current) {
      const base = baseFilesRef.current.get(id);
      if (base && isSameFile(base, sentFile)) {
        sentFilesRef.current.delete(id);
      }
    }

    const fileList = Object.values(remoteFiles);
    if (fileList.length > 0) {
      try {
        api.addFiles(fileList as unknown as BinaryFileData[]);
      } catch (error) {
        console.error("Failed to add remote files", error);
      }
    }

    hydratedRef.current = true;
    setHydrated(true);
    clearPersistenceRetry();
    persistenceRetryAttemptRef.current = 0;
    clearRecoveredServerNotices();
    api.updateScene({
      elements: reconciledElements,
      captureUpdate: CaptureUpdateAction.NEVER,
    });

    const remoteRefList = Object.values(remoteFileRefs);
    if (remoteRefList.length > 0) {
      enqueueMissingDownloads(api, remoteRefList);
    }

    // Preserve/send any local edits (including edits made before hydration).
    scheduleSync();
  };

  const clearViewportTimer = () => {
    if (viewportTimerRef.current !== null) {
      clearTimeout(viewportTimerRef.current);
      viewportTimerRef.current = null;
    }
  };

  const sendViewportNow = () => {
    const api = apiRef.current;
    const send = sendEventRef.current;
    if (!api || !send || followersRef.current.size === 0) {
      return;
    }
    const appState = api.getAppState();
    const bounds = computeViewportBounds({
      scrollX: appState.scrollX,
      scrollY: appState.scrollY,
      zoom: appState.zoom.value,
      width: appState.width,
      height: appState.height,
    });
    lastViewportSentAtRef.current = Date.now();
    send({
      type: "viewport",
      data: { userId, bounds },
    });
  };

  /**
   * Broadcast the local visible scene bounds while followers exist, at most
   * once per VIEWPORT_MIN_SEND_INTERVAL_MS with a trailing send.
   */
  const scheduleViewportBroadcast = () => {
    if (followersRef.current.size === 0) {
      return;
    }
    const elapsed = Date.now() - lastViewportSentAtRef.current;
    if (elapsed >= VIEWPORT_MIN_SEND_INTERVAL_MS) {
      clearViewportTimer();
      sendViewportNow();
      return;
    }
    if (viewportTimerRef.current === null) {
      viewportTimerRef.current = setTimeout(() => {
        viewportTimerRef.current = null;
        sendViewportNow();
      }, VIEWPORT_MIN_SEND_INTERVAL_MS - elapsed);
    }
  };

  const syncFollowedByState = () => {
    const api = apiRef.current;
    if (!api) {
      return;
    }
    api.updateScene({
      appState: {
        followedBy: new Set<SocketId>(
          Array.from(followersRef.current, (id) => id as SocketId)
        ),
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  const handleFollowEvent = (event: FollowEvent) => {
    if (event.data.targetUserId !== userId) {
      return;
    }
    if (event.data.action === "follow") {
      followersRef.current.add(event.data.userId);
      cursorTimestampsRef.current.set(event.data.userId, Date.now());
      syncFollowedByState();
      scheduleViewportBroadcast();
      return;
    }
    followersRef.current.delete(event.data.userId);
    syncFollowedByState();
    if (followersRef.current.size === 0) {
      clearViewportTimer();
    }
  };

  const handleViewportEvent = (event: ViewportEvent) => {
    if (followedUserIdRef.current !== event.data.userId) {
      return;
    }
    const api = apiRef.current;
    if (!api) {
      return;
    }
    // Panning/zooming keeps the followed collaborator alive.
    cursorTimestampsRef.current.set(event.data.userId, Date.now());
    const appState = api.getAppState();
    const fitted = fitViewportBounds({
      bounds: event.data.bounds,
      width: appState.width,
      height: appState.height,
    });
    api.updateScene({
      appState: {
        scrollX: fitted.scrollX,
        scrollY: fitted.scrollY,
        zoom: { value: fitted.zoom as NormalizedZoomValue },
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  const handleUserFollow = (payload: OnUserFollowedPayload) => {
    const targetUserId = payload.userToFollow.socketId;
    if (!targetUserId || targetUserId === userId) {
      return;
    }
    const followAction = payload.action === "FOLLOW" ? "follow" : "unfollow";
    if (followAction === "follow") {
      followedUserIdRef.current = targetUserId;
    } else if (followedUserIdRef.current === targetUserId) {
      followedUserIdRef.current = null;
    }
    sendEventRef.current?.({
      type: "follow",
      data: {
        userId,
        targetUserId,
        action: followAction,
      },
    });
  };

  const clearPresentationBarTimer = useCallback(() => {
    if (presentationBarTimerRef.current !== null) {
      clearTimeout(presentationBarTimerRef.current);
      presentationBarTimerRef.current = null;
    }
  }, []);

  const schedulePresentationBarHide = useCallback(() => {
    clearPresentationBarTimer();
    presentationBarTimerRef.current = setTimeout(() => {
      presentationBarTimerRef.current = null;
      if (presentingRef.current) {
        setPresentationBarVisible(false);
      }
    }, PRESENTATION_BAR_HIDE_MS);
  }, [clearPresentationBarTimer]);

  const revealPresentationBar = useCallback(() => {
    if (!presentingRef.current) {
      return;
    }
    setPresentationBarVisible(true);
    schedulePresentationBarHide();
  }, [schedulePresentationBarHide]);

  const clearFollowGuardTimer = useCallback(() => {
    if (followGuardTimerRef.current !== null) {
      clearTimeout(followGuardTimerRef.current);
      followGuardTimerRef.current = null;
    }
  }, []);

  const stopFollowingPresenter = useCallback(() => {
    if (followingPresenterIdRef.current === null) {
      return;
    }
    followingPresenterIdRef.current = null;
    setFollowingPresenterId(null);
    setFollowingSlide(null);
    clearFollowGuardTimer();
    followViewportGuardRef.current = { until: 0, expected: null };
  }, [clearFollowGuardTimer]);

  const markFollowFitGuard = useCallback(
    (animated: boolean) => {
      const now = Date.now();
      const settleDelay = animated ? 650 : 120;
      clearFollowGuardTimer();
      followViewportGuardRef.current = {
        until: now + (animated ? 750 : 250),
        expected: null,
      };
      followGuardTimerRef.current = setTimeout(() => {
        followGuardTimerRef.current = null;
        const api = apiRef.current;
        if (!api || followingPresenterIdRef.current === null) {
          return;
        }
        const appState = api.getAppState();
        followViewportGuardRef.current = {
          until: 0,
          expected: {
            scrollX: appState.scrollX,
            scrollY: appState.scrollY,
            zoom: appState.zoom.value,
          },
        };
      }, settleDelay);
    },
    [clearFollowGuardTimer]
  );

  const fitPresentationSlide = useCallback(
    (
      slideId: string | null,
      slideIndex: number,
      options: { animate: boolean; markFollowGuard?: boolean }
    ): boolean => {
      const api = apiRef.current;
      if (!api) {
        return false;
      }
      const elements = api.getSceneElementsIncludingDeleted();
      const slides = getOrderedSlides(
        elements.slice() as unknown as readonly ExcalidrawElementLike[]
      );
      if (slides.length === 0) {
        return false;
      }
      const slide =
        (slideId ? slides.find((item) => item.id === slideId) : undefined) ??
        slides[clampSlideIndex(slideIndex, slides.length)];
      if (!slide) {
        return false;
      }
      const frame = elements.find(
        (element) => element.id === slide.id && !element.isDeleted
      );
      if (!frame) {
        return false;
      }
      api.scrollToContent(
        frame as unknown as Parameters<
          ExcalidrawImperativeAPI["scrollToContent"]
        >[0],
        {
          fitToViewport: true,
          viewportZoomFactor: 0.9,
          animate: options.animate,
        }
      );
      if (options.markFollowGuard) {
        markFollowFitGuard(options.animate);
      }
      return true;
    },
    [markFollowFitGuard]
  );

  const sendPresentationFrame = useCallback(
    (
      action: PresentationEvent["data"]["action"],
      slideId: string | null,
      slideIndex: number,
      slideCount: number
    ) => {
      const rawName = displayNameRef.current?.trim() ?? "";
      const username = rawName.slice(0, 64);
      sendEventRef.current?.({
        type: "presentation",
        data: {
          userId,
          action,
          slideId,
          slideIndex: Math.max(0, Math.trunc(slideIndex)),
          slideCount: Math.max(0, Math.trunc(slideCount)),
          ...(username ? { username } : {}),
        },
      });
    },
    [userId]
  );

  const stopPresenting = useCallback(() => {
    if (!presentingRef.current) {
      return;
    }
    const api = apiRef.current;
    const saved = savedPresentationAppStateRef.current;
    const slides = api ? toSceneSlides(api) : [];
    const stopIndex = clampSlideIndex(
      presentationIndexRef.current,
      slides.length
    );
    presentingRef.current = false;
    savedPresentationAppStateRef.current = null;
    presentationSlideIdRef.current = null;
    if (presentationHeartbeatTimerRef.current !== null) {
      clearInterval(presentationHeartbeatTimerRef.current);
      presentationHeartbeatTimerRef.current = null;
    }
    clearPresentationBarTimer();
    setPresenting(false);
    setPresentationBarVisible(true);
    setPresentationLaserActive(false);
    setPresentationInfo({ slideId: null, index: 0, count: 0 });
    sendPresentationFrame("stop", null, stopIndex, slides.length);
    if (fullscreenEnteredRef.current) {
      fullscreenEnteredRef.current = false;
      try {
        if (
          typeof document !== "undefined" &&
          document.fullscreenElement &&
          typeof document.exitFullscreen === "function"
        ) {
          const result = document.exitFullscreen();
          if (result && typeof result.catch === "function") {
            result.catch(() => {});
          }
        }
      } catch {
        // Fullscreen may be unavailable or already exited.
      }
    }
    if (api) {
      if (saved) {
        try {
          const toolType = saved.activeToolType;
          if (
            toolType !== "image" &&
            toolType !== "custom" &&
            toolType !== "laser"
          ) {
            api.setActiveTool({
              type: toolType as Exclude<ToolType, "image">,
            });
          } else {
            api.setActiveTool({ type: "selection" });
          }
        } catch {
          // Ignore tool restore failures.
        }
        api.updateScene({
          appState: { frameRendering: saved.frameRendering },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
      window.setTimeout(() => {
        const currentApi = apiRef.current;
        if (!currentApi || presentingRef.current || !saved) {
          return;
        }
        currentApi.updateScene({
          appState: {
            scrollX: saved.scrollX,
            scrollY: saved.scrollY,
            zoom: saved.zoom,
          },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }, 0);
    }
  }, [clearPresentationBarTimer, sendPresentationFrame]);

  const goToPresentationSlide = useCallback(
    (targetIndex: number) => {
      if (!presentingRef.current) {
        return;
      }
      const api = apiRef.current;
      if (!api) {
        return;
      }
      const slides = toSceneSlides(api);
      if (slides.length === 0) {
        return;
      }
      const index = clampSlideIndex(targetIndex, slides.length);
      const slide = slides[index];
      presentationSlideIdRef.current = slide.id;
      presentationIndexRef.current = index;
      setPresentationInfo({ slideId: slide.id, index, count: slides.length });
      fitPresentationSlide(slide.id, index, { animate: true });
      sendPresentationFrame("slide", slide.id, index, slides.length);
      revealPresentationBar();
    },
    [fitPresentationSlide, revealPresentationBar, sendPresentationFrame]
  );

  const stepPresentation = useCallback(
    (action: Exclude<PresentationKeyAction, "exit">) => {
      if (!presentingRef.current) {
        return;
      }
      const api = apiRef.current;
      if (!api) {
        return;
      }
      const slides = toSceneSlides(api);
      if (slides.length === 0) {
        return;
      }
      const found = slides.findIndex(
        (slide) => slide.id === presentationSlideIdRef.current
      );
      const current =
        found >= 0
          ? found
          : clampSlideIndex(presentationIndexRef.current, slides.length);
      const target = getPresentationTargetIndex(action, current, slides.length);
      if (target === null) {
        return;
      }
      goToPresentationSlide(target);
    },
    [goToPresentationSlide]
  );

  const togglePresentationLaser = useCallback(() => {
    if (!presentingRef.current) {
      return;
    }
    const api = apiRef.current;
    if (!api) {
      return;
    }
    const isLaser = api.getAppState().activeTool?.type === "laser";
    if (isLaser) {
      api.setActiveTool({ type: "selection" });
      setPresentationLaserActive(false);
    } else {
      api.setActiveTool({ type: "laser" });
      setPresentationLaserActive(true);
    }
    revealPresentationBar();
  }, [revealPresentationBar]);

  const startPresenting = useCallback(
    (startSlideId?: string | null) => {
      if (presentingRef.current) {
        return;
      }
      const api = apiRef.current;
      if (!api) {
        return;
      }
      const slides = toSceneSlides(api);
      if (slides.length === 0) {
        return;
      }
      let index = startSlideId
        ? slides.findIndex((slide) => slide.id === startSlideId)
        : 0;
      if (index < 0) {
        index = 0;
      }
      const slide = slides[index];
      if (!slide) {
        return;
      }
      stopFollowingPresenter();
      let appState: ReturnType<ExcalidrawImperativeAPI["getAppState"]>;
      try {
        appState = api.getAppState();
      } catch {
        return;
      }
      savedPresentationAppStateRef.current = {
        scrollX: appState.scrollX,
        scrollY: appState.scrollY,
        zoom: appState.zoom,
        viewModeEnabled: appState.viewModeEnabled,
        zenModeEnabled: appState.zenModeEnabled,
        frameRendering: { ...appState.frameRendering },
        activeToolType: String(appState.activeTool?.type ?? "selection"),
      };
      presentingRef.current = true;
      presentationSlideIdRef.current = slide.id;
      presentationIndexRef.current = index;
      setPresenting(true);
      setPresentationInfo({ slideId: slide.id, index, count: slides.length });
      setPresentationLaserActive(false);
      setPresentationBarVisible(true);
      schedulePresentationBarHide();
      try {
        const container = containerRef.current;
        if (
          container &&
          typeof container.requestFullscreen === "function" &&
          !document.fullscreenElement
        ) {
          const result = container.requestFullscreen();
          if (result && typeof result.then === "function") {
            result
              .then(() => {
                fullscreenEnteredRef.current = true;
              })
              .catch(() => {
                fullscreenEnteredRef.current = false;
              });
          } else {
            fullscreenEnteredRef.current = true;
          }
        }
      } catch {
        fullscreenEnteredRef.current = false;
      }
      api.updateScene({
        appState: {
          frameRendering: {
            ...appState.frameRendering,
            enabled: true,
            name: false,
            outline: false,
            clip: true,
          },
        },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      window.setTimeout(() => {
        if (!presentingRef.current) {
          return;
        }
        fitPresentationSlide(slide.id, index, { animate: true });
      }, 0);
      // Zen/view-mode layout can settle asynchronously (notably in Excalidraw's
      // mobile layout); re-fit the current slide once it has.
      window.setTimeout(() => {
        if (!presentingRef.current) {
          return;
        }
        fitPresentationSlide(
          presentationSlideIdRef.current,
          presentationIndexRef.current,
          { animate: false }
        );
      }, 350);
      sendPresentationFrame("start", slide.id, index, slides.length);
      if (presentationHeartbeatTimerRef.current !== null) {
        clearInterval(presentationHeartbeatTimerRef.current);
      }
      presentationHeartbeatTimerRef.current = setInterval(() => {
        if (!presentingRef.current) {
          return;
        }
        const currentApi = apiRef.current;
        if (!currentApi) {
          return;
        }
        const currentSlides = toSceneSlides(currentApi);
        if (currentSlides.length === 0) {
          stopPresentingRef.current();
          return;
        }
        let currentIndex = currentSlides.findIndex(
          (item) => item.id === presentationSlideIdRef.current
        );
        if (currentIndex < 0) {
          currentIndex = clampSlideIndex(
            presentationIndexRef.current,
            currentSlides.length
          );
          const fallback = currentSlides[currentIndex];
          presentationSlideIdRef.current = fallback.id;
          fitPresentationSlide(fallback.id, currentIndex, { animate: true });
        }
        const currentSlide = currentSlides[currentIndex];
        presentationIndexRef.current = currentIndex;
        setPresentationInfo({
          slideId: currentSlide.id,
          index: currentIndex,
          count: currentSlides.length,
        });
        sendPresentationFrame(
          "slide",
          currentSlide.id,
          currentIndex,
          currentSlides.length
        );
      }, PRESENTATION_HEARTBEAT_MS);
    },
    [
      fitPresentationSlide,
      schedulePresentationBarHide,
      sendPresentationFrame,
      stopFollowingPresenter,
    ]
  );

  stopPresentingRef.current = stopPresenting;
  startPresentingRef.current = startPresenting;

  const startFollowingPresenter = useCallback(() => {
    const presenter = activePresenterRef.current;
    if (!presenter) {
      return;
    }
    followingPresenterIdRef.current = presenter.userId;
    setFollowingPresenterId(presenter.userId);
    setFollowingSlide({
      index: presenter.slideIndex,
      count: presenter.slideCount,
    });
    fitPresentationSlide(presenter.slideId, presenter.slideIndex, {
      animate: true,
      markFollowGuard: true,
    });
  }, [fitPresentationSlide]);

  const handlePresentationEvent = (event: PresentationEvent) => {
    const data = event.data;
    if (data.userId === userId) {
      return;
    }
    const now = Date.now();
    let previous = activePresenterRef.current;
    if (previous && isPresenterStale(previous, now)) {
      activePresenterRef.current = null;
      setActivePresenter(null);
      if (followingPresenterIdRef.current === previous.userId) {
        stopFollowingPresenter();
      }
      previous = null;
    }
    const next = applyPresentationMessage(previous, data, now);
    if (next !== previous) {
      activePresenterRef.current = next;
      setActivePresenter(next);
    }
    if (data.action === "stop") {
      if (followingPresenterIdRef.current === data.userId) {
        stopFollowingPresenter();
      }
      return;
    }
    if (
      data.action === "start" &&
      followingPresenterIdRef.current !== null &&
      followingPresenterIdRef.current !== data.userId
    ) {
      stopFollowingPresenter();
    }
    if (
      followingPresenterIdRef.current === data.userId &&
      next &&
      next.userId === data.userId
    ) {
      setFollowingSlide({ index: data.slideIndex, count: data.slideCount });
      fitPresentationSlide(data.slideId, data.slideIndex, {
        animate: true,
        markFollowGuard: true,
      });
    }
  };

  const handleFollowScrollChange = (
    scrollX: number,
    scrollY: number,
    zoomValue: number
  ) => {
    if (followingPresenterIdRef.current === null) {
      return;
    }
    const guard = followViewportGuardRef.current;
    const now = Date.now();
    if (now < guard.until) {
      return;
    }
    if (!guard.expected) {
      guard.expected = { scrollX, scrollY, zoom: zoomValue };
      return;
    }
    if (!viewportMatches({ scrollX, scrollY, zoom: zoomValue }, guard.expected)) {
      stopFollowingPresenter();
    }
  };

  const handlePointerEvent = (event: PointerEvent) => {
    const api = apiRef.current;
    if (!api || event.data.userId === userId) {
      return;
    }
    const collaborators = new Map(api.getAppState().collaborators);
    const socketId = event.data.userId as SocketId;
    const existing = collaborators.get(socketId);
    const profile = getRemoteCollaboratorProfile(
      event.data.userId,
      event.data.username
    );
    collaborators.set(socketId, {
      ...existing,
      ...profile,
      socketId,
      pointer: {
        x: event.data.x,
        y: event.data.y,
        tool: event.data.tool ?? "pointer",
      },
      button: event.data.button ?? "up",
    });
    cursorTimestampsRef.current.set(event.data.userId, Date.now());
    api.updateScene({
      collaborators,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  const resetRoomSessionForTerminal = () => {
    hydratedRef.current = false;
    setHydrated(false);
    apiRef.current = null;
    setExcalidrawAPI(null);
    pendingSnapshotRef.current = null;
    baseElementsRef.current = new Map();
    baseFilesRef.current = new Map();
    baseFileRefsRef.current = new Map();
    uploadedFileRefsRef.current.clear();
    sentFileRefsRef.current.clear();
    sentElementsRef.current.clear();
    sentFilesRef.current.clear();
    rejectedSceneChangeRef.current = createEmptyRejectedSceneChange();
    blockedFileWarningsRef.current.clear();
    abortAllTransfersRef.current();
    clearPersistenceRetry();
    persistenceRetryAttemptRef.current = 0;
    followersRef.current.clear();
    followedUserIdRef.current = null;
    if (viewportTimerRef.current !== null) {
      clearTimeout(viewportTimerRef.current);
      viewportTimerRef.current = null;
    }
    stopPresentingRef.current();
    stopFollowingPresenter();
    activePresenterRef.current = null;
    setActivePresenter(null);
    followingPresenterIdRef.current = null;
    setFollowingPresenterId(null);
    setFollowingSlide(null);
    updateAccessState(INITIAL_ROOM_ACCESS);
    clearAccessToken();
    awaitingPrivateAuthRef.current = null;
    autoAuthPendingRef.current = false;
    forceReplaceNextSnapshotRef.current = false;
    suppressNextAutoDowngradeRef.current = false;
    commentsEventSeqRef.current = 0;
    setCommentsEvents([]);
  };

  const handleSocketOpen = () => {
    autoAuthPendingRef.current = Boolean(getCredential());
    // Re-send any local changes that were not acknowledged before reconnect.
    sentElementsRef.current.clear();
    sentFilesRef.current.clear();
    sentFileRefsRef.current.clear();
    clearPersistenceRetry();
    persistenceRetryAttemptRef.current = 0;
    clearRecoveredServerNotices();
    requeueNetworkFailedUploadsRef.current();
    setMetaFetchKey((key) => key + 1);
    setCommentsSyncKey((key) => key + 1);
    if (followersRef.current.size > 0) {
      lastViewportSentAtRef.current = 0;
      scheduleViewportBroadcast();
    }
    if (presentingRef.current) {
      const api = apiRef.current;
      if (api) {
        const slides = toSceneSlides(api);
        if (slides.length > 0) {
          let index = slides.findIndex(
            (slide) => slide.id === presentationSlideIdRef.current
          );
          if (index < 0) {
            index = clampSlideIndex(
              presentationIndexRef.current,
              slides.length
            );
          }
          const slide = slides[index];
          presentationSlideIdRef.current = slide.id;
          presentationIndexRef.current = index;
          setPresentationInfo({
            slideId: slide.id,
            index,
            count: slides.length,
          });
          sendPresentationFrame("slide", slide.id, index, slides.length);
        }
      }
    }
    if (hydratedRef.current) {
      scheduleSync();
    }
  };

  const handleMessage = (event: RoomServerMessage) => {
    if (event.type === "pointer") {
      handlePointerEvent(event);
    } else if (event.type === "follow") {
      handleFollowEvent(event);
    } else if (event.type === "viewport") {
      handleViewportEvent(event);
    } else if (event.type === "presentation") {
      handlePresentationEvent(event);
    } else if (event.type === "elementChange") {
      applyRemoteSnapshot(event);
    } else if (event.type === "auth") {
      if (
        event.grant &&
        accessTokenRef.current === null &&
        linkTokenRef.current !== null
      ) {
        if (event.grant === "view-link") {
          rememberStoredLinkKind("view");
        } else if (event.grant === "edit-link") {
          rememberStoredLinkKind("edit");
        } else if (
          event.grant === "public" &&
          autoAuthPendingRef.current
        ) {
          // The stored link was presented for auto-auth and the server fell
          // back to public access, so the token is no longer accepted.
          lastAutoReconnectTokenRef.current = null;
          updateLinkToken(null);
        }
      }
      if (event.viewAccess) {
        applyAuthViewAccess(event.viewAccess);
      }
      const pendingPrivate = awaitingPrivateAuthRef.current;
      if (pendingPrivate) {
        awaitingPrivateAuthRef.current = null;
        if (pendingPrivate.kind === "passphrase") {
          if (event.protected) {
            storeAccessToken(pendingPrivate.passphrase);
          } else {
            clearAccessToken();
          }
        }
        lastAutoReconnectTokenRef.current = null;
        setPrivateError(null);
        setPrivateBusy(false);
        setPrivateVisible(false);
      } else {
        lastAutoReconnectTokenRef.current = null;
      }
      if (pendingMutationRef.current) {
        // Transient role broadcast during our own set/remove passphrase flow;
        // the mutation handler settles the final access state.
        return;
      }
      const resolution = resolveServerAccess(accessRef.current, event);
      if (resolution.clearStoredToken) {
        clearAccessToken();
      }
      updateAccessState(resolution.next);
      autoAuthPendingRef.current = false;
      if (resolution.transition === "downgrade") {
        suppressNextAutoDowngradeRef.current = false;
        handleExternalDowngrade(true);
      } else {
        suppressNextAutoDowngradeRef.current = false;
      }
    } else if (event.type === "links") {
      setLinksLoadError(null);
      applyLinksState({ viewAccess: event.viewAccess, links: event.links });
    } else if (event.type === "meta") {
      applyServerRoomMeta({ name: event.name, updatedAt: event.updatedAt });
    } else if (event.type === "snapshots") {
      const seq = snapshotsEventSeqRef.current + 1;
      snapshotsEventSeqRef.current = seq;
      setSnapshotsEvent({
        seq,
        type: event.type,
        reason: event.reason,
        snapshotId: event.snapshotId,
        by: event.by,
      });
      if (event.reason === "restored") {
        void showRestoredVersionNotice(event.by, event.snapshotId);
      }
    } else if (event.type === "comments") {
      const seq = commentsEventSeqRef.current + 1;
      commentsEventSeqRef.current = seq;
      const feedEvent: CommentsFeedEvent = { ...event, seq };
      setCommentsEvents((current) => [...current, feedEvent].slice(-50));
    } else if (event.type === "error") {
      const pendingPrivate = awaitingPrivateAuthRef.current;
      if (pendingPrivate) {
        if (
          pendingPrivate.kind === "passphrase" &&
          (event.code === "INVALID_TOKEN" ||
            event.code === "INVALID_PASSPHRASE")
        ) {
          awaitingPrivateAuthRef.current = null;
          accessTokenRef.current = null;
          setPrivateBusy(false);
          setPrivateError("That passphrase is incorrect.");
          stopSocketRef.current?.("LINK_REQUIRED");
          return;
        }
        if (pendingPrivate.kind === "link" && event.code === "INVALID_LINK") {
          awaitingPrivateAuthRef.current = null;
          updateLinkToken(null);
          setPrivateBusy(false);
          setPrivateError("That link isn't valid or has been reset.");
          stopSocketRef.current?.("LINK_REQUIRED");
          return;
        }
        if (event.code === "RATE_LIMITED") {
          awaitingPrivateAuthRef.current = null;
          if (pendingPrivate.kind === "passphrase") {
            accessTokenRef.current = null;
          }
          autoAuthPendingRef.current = false;
          setPrivateBusy(false);
          setPrivateError(
            mapAccessErrorMessage(
              { code: event.code, retryAfterMs: event.retryAfterMs, status: 429 },
              "unlock"
            )
          );
          stopSocketRef.current?.("LINK_REQUIRED");
          return;
        }
      }
      if (event.code === "LINK_REQUIRED") {
        if (awaitingPrivateAuthRef.current) {
          awaitingPrivateAuthRef.current = null;
          setPrivateBusy(false);
          setPrivateError(
            "That credential wasn't accepted. Check it and try again."
          );
        }
        stopSocketRef.current?.("LINK_REQUIRED");
        return;
      }
      if (
        event.code === "INVALID_LINK" &&
        autoAuthPendingRef.current &&
        !pendingMutationRef.current
      ) {
        autoAuthPendingRef.current = false;
        if (linkTokenRef.current) {
          updateLinkToken(null);
        }
        lastAutoReconnectTokenRef.current = null;
        setPrivateError(
          "That link is no longer valid. Ask the owner for a new link."
        );
        if (viewAccessRef.current === "public") {
          pushNotice(createSavedLinkInvalidNotice());
        }
        return;
      }
      if (
        (event.code === "INVALID_TOKEN" ||
          event.code === "INVALID_PASSPHRASE") &&
        autoAuthPendingRef.current &&
        !pendingMutationRef.current
      ) {
        autoAuthPendingRef.current = false;
        if (linkTokenRef.current) {
          clearAccessToken();
          lastAutoReconnectTokenRef.current = null;
          reconnectSocketRef.current?.();
          return;
        }
        const wasEditor =
          accessRef.current.ready && accessRef.current.role === "editor";
        clearAccessToken();
        updateAccessState({ ready: true, protected: true, role: "viewer" });
        pushNotice(createSavedPassphraseInvalidNotice());
        if (wasEditor) {
          suppressNextAutoDowngradeRef.current = true;
          forceReplaceNextSnapshotRef.current = true;
          abortUploadTasks();
          uploadedFileRefsRef.current.clear();
          sentFileRefsRef.current.clear();
          sentElementsRef.current.clear();
          sentFilesRef.current.clear();
          rejectedSceneChangeRef.current = createEmptyRejectedSceneChange();
        }
        return;
      }
      if (
        event.code === "RATE_LIMITED" &&
        autoAuthPendingRef.current &&
        !pendingMutationRef.current
      ) {
        autoAuthPendingRef.current = false;
        suppressNextAutoDowngradeRef.current = true;
        // Do not auto-retry a rate-limited stored link in a loop; the gate
        // keeps the token so a later visit can try again.
        lastAutoReconnectTokenRef.current = linkTokenRef.current ?? null;
        setPrivateError(
          mapAccessErrorMessage(
            { code: event.code, retryAfterMs: event.retryAfterMs, status: 429 },
            "unlock"
          )
        );
        pushNotice(
          createServerErrorNotice("RATE_LIMITED", {
            retryAfterMs: event.retryAfterMs,
          })
        );
        return;
      }
      console.warn("Server rejected message", event.code, event.message);
      pushNotice(
        createServerErrorNotice(event.code, {
          retryAfterMs: event.retryAfterMs,
        })
      );
      if (event.code === "SCENE_TOO_LARGE") {
        // Remember the exact rejected payload so repeated onChange/sync
        // triggers do not re-send it. A genuinely new local change (delete,
        // edit, undo) has a different signature and is still sent.
        rejectedSceneChangeRef.current = recordRejectedSceneChange(
          rejectedSceneChangeRef.current,
          sentElementsRef.current,
          sentFilesRef.current,
          sentFileRefsRef.current
        );
        sentElementsRef.current.clear();
        sentFilesRef.current.clear();
        sentFileRefsRef.current.clear();
        clearPersistenceRetry();
        persistenceRetryAttemptRef.current = 0;
      } else {
        // The server rejected the last elementChange without applying it.
        // Clear optimistic sent markers so changes can be retried instead of
        // staying silently marked as sent forever. Transient persistence
        // failures get an automatic backoff retry; validation failures wait
        // for the next local change/reconnect.
        sentElementsRef.current.clear();
        sentFilesRef.current.clear();
        sentFileRefsRef.current.clear();
        if (isRetryableServerError(event.code)) {
          schedulePersistenceRetry();
        }
      }
    }
  };

  const {
    sendEvent,
    connectionStatus,
    authenticate,
    requestSetup,
    terminalReason,
    reconnect,
    stop,
  } = useBufferedWebSocket(drawId, handleMessage, {
    onOpen: handleSocketOpen,
    getAuthToken: () => accessTokenRef.current,
    getLinkToken: () => linkTokenRef.current,
  });

  stopSocketRef.current = stop;
  reconnectSocketRef.current = reconnect;
  terminalReasonRef.current = terminalReason;

  useEffect(() => {
    requestSetupRef.current = requestSetup;
  }, [requestSetup]);

  useEffect(() => {
    if (!terminalReason) {
      return;
    }
    if (privateVisible) {
      setPrivateBusy(false);
      return;
    }
    if (inFlightLinkMutationRef.current) {
      return;
    }
    const storedLink = linkTokenRef.current;
    if (
      storedLink &&
      awaitingPrivateAuthRef.current === null &&
      lastAutoReconnectTokenRef.current !== storedLink
    ) {
      // The socket lost access (for example the owner switched to link-only)
      // but we already hold a link token for this room: reconnect with it
      // once before falling back to the private-room gate.
      lastAutoReconnectTokenRef.current = storedLink;
      if (accessTokenRef.current) {
        clearAccessToken();
      }
      reconnectSocketRef.current?.();
      return;
    }
    lastAutoReconnectTokenRef.current = null;
    resetRoomSessionForTerminal();
    setPrivateVisible(true);
    setPrivateBusy(false);
    if (storedLink) {
      setPrivateError(
        (current) =>
          current ??
          "That link is no longer valid. Ask the owner for a new link."
      );
    }
    // Only terminal transitions should trigger this; helper functions only
    // touch refs/stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalReason, privateVisible]);

  const handleUnlockAccess = async (
    passphrase: string
  ): Promise<AccessDialogResult> => {
    const result = await authenticate(passphrase);
    if (result.ok) {
      autoAuthPendingRef.current = false;
      if (result.viewAccess) {
        applyAuthViewAccess(result.viewAccess);
      }
      const ownerField = result.grant === "owner" ? { owner: true } : {};
      if (result.protected) {
        storeAccessToken(passphrase);
        updateAccessState({
          ready: true,
          protected: true,
          role: result.role,
          ...ownerField,
        });
      } else {
        clearAccessToken();
        updateAccessState({
          ready: true,
          protected: false,
          role: result.role,
          ...ownerField,
        });
      }
      scheduleSync();
      return { ok: true };
    }
    return {
      ok: false,
      message: mapAccessErrorMessage(
        {
          code: result.code,
          retryAfterMs: result.retryAfterMs,
          network: result.network,
          ...(result.code === "RATE_LIMITED" ? { status: 429 } : {}),
        },
        "unlock"
      ),
    };
  };

  const handleSetPassphrase = async (
    passphrase: string
  ): Promise<AccessDialogResult> => {
    const validation = validateNewPassphraseInput(passphrase);
    if (!validation.ok) {
      return { ok: false, message: validation.message };
    }
    const wasProtected = accessRef.current.protected;
    const wasOwner = accessRef.current.owner === true;
    const currentToken = getCredential()?.token ?? null;
    if (wasProtected && !currentToken && !wasOwner) {
      return {
        ok: false,
        message: "Unlock editing again before changing the passphrase.",
      };
    }
    const mutation = { type: "set" as const };
    pendingMutationRef.current = mutation;
    abortUploadTasks();
    try {
      const response = await putRoomAuth(
        drawId,
        validation.value,
        currentToken
      );
      if (!response.ok) {
        if (response.status === 401) {
          clearAccessToken();
          updateAccessState({ ready: true, protected: true, role: "viewer" });
          autoAuthPendingRef.current = false;
        }
        return {
          ok: false,
          message: mapAccessErrorMessage(
            {
              code: response.code,
              status: response.status,
              retryAfterMs: response.retryAfterMs,
              network: response.network,
            },
            "set"
          ),
        };
      }
      const authResult = await authenticate(validation.value);
      if (!authResult.ok) {
        clearAccessToken();
        updateAccessState({ ready: true, protected: true, role: "viewer" });
        autoAuthPendingRef.current = false;
        return {
          ok: false,
          message: mapAccessErrorMessage(
            {
              code: authResult.code,
              retryAfterMs: authResult.retryAfterMs,
              network: authResult.network,
              ...(authResult.code === "RATE_LIMITED" ? { status: 429 } : {}),
            },
            "set"
          ),
        };
      }
      if (authResult.viewAccess) {
        applyAuthViewAccess(authResult.viewAccess);
      }
      const ownerField =
        authResult.grant === "owner" || wasOwner ? { owner: true } : {};
      if (authResult.protected) {
        storeAccessToken(validation.value);
        updateAccessState({
          ready: true,
          protected: true,
          role: authResult.role,
          ...ownerField,
        });
        pushNotice(
          createAccessSuccessNotice(
            wasProtected
              ? "Passphrase changed. Editing unlocked."
              : "Passphrase set. Share it separately to let others edit."
          )
        );
      } else {
        clearAccessToken();
        updateAccessState({
          ready: true,
          protected: false,
          role: authResult.role,
          ...ownerField,
        });
        pushNotice(createAccessSuccessNotice("Room is open to edit."));
      }
      return { ok: true };
    } finally {
      if (pendingMutationRef.current === mutation) {
        pendingMutationRef.current = null;
      }
      scheduleSync();
    }
  };

  const handleRemovePassphrase = async (): Promise<AccessDialogResult> => {
    const wasOwner = accessRef.current.owner === true;
    const currentToken = getCredential()?.token ?? null;
    if (accessRef.current.protected && !currentToken && !wasOwner) {
      return {
        ok: false,
        message: "Unlock editing again before removing the passphrase.",
      };
    }
    const mutation = { type: "remove" as const };
    pendingMutationRef.current = mutation;
    abortUploadTasks();
    try {
      const response = await deleteRoomAuth(drawId, currentToken);
      if (!response.ok) {
        if (response.status === 401) {
          clearAccessToken();
          updateAccessState({ ready: true, protected: true, role: "viewer" });
          autoAuthPendingRef.current = false;
        }
        return {
          ok: false,
          message: mapAccessErrorMessage(
            {
              code: response.code,
              status: response.status,
              retryAfterMs: response.retryAfterMs,
              network: response.network,
            },
            "remove"
          ),
        };
      }
      clearAccessToken();
      autoAuthPendingRef.current = false;
      updateAccessState({
        ready: true,
        protected: false,
        role: "editor",
        ...(wasOwner ? { owner: true } : {}),
      });
      pushNotice(
        createAccessSuccessNotice(
          "Passphrase removed. Anyone with the link can edit."
        )
      );
      return { ok: true };
    } finally {
      if (pendingMutationRef.current === mutation) {
        pendingMutationRef.current = null;
      }
      scheduleSync();
    }
  };

  useEffect(() => {
    sendEventRef.current = sendEvent;
  }, [sendEvent]);

  useEffect(() => {
    const handleDisplayNameChange = (event: Event) => {
      const detail = (event as CustomEvent<DisplayNameChangeDetail>).detail;
      if (detail && typeof detail === "object" && "name" in detail) {
        setLocalDisplayNameState(detail.name ?? null);
      } else {
        setLocalDisplayNameState(getDisplayName());
      }
    };
    window.addEventListener(DISPLAY_NAME_CHANGE_EVENT, handleDisplayNameChange);
    return () =>
      window.removeEventListener(
        DISPLAY_NAME_CHANGE_EVENT,
        handleDisplayNameChange
      );
  }, []);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) {
      return;
    }
    syncLocalCollaborator(api, displayName);
  }, [displayName, syncLocalCollaborator]);

  useEffect(() => {
    const lastPointer = lastPointerRef.current;
    if (!lastPointer) {
      return;
    }
    sendEventRef.current?.(
      buildLocalPointerEvent(
        userId,
        lastPointer,
        lastPointer.button,
        displayName
      )
    );
  }, [displayName, userId]);

  // Presence heartbeat: idle peers (e.g. a follower watching, or a presenter
  // who stops moving) would otherwise expire after CURSOR_TTL_MS and silently
  // break follow mode. Re-announce the last pointer and, while followed, the
  // current viewport so liveness timestamps stay fresh.
  useEffect(() => {
    const interval = setInterval(() => {
      const lastPointer = lastPointerRef.current;
      if (lastPointer) {
        sendEventRef.current?.(
          buildLocalPointerEvent(
            userId,
            lastPointer,
            "up",
            displayNameRef.current
          )
        );
      }
      // A passive follower may never have moved its pointer; re-announcing
      // the follow keeps it registered (and alive) on the leader's side.
      const followed = followedUserIdRef.current;
      if (followed) {
        sendEventRef.current?.({
          type: "follow",
          data: { userId, targetUserId: followed, action: "follow" },
        });
      }
      if (followersRef.current.size > 0) {
        sendViewportNow();
      }
    }, PRESENCE_HEARTBEAT_MS);
    return () => clearInterval(interval);
    // sendViewportNow only reads refs and userId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(() => {
    const handleOnline = () => {
      requeueNetworkFailedUploadsRef.current();
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, []);

  // Presenter keyboard navigation (→/Space/PageDown, ←/PageUp, Home/End, Esc)
  // and pointer activity that reveals the auto-hiding control bar.
  useEffect(() => {
    if (!presenting) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!presentingRef.current) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const action = resolvePresentationKeyAction({
        key: event.key,
        code: event.code,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      });
      if (!action) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      }
      if (action === "exit") {
        stopPresentingRef.current();
        return;
      }
      revealPresentationBar();
      stepPresentation(action);
    };
    const handleActivity = () => revealPresentationBar();
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("pointermove", handleActivity, { passive: true });
    window.addEventListener("pointerdown", handleActivity, { passive: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("pointermove", handleActivity);
      window.removeEventListener("pointerdown", handleActivity);
    };
  }, [presenting, revealPresentationBar, stepPresentation]);

  // Room-wide Alt+P starts a presentation from the first slide (ignored while
  // typing in inputs and while already presenting).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (presentingRef.current) {
        return;
      }
      if (
        !isPresentShortcut({
          key: event.key,
          code: event.code,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
        })
      ) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      }
      startPresentingRef.current();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  // Re-fit the presented/followed slide when the window resizes.
  useEffect(() => {
    const handleResize = () => {
      if (presentingRef.current) {
        fitPresentationSlide(
          presentationSlideIdRef.current,
          presentationIndexRef.current,
          { animate: false }
        );
        return;
      }
      if (followingPresenterIdRef.current !== null) {
        const presenter = activePresenterRef.current;
        if (presenter && presenter.userId === followingPresenterIdRef.current) {
          fitPresentationSlide(presenter.slideId, presenter.slideIndex, {
            animate: false,
            markFollowGuard: true,
          });
        }
      }
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [fitPresentationSlide]);

  // Drop a presenter (and following state) when no heartbeat/slide frame has
  // arrived for 15 seconds (for example the presenter disconnected).
  useEffect(() => {
    const interval = setInterval(() => {
      const presenter = activePresenterRef.current;
      if (presenter && isPresenterStale(presenter, Date.now())) {
        activePresenterRef.current = null;
        setActivePresenter(null);
        if (followingPresenterIdRef.current === presenter.userId) {
          stopFollowingPresenter();
        }
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [stopFollowingPresenter]);

  // Manual wheel zoom/pan while following stops following immediately.
  useEffect(() => {
    const handleWheel = (event: WheelEvent) => {
      if (followingPresenterIdRef.current === null) {
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest(".excalidraw")) {
        stopFollowingPresenter();
      }
    };
    const listener = (event: Event) => handleWheel(event as WheelEvent);
    window.addEventListener("wheel", listener, { passive: true });
    return () => window.removeEventListener("wheel", listener);
  }, [stopFollowingPresenter]);

  useEffect(() => {
    if (metaFetchKey === 0) {
      return;
    }
    const controller = new AbortController();
    let active = true;
    const load = async () => {
      // Fetch the open links state first so link-only rooms without a
      // credential never fire an unauthenticated (401) meta request.
      const state = await refreshLinks();
      if (!active) {
        return;
      }
      const credential = getCredential();
      if (!credential && (state?.viewAccess ?? "link") === "link") {
        return;
      }
      if (!state && !credential) {
        return;
      }
      try {
        const meta = await fetchRoomMeta(
          drawId,
          controller.signal,
          credential?.token ?? null
        );
        if (active) {
          applyServerRoomMeta(meta);
        }
      } catch {
        // Best-effort: aborts and network failures keep the current label
        // until a live meta broadcast or the next reconnect.
      }
    };
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [drawId, metaFetchKey, applyServerRoomMeta, getCredential, refreshLinks]);

  const roomName =
    pendingRoomName !== null ? pendingRoomName.name : roomMeta?.name ?? null;
  const hasRoomMeta = roomMeta !== null || pendingRoomName !== null;

  useEffect(() => {
    if (!hasRoomMeta) {
      return;
    }
    recordRecentRoom(drawId, roomName);
  }, [drawId, hasRoomMeta, roomName]);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    const previousTitle = document.title;
    document.title = formatRoomTitle(drawId, roomName);
    return () => {
      document.title = previousTitle;
    };
  }, [drawId, roomName]);

  useEffect(() => {
    const sweep = () => {
      const api = apiRef.current;
      if (!api) {
        return;
      }
      const now = Date.now();
      const collaborators = new Map(api.getAppState().collaborators);
      let changed = false;
      let followersChanged = false;
      for (const [id, timestamp] of cursorTimestampsRef.current) {
        if (now - timestamp > CURSOR_TTL_MS) {
          cursorTimestampsRef.current.delete(id);
          const wasFollower = followersRef.current.delete(id);
          if (wasFollower) {
            followersChanged = true;
          }
          if (id === followedUserIdRef.current) {
            followedUserIdRef.current = null;
          }
          if (collaborators.delete(id as SocketId)) {
            changed = true;
          }
          if (wasFollower && followersRef.current.size === 0) {
            clearViewportTimer();
          }
        }
      }
      if (changed || followersChanged) {
        api.updateScene({
          collaborators,
          ...(followersChanged
            ? {
                appState: {
                  followedBy: new Set<SocketId>(
                    Array.from(followersRef.current, (id) => id as SocketId)
                  ),
                },
              }
            : {}),
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
    };
    const interval = setInterval(sweep, CURSOR_SWEEP_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [userId]);

  useEffect(
    () => () => {
      if (syncTimerRef.current !== null) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      if (persistenceRetryTimerRef.current !== null) {
        clearTimeout(persistenceRetryTimerRef.current);
        persistenceRetryTimerRef.current = null;
      }
      if (viewportTimerRef.current !== null) {
        clearTimeout(viewportTimerRef.current);
        viewportTimerRef.current = null;
      }
      if (presentationHeartbeatTimerRef.current !== null) {
        clearInterval(presentationHeartbeatTimerRef.current);
        presentationHeartbeatTimerRef.current = null;
      }
      if (presentationBarTimerRef.current !== null) {
        clearTimeout(presentationBarTimerRef.current);
        presentationBarTimerRef.current = null;
      }
      if (followGuardTimerRef.current !== null) {
        clearTimeout(followGuardTimerRef.current);
        followGuardTimerRef.current = null;
      }
      if (restoredNoticeAbortRef.current) {
        restoredNoticeAbortRef.current.abort();
        restoredNoticeAbortRef.current = null;
      }
      abortAllTransfersRef.current();
    },
    []
  );

  const handleApiReady = (api: ExcalidrawImperativeAPI) => {
    apiRef.current = api;
    // Excalidraw invokes this during its render, so defer the parent state
    // update that feeds the library persistence hook.
    queueMicrotask(() => {
      if (apiRef.current === api) {
        setExcalidrawAPI(api);
      }
    });
    // Excalidraw 0.18 declares an `onUserFollow` prop but only emits follow
    // changes through this imperative API callback.
    api.onUserFollow(handleUserFollow);
    const pending = pendingSnapshotRef.current;
    if (pending) {
      pendingSnapshotRef.current = null;
      applyRemoteSnapshot(pending);
    }
    // Excalidraw mounts after its async language initialization, so the
    // display-name sync effect may have run before the API existed. Defer
    // state updates until after App finishes mounting.
    window.setTimeout(() => {
      if (apiRef.current !== api) {
        return;
      }
      syncLocalCollaborator(api, displayNameRef.current);
      if (followersRef.current.size > 0) {
        syncFollowedByState();
        scheduleViewportBroadcast();
      }
    }, 0);
  };

  const handleRenameRoom = async (
    nextName: string | null
  ): Promise<RoomNameSaveResult> => {
    const renameId = roomRenameIdRef.current + 1;
    roomRenameIdRef.current = renameId;
    setPendingRoomName({ name: nextName });
    try {
      const token = getCredential()?.token ?? null;
      const saved = await updateRoomMeta(drawId, nextName, token);
      applyServerRoomMeta(saved);
      if (roomRenameIdRef.current === renameId) {
        setPendingRoomName(null);
      }
      return { ok: true };
    } catch (error) {
      if (roomRenameIdRef.current === renameId) {
        setPendingRoomName(null);
      }
      return { ok: false, message: mapRoomNameErrorMessage(error) };
    }
  };

  const handleCreateLink = async (
    kind: ShareLinkKind
  ): Promise<ShareActionResult> => {
    const credential = getCredential();
    const result = await createRoomLink(
      drawId,
      kind,
      credential?.token ?? null
    );
    if (!result.ok) {
      return { ok: false, message: mapShareLinksError(result, "create") };
    }
    applyLinksState(result.state);
    persistCreatedLinks({ ...createdLinksRef.current, [kind]: result.token });
    if (credential === null && linkTokenRef.current === null) {
      // Creating an edit link makes management require an editor credential;
      // keep the token as this browser's own credential so the owner can
      // continue managing the room.
      updateLinkToken(result.token, kind);
    }
    return { ok: true };
  };

  const handleRotateLink = async (
    kind: ShareLinkKind
  ): Promise<ShareActionResult> => {
    const previousCached = createdLinksRef.current[kind] ?? null;
    const credential = getCredential();
    const ownTokenBefore =
      previousCached !== null && linkTokenRef.current === previousCached;
    const hadNoCredential =
      credential === null && linkTokenRef.current === null;
    inFlightLinkMutationRef.current = true;
    let result: Awaited<ReturnType<typeof createRoomLink>>;
    try {
      result = await createRoomLink(
        drawId,
        kind,
        credential?.token ?? null
      );
    } finally {
      inFlightLinkMutationRef.current = false;
    }
    const terminalPending = terminalReasonRef.current !== null;
    if (!result.ok) {
      if (terminalPending) {
        reconnectSocketRef.current?.();
      }
      return { ok: false, message: mapShareLinksError(result, "rotate") };
    }
    applyLinksState(result.state);
    persistCreatedLinks({ ...createdLinksRef.current, [kind]: result.token });
    if (ownTokenBefore) {
      updateLinkToken(result.token, kind);
    } else if (hadNoCredential) {
      updateLinkToken(result.token, kind);
    }
    if (terminalPending || (ownTokenBefore && !accessTokenRef.current)) {
      reconnectSocketRef.current?.();
    }
    return { ok: true };
  };

  const handleRevokeLink = async (
    kind: ShareLinkKind
  ): Promise<ShareActionResult> => {
    const previousCached = createdLinksRef.current[kind] ?? null;
    const credential = getCredential();
    const ownTokenBefore =
      previousCached !== null && linkTokenRef.current === previousCached;
    inFlightLinkMutationRef.current = true;
    let result: RoomLinksResponse;
    try {
      result = await deleteRoomLink(
        drawId,
        kind,
        credential?.token ?? null
      );
    } finally {
      inFlightLinkMutationRef.current = false;
    }
    const terminalPending = terminalReasonRef.current !== null;
    if (!result.ok) {
      if (terminalPending) {
        reconnectSocketRef.current?.();
      }
      return { ok: false, message: mapShareLinksError(result, "revoke") };
    }
    applyLinksState(result.state);
    const nextCreated = { ...createdLinksRef.current };
    delete nextCreated[kind];
    persistCreatedLinks(nextCreated);
    if (ownTokenBefore) {
      updateLinkToken(null);
    }
    if (terminalPending) {
      reconnectSocketRef.current?.();
    }
    return { ok: true };
  };

  const handleSetViewAccess = async (
    nextViewAccess: ViewAccess
  ): Promise<ShareActionResult> => {
    if (nextViewAccess === "public") {
      const credential = getCredential();
      inFlightLinkMutationRef.current = true;
      let result: RoomLinksResponse;
      try {
        result = await updateRoomAccess(
          drawId,
          "public",
          credential?.token ?? null
        );
      } finally {
        inFlightLinkMutationRef.current = false;
      }
      const terminalPending = terminalReasonRef.current !== null;
      if (!result.ok) {
        if (terminalPending) {
          reconnectSocketRef.current?.();
        }
        return { ok: false, message: mapShareLinksError(result, "access") };
      }
      applyLinksState(result.state);
      if (terminalPending) {
        reconnectSocketRef.current?.();
      }
      return { ok: true };
    }

    const credentialBefore = getCredential();
    const needsOwnCredential = credentialBefore === null;
    const currentLinks = linksStateRef.current;
    let credentialToken = credentialBefore?.token ?? null;
    inFlightLinkMutationRef.current = true;
    let accessResult: RoomLinksResponse | null = null;
    try {
      let viewToken = createdLinksRef.current.view ?? null;
      const shouldCreateViewLink =
        !currentLinks?.links.view.active || (needsOwnCredential && !viewToken);
      if (shouldCreateViewLink) {
        const createResult = await createRoomLink(
          drawId,
          "view",
          credentialToken
        );
        if (!createResult.ok) {
          return {
            ok: false,
            message: mapShareLinksError(createResult, "create"),
          };
        }
        viewToken = createResult.token;
        applyLinksState(createResult.state);
        persistCreatedLinks({
          ...createdLinksRef.current,
          view: createResult.token,
        });
        if (needsOwnCredential) {
          updateLinkToken(createResult.token, "view");
          credentialToken = createResult.token;
        }
      } else if (needsOwnCredential && viewToken) {
        updateLinkToken(viewToken, "view");
        credentialToken = viewToken;
      }
      accessResult = await updateRoomAccess(
        drawId,
        "link",
        credentialToken
      );
    } finally {
      inFlightLinkMutationRef.current = false;
    }
    const terminalPending = terminalReasonRef.current !== null;
    if (!accessResult || !accessResult.ok) {
      if (terminalPending) {
        reconnectSocketRef.current?.();
      }
      return accessResult
        ? { ok: false, message: mapShareLinksError(accessResult, "access") }
        : { ok: false, message: "Couldn't update sharing settings. Try again." };
    }
    applyLinksState(accessResult.state);
    if (terminalPending) {
      reconnectSocketRef.current?.();
    }
    return { ok: true };
  };

  const handlePrivateSubmit = (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      setPrivateError("Enter a share link or passphrase.");
      return;
    }
    setPrivateError(null);
    const parsedLink = parseShareLinkInput(trimmed);
    if (parsedLink) {
      if (parsedLink.roomId && parsedLink.roomId !== drawId) {
        setStoredLinkToken(parsedLink.roomId, parsedLink.token);
        void navigate({
          to: "/excalidraw/$drawId",
          params: { drawId: encodeURIComponent(parsedLink.roomId) },
        });
        return;
      }
      if (accessTokenRef.current) {
        clearAccessToken();
      }
      updateLinkToken(parsedLink.token);
      awaitingPrivateAuthRef.current = { kind: "link" };
      lastAutoReconnectTokenRef.current = parsedLink.token;
      setPrivateBusy(true);
      reconnectSocketRef.current?.();
      return;
    }
    const validation = validateUnlockPassphraseInput(trimmed);
    if (!validation.ok) {
      setPrivateError(validation.message);
      return;
    }
    accessTokenRef.current = validation.value;
    awaitingPrivateAuthRef.current = {
      kind: "passphrase",
      passphrase: validation.value,
    };
    setPrivateBusy(true);
    reconnectSocketRef.current?.();
  };

  const canEdit = canEditRoom(access);
  const hasCredential = Boolean(accessTokenRef.current || linkToken);
  const presenterName = activePresenter
    ? getPresenterDisplayName(activePresenter)
    : null;
  const isFollowingPresenter =
    followingPresenterId !== null &&
    activePresenter !== null &&
    activePresenter.userId === followingPresenterId;

  if (privateVisible) {
    return (
      <PrivateRoomCard
        error={privateError}
        busy={privateBusy}
        onSubmit={handlePrivateSubmit}
        onClearError={() => setPrivateError(null)}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      className={`excal-room box-border${presenting ? " excal-room--presenting pt-0" : " pt-11 max-[1080px]:pt-[26px]"}`}
      style={{ height: "100vh", width: "100%" }}
    >
      {!presenting ? (
        // Tailwind v4 max-[Npx] is exclusive (<N), so the single compact HUD
        // breakpoint uses max-[920px] (applies up to 919px). That covers the
        // 481-899px range where full chip labels overflow the HUD; at 920px+
        // the full compact labels fit (worst case ~879px with the longest
        // room and display names) before the base 1080px desktop sizing.
        <div className="excal-client-hud pointer-events-none fixed top-3 left-[62px] z-[25] flex items-center gap-2 max-[1080px]:top-0.5 max-[1080px]:left-2 max-[1080px]:max-w-[calc(100vw-16px)] max-[1080px]:gap-[5px] max-[920px]:gap-1">
          {account.enabled && account.status === "signed-in" ? (
            <DashboardButton />
          ) : null}
          <ConnectionBadge status={connectionStatus} />
          <RoomName
            name={roomName}
            canEdit={canEdit}
            onRename={handleRenameRoom}
          />
          <AccessControl
            access={access}
            onUnlock={handleUnlockAccess}
            onSetPassphrase={handleSetPassphrase}
            onRemovePassphrase={handleRemovePassphrase}
          />
          <DisplayNameControl
            userId={userId}
            displayName={displayName}
            signInNext={buildRoomPath(drawId)}
          />
          <ShareDialog
            roomId={drawId}
            access={access}
            hasCredential={hasCredential}
            ownLinkToken={linkToken}
            linksState={linksState}
            createdLinks={createdLinks}
            linksLoading={linksLoading}
            linksLoadError={linksLoadError}
            onRefreshLinks={() => {
              void refreshLinks();
            }}
            onCreateLink={handleCreateLink}
            onRotateLink={handleRotateLink}
            onRevokeLink={handleRevokeLink}
            onSetViewAccess={handleSetViewAccess}
            onCopied={() => pushNotice(createShareLinkCopiedNotice())}
          />
          <SlidesPanel
            excalidrawAPI={excalidrawAPI}
            canEdit={canEdit}
            hydrated={hydrated}
            roomId={drawId}
            roomName={roomName}
            onSceneChanged={scheduleSync}
            onStartPresenting={startPresenting}
          />
          <VersionHistoryPanel
            roomId={drawId}
            role={access.role}
            displayName={displayName ?? getGuestDisplayName(userId)}
            getCredential={getCredential}
            snapshotsEvent={snapshotsEvent}
          />
          <CommentsPanel
            roomId={drawId}
            access={access}
            userId={userId}
            displayName={displayName}
            accountUserId={account.user?.id ?? null}
            excalidrawAPI={excalidrawAPI}
            getCredential={getCredential}
            commentsEvents={commentsEvents}
            syncKey={commentsSyncKey}
            onNotice={pushNotice}
          />
        </div>
      ) : null}
      <RoomLoading visible={!hydrated} />
      <NoticeToasts notices={notices} onDismiss={handleDismissNotice} />
      {!presenting && activePresenter && presenterName ? (
        <PresenterBanner
          presenterName={presenterName}
          following={isFollowingPresenter}
          slideIndex={followingSlide?.index ?? activePresenter.slideIndex}
          slideCount={followingSlide?.count ?? activePresenter.slideCount}
          onFollow={startFollowingPresenter}
          onStopFollowing={() => stopFollowingPresenter()}
        />
      ) : null}
      {presenting ? (
        <PresentationControlBar
          visible={presentationBarVisible}
          index={presentationInfo.index}
          count={presentationInfo.count}
          laserActive={presentationLaserActive}
          onPrevious={() => stepPresentation("previous")}
          onNext={() => stepPresentation("next")}
          onToggleLaser={togglePresentationLaser}
          onExit={() => stopPresentingRef.current()}
          onInteraction={revealPresentationBar}
        />
      ) : null}
      <Excalidraw
        excalidrawAPI={handleApiReady}
        isCollaborating
        theme={theme}
        viewModeEnabled={presenting ? true : !canEdit}
        zenModeEnabled={presenting}
        aiEnabled={false}
        UIOptions={EXCALIDRAW_UI_OPTIONS}
        onChange={() => {
          if (hydratedRef.current) {
            scheduleSync();
          }
        }}
        onPointerUpdate={({ pointer, button }) => {
          lastPointerRef.current = {
            x: pointer.x,
            y: pointer.y,
            tool: pointer.tool,
            button,
          };
          if (presentingRef.current) {
            const laser = pointer.tool === "laser";
            setPresentationLaserActive((current) =>
              current === laser ? current : laser
            );
          }
          sendEvent(
            buildLocalPointerEvent(userId, pointer, button, displayName)
          );
        }}
        onScrollChange={(scrollX, scrollY, zoom) => {
          scheduleViewportBroadcast();
          if (zoom && typeof zoom.value === "number") {
            handleFollowScrollChange(scrollX, scrollY, zoom.value);
          }
        }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.SaveToActiveFile />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.Group title="Excalidraw links">
            <MainMenu.DefaultItems.Socials />
          </MainMenu.Group>
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ToggleTheme
            allowSystemTheme
            theme={themePreference}
            onSelect={setThemePreference}
          />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
    </div>
  );
};

export default ExcalidrawComponent;
