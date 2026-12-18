import {
  CaptureUpdateAction,
  Excalidraw,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useParams } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BinaryFileData,
  ExcalidrawImperativeAPI,
  SocketId,
} from "@excalidraw/excalidraw/types";
import useBufferedWebSocket from "../hooks/socket";
import {
  clearServerNotices,
  createAccessSuccessNotice,
  createOversizedFileNotice,
  createSavedPassphraseInvalidNotice,
  createServerErrorNotice,
  createViewOnlyNotice,
  dismissNotice,
  upsertNotice,
  type ClientNotice,
} from "../client-feedback";
import { deleteRoomAuth, putRoomAuth } from "../access-api";
import { getRemoteCollaboratorProfile } from "../presence";
import {
  INITIAL_ROOM_ACCESS,
  canEditRoom,
  clearStoredAccessToken,
  mapAccessErrorMessage,
  readStoredAccessToken,
  resolveServerAccess,
  validateNewPassphraseInput,
  writeStoredAccessToken,
  type RoomAccessState,
} from "../room-access";
import { decodeRoomIdParam } from "../room-router";
import AccessControl, { type AccessDialogResult } from "./AccessControl";
import ConnectionBadge from "./ConnectionBadge";
import NoticeToasts from "./NoticeToasts";
import {
  PointerEventSchema,
  PROTOCOL_LIMITS,
  type BufferEventType,
  type ExcalidrawElementChange,
  type PointerEvent,
  type ServerMessage,
  type SyncElement,
  type SyncFile,
} from "../../types/event.schema";
import {
  buildPostApplyBaseMap,
  elementSignature,
  isRetryableServerError,
  isSameFile,
  nextPersistenceRetryDelayMs,
  omitElementsReferencingFiles,
  partitionUnsupportedFiles,
  selectElementsToSend,
  selectFilesToSend,
} from "../../types/scene";

const SYNC_THROTTLE_MS = 50;
const CURSOR_TTL_MS = 15000;
const CURSOR_SWEEP_INTERVAL_MS = 5000;
const USER_ID_STORAGE_KEY = "excalidraw-userId";

let cachedTabUserId: string | null = null;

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

