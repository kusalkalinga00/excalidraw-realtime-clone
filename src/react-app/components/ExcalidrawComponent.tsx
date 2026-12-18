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
  createOversizedFileNotice,
  createServerErrorNotice,
  dismissNotice,
  upsertNotice,
  type ClientNotice,
} from "../client-feedback";
import { getRemoteCollaboratorProfile } from "../presence";
import { decodeRoomIdParam } from "../room-router";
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

  const applyRemoteSnapshot = (event: ExcalidrawElementChange) => {
    const api = apiRef.current;
    if (!api) {
      pendingSnapshotRef.current = event;
      return;
    }

    const localElements = api.getSceneElementsIncludingDeleted();
    let reconciledElements: typeof localElements;
    let restoredRemoteElements: ReturnType<typeof restoreElements>;
    try {
      restoredRemoteElements = restoreElements(
        event.data as unknown as Parameters<typeof restoreElements>[0],
        null
      );
      reconciledElements = reconcileElements(
        localElements,
        restoredRemoteElements as unknown as Parameters<
          typeof reconcileElements
        >[1],
        api.getAppState()
      ) as unknown as typeof localElements;
    } catch (error) {
      console.error("Failed to reconcile remote scene", error);
      return;
    }

    const remoteElements = toSyncElements(event.data);
    const remoteFiles = (event.files ?? {}) as Record<string, SyncFile>;

    baseElementsRef.current = buildPostApplyBaseMap(
      remoteElements,
      toSyncElements(reconciledElements),
      toSyncElements(localElements),
      toSyncElements(restoredRemoteElements)
    );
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
    } else if (event.type === "error") {
      console.warn("Server rejected message", event.code, event.message);
      pushNotice(createServerErrorNotice(event.code));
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

  const { sendEvent, connectionStatus } = useBufferedWebSocket(
    drawId,
    handleMessage,
    {
      onOpen: handleSocketOpen,
    }
  );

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

  return (
    <div style={{ height: "100vh", width: "100%" }}>
      <ConnectionBadge status={connectionStatus} />
      <NoticeToasts notices={notices} onDismiss={handleDismissNotice} />
      <Excalidraw
        excalidrawAPI={handleApiReady}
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
