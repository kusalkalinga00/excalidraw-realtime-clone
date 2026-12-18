import {
  BinaryFileSchema,
  ExcalidrawElementSchema,
  getUtf8ByteLength,
  MAX_SCENE_BYTES,
  PROTOCOL_LIMITS,
  StoredFileRefSchema,
  type StoredFileRef,
  type SyncElement,
  type SyncFile,
} from "./event.schema";

export const SCENE_STORAGE_KEY = "scene";
export const LEGACY_ELEMENTS_STORAGE_KEY = "elements";
export const PERSISTED_SCENE_VERSION = 1;

export interface PersistedScene {
  version: number;
  revision: number;
  elements: SyncElement[];
  files: Record<string, SyncFile>;
  fileRefs: Record<string, StoredFileRef>;
}

export interface SceneStorageReader {
  get<T = unknown>(key: string): Promise<T | undefined>;
}

const sanitizeStoredElements = (value: unknown): SyncElement[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const elements: SyncElement[] = [];
  for (const item of value) {
    const parsed = ExcalidrawElementSchema.safeParse(item);
    if (parsed.success) {
      elements.push(parsed.data);
    }
  }
  return elements;
};

const sanitizeStoredFiles = (value: unknown): Record<string, SyncFile> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const files: Record<string, SyncFile> = {};
  for (const item of Object.values(value as Record<string, unknown>)) {
    const parsed = BinaryFileSchema.safeParse(item);
    if (parsed.success) {
      files[parsed.data.id] = parsed.data;
    }
  }
  return files;
};

const sanitizeStoredFileRefs = (
  value: unknown
): Record<string, StoredFileRef> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const fileRefs: Record<string, StoredFileRef> = {};
  for (const item of Object.values(value as Record<string, unknown>)) {
    const parsed = StoredFileRefSchema.safeParse(item);
    if (parsed.success) {
      fileRefs[parsed.data.id] = parsed.data;
    }
  }
  return fileRefs;
};

/**
 * Load the canonical room scene.
 *
 * New rooms persist a `{ version, revision, elements, files, fileRefs }`
 * object under `"scene"`. Rooms created by older deployments stored only an
 * elements array under `"elements"`; when `"scene"` is absent we migrate that
 * array into memory (without deleting the legacy key) so existing drawings are
 * kept. Older `"scene"` records and legacy elements default `fileRefs` to `{}`.
 */
export const loadSceneFromStorage = async (
  storage: SceneStorageReader
): Promise<SceneSnapshot> => {
  const stored = await storage.get<unknown>(SCENE_STORAGE_KEY);
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    const record = stored as Partial<PersistedScene>;
    const revision =
      typeof record.revision === "number" &&
      Number.isInteger(record.revision) &&
      record.revision >= 0
        ? record.revision
        : 0;
    if (Array.isArray(record.elements)) {
      return {
        revision,
        elements: sanitizeStoredElements(record.elements),
        files: sanitizeStoredFiles(record.files),
        fileRefs: sanitizeStoredFileRefs(record.fileRefs),
      };
    }
  }

  const legacyElements = await storage.get<unknown>(LEGACY_ELEMENTS_STORAGE_KEY);
  return {
    revision: 0,
    elements: sanitizeStoredElements(legacyElements),
    files: {},
    fileRefs: {},
  };
};

export const toPersistedScene = (snapshot: SceneSnapshot): PersistedScene => ({
  version: PERSISTED_SCENE_VERSION,
  revision: snapshot.revision,
  elements: snapshot.elements,
  files: snapshot.files,
  fileRefs: snapshot.fileRefs ?? {},
});

/**
 * UTF-8 byte length of the persisted scene JSON, matching what is written
 * under the `"scene"` storage key.
 */
export const measurePersistedSceneBytes = (scene: SceneSnapshot): number =>
  getUtf8ByteLength(JSON.stringify(toPersistedScene(scene)));