const ExcalidrawComponent = () => {
  const { drawId: drawIdParam } = useParams({
    from: "/excalidraw/$drawId",
  });
  const drawId = decodeRoomIdParam(drawIdParam);

  const [userId] = useState<string>(() => getTabUserId());
  const [notices, setNotices] = useState<ClientNotice[]>([]);
  const [initialAccessToken] = useState<string | null>(() =>
    readStoredAccessToken(drawId)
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

  const updateAccessState = useCallback((next: RoomAccessState) => {
    accessRef.current = next;
    setAccessState(next);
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

  const clearRecoveredServerNotices = useCallback(() => {
    setNotices((current) => {
      const next = clearServerNotices(current);
      return next.length === current.length ? current : next;
    });
  }, []);

  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const sendEventRef = useRef<((event: BufferEventType) => void) | null>(null);

  const hydratedRef = useRef(false);
  const pendingSnapshotRef = useRef<ExcalidrawElementChange | null>(null);
  const baseElementsRef = useRef<Map<string, SyncElement>>(new Map());
  const baseFilesRef = useRef<Map<string, SyncFile>>(new Map());
  const sentElementsRef = useRef<Map<string, string>>(new Map());
  const sentFilesRef = useRef<Map<string, SyncFile>>(new Map());
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistenceRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const persistenceRetryAttemptRef = useRef(0);
  const warnedUnsupportedFilesRef = useRef<Set<string>>(new Set());
  const cursorTimestampsRef = useRef<Map<string, number>>(new Map());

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
    const { supported: currentFiles, unsupportedIds } =
      partitionUnsupportedFiles(rawCurrentFiles);
    for (const fileId of unsupportedIds) {
      if (warnedUnsupportedFilesRef.current.has(fileId)) {
        continue;
      }
      warnedUnsupportedFilesRef.current.add(fileId);
      console.warn(
        `Skipping file ${fileId}: dataURL exceeds ${PROTOCOL_LIMITS.maxFileDataUrlChars} characters`
      );
      pushNotice(
        createOversizedFileNotice(
          fileId,
          PROTOCOL_LIMITS.maxFileDataUrlChars
        )
      );
    }

    const currentElements = omitElementsReferencingFiles(
      toSyncElements(api.getSceneElementsIncludingDeleted()),
      unsupportedIds
    );

    const elements = selectElementsToSend(
      currentElements,
      baseElementsRef.current,
      sentElementsRef.current
    );
    const files = selectFilesToSend(
      currentFiles,
      baseFilesRef.current,
      sentFilesRef.current
    );
    const fileList = Object.values(files);

    if (elements.length === 0 && fileList.length === 0) {
      return;
    }

    for (const element of elements) {
      sentElementsRef.current.set(element.id, elementSignature(element));
    }
    for (const file of fileList) {
      sentFilesRef.current.set(file.id, file);
    }

    send({
      type: "elementChange",
      data: elements,
      ...(fileList.length > 0 ? { files } : {}),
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

  const handleExternalDowngrade = (requestFreshSnapshot: boolean) => {
    clearAccessToken();
    autoAuthPendingRef.current = false;
    suppressNextAutoDowngradeRef.current = false;
    sentElementsRef.current.clear();
    sentFilesRef.current.clear();
    pushNotice(createViewOnlyNotice());
    if (requestFreshSnapshot) {
      forceReplaceNextSnapshotRef.current = true;
      requestSetupRef.current();
    }
  };

  const applyRemoteSnapshot = (event: ExcalidrawElementChange) => {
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

    if (forceReplace) {
      baseElementsRef.current = new Map(
        toSyncElements(restoredRemoteElements).map((element) => [
          element.id,
          element,
        ])
      );
      sentElementsRef.current.clear();
      sentFilesRef.current.clear();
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
    clearPersistenceRetry();
    persistenceRetryAttemptRef.current = 0;
    clearRecoveredServerNotices();
    api.updateScene({
      elements: reconciledElements,
      captureUpdate: CaptureUpdateAction.NEVER,
    });

    // Preserve/send any local edits (including edits made before hydration).
    scheduleSync();
  };

  const handlePointerEvent = (event: PointerEvent) => {
    const api = apiRef.current;
    if (!api || event.data.userId === userId) {
      return;
    }
    const collaborators = new Map(api.getAppState().collaborators);
    const socketId = event.data.userId as SocketId;
    const existing = collaborators.get(socketId);
    const profile = getRemoteCollaboratorProfile(event.data.userId);
    collaborators.set(socketId, {
      ...existing,
      ...profile,
      pointer: {
        x: event.data.x,
        y: event.data.y,
        tool: "pointer",
      },
    });
    cursorTimestampsRef.current.set(event.data.userId, Date.now());
    api.updateScene({
      collaborators,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  const handleSocketOpen = () => {
    autoAuthPendingRef.current = Boolean(accessTokenRef.current);
    // Re-send any local changes that were not acknowledged before reconnect.
    sentElementsRef.current.clear();
    sentFilesRef.current.clear();
    clearPersistenceRetry();
    persistenceRetryAttemptRef.current = 0;
    clearRecoveredServerNotices();
    if (hydratedRef.current) {
      scheduleSync();
    }
  };

  const handleMessage = (event: ServerMessage) => {
    if (event.type === "pointer") {
      handlePointerEvent(event);
    } else if (event.type === "elementChange") {
      applyRemoteSnapshot(event);
    } else if (event.type === "auth") {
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
    } else if (event.type === "error") {
      if (
        (event.code === "INVALID_TOKEN" ||
          event.code === "INVALID_PASSPHRASE") &&
        autoAuthPendingRef.current &&
        !pendingMutationRef.current
      ) {
        autoAuthPendingRef.current = false;
        const wasEditor =
          accessRef.current.ready && accessRef.current.role === "editor";
        clearAccessToken();
        updateAccessState({ ready: true, protected: true, role: "viewer" });
        pushNotice(createSavedPassphraseInvalidNotice());
        if (wasEditor) {
          suppressNextAutoDowngradeRef.current = true;
          forceReplaceNextSnapshotRef.current = true;
          sentElementsRef.current.clear();
          sentFilesRef.current.clear();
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
      // The server rejected the last elementChange without applying it. Clear
      // optimistic sent markers so changes can be retried instead of staying
      // silently marked as sent forever. Transient persistence failures get
      // an automatic backoff retry; validation failures wait for the next
      // local change/reconnect.
      sentElementsRef.current.clear();
      sentFilesRef.current.clear();
      if (isRetryableServerError(event.code)) {
        schedulePersistenceRetry();
      }
    }
  };

  const {
    sendEvent,
    connectionStatus,
    authenticate,
    requestSetup,
  } = useBufferedWebSocket(drawId, handleMessage, {
    onOpen: handleSocketOpen,
    getAuthToken: () => accessTokenRef.current,
  });

  useEffect(() => {
    requestSetupRef.current = requestSetup;
  }, [requestSetup]);

  const handleUnlockAccess = async (
    passphrase: string
  ): Promise<AccessDialogResult> => {
    const result = await authenticate(passphrase);
    if (result.ok) {
      autoAuthPendingRef.current = false;
      if (result.protected) {
        storeAccessToken(passphrase);
        updateAccessState({ ready: true, protected: true, role: "editor" });
      } else {
        clearAccessToken();
        updateAccessState({ ready: true, protected: false, role: "editor" });
      }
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
    const currentToken = wasProtected ? accessTokenRef.current : null;
    if (wasProtected && !currentToken) {
      return {
        ok: false,
        message: "Unlock editing again before changing the passphrase.",
      };
    }
    const mutation = { type: "set" as const };
    pendingMutationRef.current = mutation;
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
      if (authResult.protected) {
        storeAccessToken(validation.value);
        updateAccessState({ ready: true, protected: true, role: "editor" });
        pushNotice(
          createAccessSuccessNotice(
            wasProtected
              ? "Passphrase changed. Editing unlocked."
              : "Passphrase set. Share it separately to let others edit."
          )
        );
      } else {
        clearAccessToken();
        updateAccessState({ ready: true, protected: false, role: "editor" });
        pushNotice(createAccessSuccessNotice("Room is open to edit."));
      }
      return { ok: true };
    } finally {
      if (pendingMutationRef.current === mutation) {
        pendingMutationRef.current = null;
      }
    }
  };

  const handleRemovePassphrase = async (): Promise<AccessDialogResult> => {
    const currentToken = accessRef.current.protected
      ? accessTokenRef.current
      : null;
    if (accessRef.current.protected && !currentToken) {
      return {
        ok: false,
        message: "Unlock editing again before removing the passphrase.",
      };
    }
    const mutation = { type: "remove" as const };
    pendingMutationRef.current = mutation;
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
      updateAccessState({ ready: true, protected: false, role: "editor" });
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
    }
  };

  useEffect(() => {
    sendEventRef.current = sendEvent;
  }, [sendEvent]);

  useEffect(() => {
    const sweep = () => {
      const api = apiRef.current;
      if (!api) {
        return;
      }
      const now = Date.now();
      const collaborators = new Map(api.getAppState().collaborators);
      let changed = collaborators.delete(userId as SocketId);
      for (const [id, timestamp] of cursorTimestampsRef.current) {
        if (now - timestamp > CURSOR_TTL_MS) {
          cursorTimestampsRef.current.delete(id);
          if (collaborators.delete(id as SocketId)) {
            changed = true;
          }
        }
      }
      if (changed) {
        api.updateScene({
          collaborators,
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
    },
    []
  );

  const handleApiReady = (api: ExcalidrawImperativeAPI) => {
    apiRef.current = api;
    const pending = pendingSnapshotRef.current;
    if (pending) {
      pendingSnapshotRef.current = null;
      applyRemoteSnapshot(pending);
    }
  };

  const canEdit = canEditRoom(access);

  return (
    <div style={{ height: "100vh", width: "100%" }}>
      <div className="excal-client-hud">
        <ConnectionBadge status={connectionStatus} />
        <AccessControl
          access={access}
          onUnlock={handleUnlockAccess}
          onSetPassphrase={handleSetPassphrase}
          onRemovePassphrase={handleRemovePassphrase}
        />
      </div>
      <NoticeToasts notices={notices} onDismiss={handleDismissNotice} />
      <Excalidraw
        excalidrawAPI={handleApiReady}
        viewModeEnabled={!canEdit}
        onChange={() => {
          if (hydratedRef.current) {
            scheduleSync();
          }
        }}
        onPointerUpdate={(payload) => {
          sendEvent(
            PointerEventSchema.parse({
              type: "pointer",
              data: {
                userId,
                x: payload.pointer.x,
                y: payload.pointer.y,
              },
            })
          );
        }}
      />
    </div>
  );
};

export default ExcalidrawComponent;