/**
 * Reject scene growth that would exceed the cap, but keep accepting changes
 * that shrink or keep the size of an already over-cap room so users can
 * recover by removing content.
 */
export const shouldRejectSceneGrowth = (
  currentBytes: number,
  nextBytes: number,
  maxBytes: number = MAX_SCENE_BYTES
): boolean => nextBytes > maxBytes && nextBytes > currentBytes;

/**
 * Element conflict rule matching @excalidraw/excalidraw's reconcileElements:
 * higher `version` wins; if versions are equal, the lowest `versionNonce` wins.
 *
 * If both are equal the current element is kept, which makes merging
 * idempotent and deterministic across servers/clients.
 */
export const elementWins = (
  current: SyncElement,
  incoming: SyncElement
): boolean => {
  if (incoming.version > current.version) {
    return true;
  }
  if (incoming.version < current.version) {
    return false;
  }
  return incoming.versionNonce < current.versionNonce;
};

export const elementSignature = (
  element: Pick<
    SyncElement,
    "id" | "version" | "versionNonce" | "isDeleted"
  >
): string =>
  `${element.id}:${element.version}:${element.versionNonce}:${
    element.isDeleted ? 1 : 0
  }`;

export const isSameFile = (a: SyncFile, b: SyncFile): boolean =>
  a.id === b.id &&
  a.mimeType === b.mimeType &&
  a.dataURL === b.dataURL &&
  a.created === b.created &&
  (a.version ?? 0) === (b.version ?? 0);

export const isSameFileRef = (a: StoredFileRef, b: StoredFileRef): boolean =>
  a.id === b.id &&
  a.mimeType === b.mimeType &&
  a.created === b.created &&
  a.size === b.size &&
  a.storage === b.storage &&
  (a.version ?? 0) === (b.version ?? 0);

export const PERSISTENCE_RETRY_BASE_DELAY_MS = 500;
export const PERSISTENCE_RETRY_MAX_DELAY_MS = 30000;

/** Only transient server storage failures should be retried automatically. */
export const isRetryableServerError = (code: string): boolean =>
  code === "PERSISTENCE_FAILED";

/** Exponential backoff delay for PERSISTENCE_FAILED retries. */
export const nextPersistenceRetryDelayMs = (attempt: number): number =>
  Math.min(
    PERSISTENCE_RETRY_MAX_DELAY_MS,
    PERSISTENCE_RETRY_BASE_DELAY_MS * 2 ** Math.min(Math.max(attempt, 0), 6)
  );

/**
 * Split local files into those within the protocol dataURL limit and the ids
 * of oversized files that the server would reject. Keeping oversized files
 * out of outgoing frames prevents one rejected image from poisoning valid
 * element changes batched with it.
 */
export const partitionUnsupportedFiles = (
  currentFiles: Record<string, SyncFile> | readonly SyncFile[]
): { supported: Record<string, SyncFile>; unsupportedIds: Set<string> } => {
  const supported: Record<string, SyncFile> = {};
  const unsupportedIds = new Set<string>();
  const files = Array.isArray(currentFiles)
    ? currentFiles
    : Object.values(currentFiles);

  for (const file of files) {
    if (file.dataURL.length > PROTOCOL_LIMITS.maxFileDataUrlChars) {
      unsupportedIds.add(file.id);
      continue;
    }
    supported[file.id] = file;
  }

  return { supported, unsupportedIds };
};

/**
 * Drop image elements that reference files too large to sync so they are not
 * persisted on the server without their image data.
 */
export const omitElementsReferencingFiles = (
  elements: readonly SyncElement[],
  unsupportedFileIds: ReadonlySet<string>
): SyncElement[] => {
  if (unsupportedFileIds.size === 0) {
    return elements.slice();
  }
  return elements.filter((element) => {
    const candidate = element as {
      type?: unknown;
      fileId?: unknown;
    };
    return !(
      candidate.type === "image" &&
      typeof candidate.fileId === "string" &&
      unsupportedFileIds.has(candidate.fileId)
    );
  });
};

/**
 * Build the server-known base element map after applying a remote snapshot.
 *
 * `restoreElements` may normalize remote elements (for example fixing
 * fractional indices) and bump their version in the process. When the
 * restored remote element wins reconciliation we record that normalized
 * version in the base map so the client does not immediately echo it back as
 * a local change. When a local element wins (or the remote element was
 * filtered out), the raw server element stays in the base map so the local
 * version is still detected and sent.
 */
export const buildPostApplyBaseMap = (
  rawRemoteElements: readonly SyncElement[],
  reconciledElements: readonly SyncElement[],
  localElements: readonly SyncElement[],
  restoredRemoteElements: readonly SyncElement[]
): Map<string, SyncElement> => {
  const reconciledById = new Map(
    reconciledElements.map((element) => [element.id, element])
  );
  const restoredById = new Map(
    restoredRemoteElements.map((element) => [element.id, element])
  );
  const localById = new Map(
    localElements.map((element) => [element.id, element])
  );

  const base = new Map<string, SyncElement>();
  for (const rawRemote of rawRemoteElements) {
    const reconciled = reconciledById.get(rawRemote.id);
    const restored = restoredById.get(rawRemote.id);
    const local = localById.get(rawRemote.id);
    const remoteWon =
      reconciled !== undefined &&
      restored !== undefined &&
      elementSignature(reconciled) === elementSignature(restored) &&
      (!local || elementSignature(reconciled) !== elementSignature(local));
    base.set(rawRemote.id, remoteWon ? reconciled : rawRemote);
  }
  return base;
};

export interface SceneSnapshot {
  revision: number;
  elements: SyncElement[];
  files: Record<string, SyncFile>;
  fileRefs: Record<string, StoredFileRef>;
}

export interface MergeSceneResult {
  snapshot: SceneSnapshot;
  changed: boolean;
}

type FileEntry =
  | { kind: "file"; value: SyncFile; version: number }
  | { kind: "ref"; value: StoredFileRef; version: number };

const getFileVersion = (value: SyncFile | StoredFileRef): number =>
  typeof (value as { version?: unknown }).version === "number"
    ? ((value as { version: number }).version ?? 0)
    : 0;

/**
 * Merge an incoming (possibly partial/stale) element+files payload into the
 * canonical room snapshot.
 *
 * - Elements are merged per `id` using the Excalidraw conflict rule.
 * - Tombstones (`isDeleted: true`) are regular elements and are preserved.
 * - Elements missing from the incoming payload are kept.
 * - Inline files and R2 file refs are merged per `id`; existing entries are
 *   kept unless the incoming entry has a strictly higher `version`.
 * - Inline file and R2 ref ids are resolved together: the higher version
 *   wins across both maps, ties keep the existing entry, and the losing entry
 *   is removed so an id lives in exactly one map.
 * - `revision` only increments when the canonical state actually changed.
 */
export const mergeScene = (
  current: SceneSnapshot,
  incomingElements: readonly SyncElement[],
  incomingFiles?: Record<string, SyncFile>,
  incomingFileRefs?: Record<string, StoredFileRef>
): MergeSceneResult => {
  const nextElements = current.elements.slice();
  const indexById = new Map<string, number>();
  for (let index = 0; index < nextElements.length; index += 1) {
    indexById.set(nextElements[index].id, index);
  }

  let changed = false;

  for (const incoming of incomingElements) {
    const existingIndex = indexById.get(incoming.id);
    if (existingIndex === undefined) {
      indexById.set(incoming.id, nextElements.length);
      nextElements.push(incoming);
      changed = true;
      continue;
    }
    const existing = nextElements[existingIndex];
    if (elementWins(existing, incoming)) {
      nextElements[existingIndex] = incoming;
      changed = true;
    }
  }

  const currentFiles = current.files ?? {};
  const currentFileRefs = current.fileRefs ?? {};
  const unifiedFiles = new Map<string, FileEntry>();
  for (const file of Object.values(currentFiles)) {
    unifiedFiles.set(file.id, {
      kind: "file",
      value: file,
      version: getFileVersion(file),
    });
  }
  for (const ref of Object.values(currentFileRefs)) {
    const existing = unifiedFiles.get(ref.id);
    if (!existing || getFileVersion(ref) > existing.version) {
      unifiedFiles.set(ref.id, {
        kind: "ref",
        value: ref,
        version: getFileVersion(ref),
      });
    }
  }

  let filesChanged = false;
  const acceptFileEntry = (
    incoming: SyncFile | StoredFileRef,
    kind: FileEntry["kind"]
  ): void => {
    const existing = unifiedFiles.get(incoming.id);
    const incomingVersion = getFileVersion(incoming);
    if (existing && incomingVersion <= existing.version) {
      return;
    }
    if (kind === "file") {
      unifiedFiles.set(incoming.id, {
        kind,
        value: incoming as SyncFile,
        version: incomingVersion,
      });
    } else {
      unifiedFiles.set(incoming.id, {
        kind,
        value: incoming as StoredFileRef,
        version: incomingVersion,
      });
    }
    filesChanged = true;
  };

  if (incomingFiles) {
    for (const incomingFile of Object.values(incomingFiles)) {
      acceptFileEntry(incomingFile, "file");
    }
  }
  if (incomingFileRefs) {
    for (const incomingRef of Object.values(incomingFileRefs)) {
      acceptFileEntry(incomingRef, "ref");
    }
  }

  if (!changed && !filesChanged) {
    return { snapshot: current, changed: false };
  }

  const nextFiles: Record<string, SyncFile> = {};
  const nextFileRefs: Record<string, StoredFileRef> = {};
  for (const [id, entry] of unifiedFiles) {
    if (entry.kind === "file") {
      nextFiles[id] = entry.value;
    } else {
      nextFileRefs[id] = entry.value;
    }
  }

  return {
    changed: true,
    snapshot: {
      revision: current.revision + 1,
      elements: nextElements,
      files: nextFiles,
      fileRefs: nextFileRefs,
    },
  };
};

/**
 * Select local elements that differ from the last server-known state and have
 * not already been queued/sent with the same signature. Includes tombstones.
 */
export const selectElementsToSend = (
  currentElements: readonly SyncElement[],
  baseElements: ReadonlyMap<string, SyncElement>,
  sentElements: ReadonlyMap<string, string>
): SyncElement[] => {
  const result: SyncElement[] = [];
  const seen = new Set<string>();

  for (const element of currentElements) {
    if (seen.has(element.id)) {
      continue;
    }
    seen.add(element.id);

    const signature = elementSignature(element);
    const base = baseElements.get(element.id);
    if (base && elementSignature(base) === signature) {
      continue;
    }
    if (sentElements.get(element.id) === signature) {
      continue;
    }
    result.push(element);
  }

  return result;
};

/**
 * Select files that are not yet known to the server and have not already been
 * sent with the same content/version.
 */
export const selectFilesToSend = (
  currentFiles: Record<string, SyncFile> | readonly SyncFile[],
  baseFiles: ReadonlyMap<string, SyncFile>,
  sentFiles: ReadonlyMap<string, SyncFile>
): Record<string, SyncFile> => {
  const result: Record<string, SyncFile> = {};
  const files = Array.isArray(currentFiles)
    ? currentFiles
    : Object.values(currentFiles);

  for (const file of files) {
    const base = baseFiles.get(file.id);
    if (base && isSameFile(base, file)) {
      continue;
    }
    const sent = sentFiles.get(file.id);
    if (sent && isSameFile(sent, file)) {
      continue;
    }
    result[file.id] = file;
  }

  return result;
};
