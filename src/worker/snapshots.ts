import { z } from "zod";
import {
  AUTO_SNAPSHOT_INTERVAL_MS,
  AUTO_SNAPSHOT_QUIET_MS,
  getUtf8ByteLength,
  MAX_AUTO_SNAPSHOTS,
  MAX_MANUAL_SNAPSHOTS,
  MAX_SNAPSHOT_NAME_LENGTH,
  SnapshotSummarySchema,
  type SnapshotKind,
  type SnapshotSummary,
  type StoredFileRef,
  type SyncElement,
  type SyncFile,
} from "../types/event.schema";
import {
  collectLiveReferencedFileIds,
  PERSISTED_SCENE_VERSION,
  sanitizePersistedScene,
  type PersistedScene,
  type SceneSnapshot,
} from "../types/scene";

export const SNAPSHOT_INDEX_STORAGE_KEY = "snapshots";
export const SNAPSHOT_SCENE_KEY_PREFIX = "snapshot:";
export const SNAPSHOT_BODY_MAX_BYTES = 4 * 1024;
export const SNAPSHOT_IP_RATE_LIMIT = {
  maxOperations: 30,
  windowMs: 60_000,
} as const;
export const MAX_SNAPSHOT_CREATED_BY_LENGTH = 64;

const SNAPSHOT_ID_PATTERN = /^[0-9a-z]+-[0-9a-z]{8}$/;
const SNAPSHOT_ID_MAX_LENGTH = 64;
const SNAPSHOT_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

export const SnapshotIndexSchema = z.array(SnapshotSummarySchema);

export interface SnapshotStorageReader {
  get<T = unknown>(key: string): Promise<T | undefined>;
}

export const snapshotSceneStorageKey = (snapshotId: string): string =>
  `${SNAPSHOT_SCENE_KEY_PREFIX}${snapshotId}`;

export const isValidSnapshotId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= SNAPSHOT_ID_MAX_LENGTH &&
  SNAPSHOT_ID_PATTERN.test(value);

const randomSnapshotSuffix = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let suffix = "";
  for (let index = 0; index < 8; index += 1) {
    suffix += SNAPSHOT_ID_ALPHABET[bytes[index] % SNAPSHOT_ID_ALPHABET.length];
  }
  return suffix;
};

/**
 * Snapshot id format: `${createdAt base36}-${8 random base36 chars}`.
 * The random suffix can be injected for deterministic tests.
 */
export const generateSnapshotId = (
  createdAtMs: number = Date.now(),
  randomSuffix: string = randomSnapshotSuffix()
): string => {
  const timestampPart = Math.max(0, Math.floor(createdAtMs)).toString(36);
  return `${timestampPart}-${randomSuffix}`;
};

export const sortSnapshotsNewestFirst = (
  snapshots: readonly SnapshotSummary[]
): SnapshotSummary[] =>
  snapshots.slice().sort((a, b) => b.createdAt - a.createdAt);

/** Sanitize the stored `"snapshots"` index: drop invalid/duplicate entries. */
export const sanitizeSnapshotIndex = (value: unknown): SnapshotSummary[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const snapshots: SnapshotSummary[] = [];
  for (const item of value) {
    const parsed = SnapshotSummarySchema.safeParse(item);
    if (!parsed.success) {
      continue;
    }
    if (seen.has(parsed.data.id)) {
      continue;
    }
    seen.add(parsed.data.id);
    snapshots.push(parsed.data);
  }
  return sortSnapshotsNewestFirst(snapshots);
};

export const loadSnapshotIndexFromStorage = async (
  storage: SnapshotStorageReader
): Promise<SnapshotSummary[]> => {
  const stored = await storage.get<unknown>(SNAPSHOT_INDEX_STORAGE_KEY);
  return sanitizeSnapshotIndex(stored);
};

export const loadSnapshotSceneFromStorage = async (
  storage: SnapshotStorageReader,
  snapshotId: string
): Promise<SceneSnapshot | null> => {
  const stored = await storage.get<unknown>(
    snapshotSceneStorageKey(snapshotId)
  );
  const persisted = sanitizePersistedScene(stored);
  if (!persisted) {
    return null;
  }
  return {
    revision: persisted.revision,
    elements: persisted.elements,
    files: persisted.files,
    fileRefs: persisted.fileRefs,
  };
};

export type SnapshotNameValidationResult =
  | { ok: true; name: string | null }
  | { ok: false; message: string };

export const validateSnapshotName = (
  value: unknown
): SnapshotNameValidationResult => {
  if (value === null) {
    return { ok: true, name: null };
  }
  if (typeof value !== "string") {
    return { ok: false, message: "Snapshot name must be a string or null" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, name: null };
  }
  if (trimmed.length > MAX_SNAPSHOT_NAME_LENGTH) {
    return {
      ok: false,
      message: `Snapshot name must be at most ${MAX_SNAPSHOT_NAME_LENGTH} characters`,
    };
  }
  return { ok: true, name: trimmed };
};

export type SnapshotActorValidationResult =
  | { ok: true; value: string | null }
  | { ok: false; message: string };

export const validateSnapshotActor = (
  value: unknown
): SnapshotActorValidationResult => {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string") {
    return { ok: false, message: "Display name must be a string or null" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (trimmed.length > MAX_SNAPSHOT_CREATED_BY_LENGTH) {
    return {
      ok: false,
      message: `Display name must be at most ${MAX_SNAPSHOT_CREATED_BY_LENGTH} characters`,
    };
  }
  return { ok: true, value: trimmed };
};

export type SnapshotBodyValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: "INVALID_BODY"; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Validate the parsed JSON body of `POST /api/rooms/:roomId/snapshots`. */
export const validateSnapshotCreateBody = (
  body: unknown
): SnapshotBodyValidationResult<{
  name: string | null;
  createdBy: string | null;
}> => {
  if (!isRecord(body)) {
    return {
      ok: false,
      code: "INVALID_BODY",
      message: "Request body must be a JSON object",
    };
  }
  const rawName = "name" in body ? body.name : null;
  const nameResult = validateSnapshotName(rawName);
  if (!nameResult.ok) {
    return { ok: false, code: "INVALID_BODY", message: nameResult.message };
  }
  const rawCreatedBy = "createdBy" in body ? body.createdBy : null;
  const actorResult = validateSnapshotActor(rawCreatedBy);
  if (!actorResult.ok) {
    return { ok: false, code: "INVALID_BODY", message: actorResult.message };
  }
  return {
    ok: true,
    value: { name: nameResult.name, createdBy: actorResult.value },
  };
};

/** Validate the parsed JSON body of `PATCH /api/rooms/:roomId/snapshots/:id`. */
export const validateSnapshotRenameBody = (
  body: unknown
): SnapshotBodyValidationResult<{ name: string | null }> => {
  if (!isRecord(body) || !("name" in body)) {
    return {
      ok: false,
      code: "INVALID_BODY",
      message: "Request body must be a JSON object with a name string or null",
    };
  }
  const nameResult = validateSnapshotName(body.name);
  if (!nameResult.ok) {
    return { ok: false, code: "INVALID_BODY", message: nameResult.message };
  }
  return { ok: true, value: { name: nameResult.name } };
};

/** Validate the parsed JSON body of `POST /api/rooms/:roomId/snapshots/:id/restore`. */
export const validateSnapshotRestoreBody = (
  body: unknown
): SnapshotBodyValidationResult<{ by: string | null }> => {
  if (!isRecord(body)) {
    return {
      ok: false,
      code: "INVALID_BODY",
      message: "Request body must be a JSON object",
    };
  }
  const rawBy = "by" in body ? body.by : null;
  const byResult = validateSnapshotActor(rawBy);
  if (!byResult.ok) {
    return { ok: false, code: "INVALID_BODY", message: byResult.message };
  }
  return { ok: true, value: { by: byResult.value } };
};

export const countManualSnapshots = (
  index: readonly SnapshotSummary[]
): number => index.filter((snapshot) => snapshot.kind === "manual").length;

export const countAutoPoolSnapshots = (
  index: readonly SnapshotSummary[]
): number => index.filter((snapshot) => snapshot.kind !== "manual").length;

export const getLatestSnapshot = (
  index: readonly SnapshotSummary[]
): SnapshotSummary | null => {
  let latest: SnapshotSummary | null = null;
  for (const snapshot of index) {
    if (!latest || snapshot.createdAt > latest.createdAt) {
      latest = snapshot;
    }
  }
  return latest;
};

export interface PruneSnapshotIndexResult {
  index: SnapshotSummary[];
  removed: SnapshotSummary[];
}

/**
 * Keep newest `MAX_AUTO_SNAPSHOTS` auto/pre-restore snapshots (shared pool)
 * and newest `MAX_MANUAL_SNAPSHOTS` manual snapshots. Oldest overflow entries
 * are returned in `removed` so callers can delete their captured scene keys.
 */
export const pruneSnapshotIndex = (
  index: readonly SnapshotSummary[]
): PruneSnapshotIndexResult => {
  const sorted = sortSnapshotsNewestFirst(index);
  const autoPool = sorted.filter((snapshot) => snapshot.kind !== "manual");
  const manual = sorted.filter((snapshot) => snapshot.kind === "manual");
  const removedIds = new Set<string>();
  for (const snapshot of autoPool.slice(MAX_AUTO_SNAPSHOTS)) {
    removedIds.add(snapshot.id);
  }
  for (const snapshot of manual.slice(MAX_MANUAL_SNAPSHOTS)) {
    removedIds.add(snapshot.id);
  }
  return {
    index: sorted.filter((snapshot) => !removedIds.has(snapshot.id)),
    removed: sorted.filter((snapshot) => removedIds.has(snapshot.id)),
  };
};

/** Prepend a new summary and prune limits; result stays newest first. */
export const addSnapshotToIndex = (
  index: readonly SnapshotSummary[],
  snapshot: SnapshotSummary
): PruneSnapshotIndexResult =>
  pruneSnapshotIndex([snapshot, ...index]);

export type AutoSnapshotTrigger = "edit" | "disconnect";

export interface AutoSnapshotDecisionInput {
  index: readonly SnapshotSummary[];
  revision: number;
  liveElementCount: number;
  now: number;
  trigger?: AutoSnapshotTrigger;
}

/**
 * Auto-snapshot decision:
 * - revision must have changed since the latest snapshot of any kind;
 * - on edit: capture when there is no auto snapshot yet and the scene has at
 *   least one live element, or when `AUTO_SNAPSHOT_INTERVAL_MS` elapsed since
 *   the newest auto snapshot;
 * - on disconnect: capture whenever the revision changed.
 */
export const shouldCaptureAutoSnapshot = ({
  index,
  revision,
  liveElementCount,
  now,
  trigger = "edit",
}: AutoSnapshotDecisionInput): boolean => {
  const latest = getLatestSnapshot(index);
  const lastSnapshotRevision = latest ? latest.revision : 0;
  if (revision <= lastSnapshotRevision) {
    return false;
  }
  if (trigger === "disconnect") {
    return true;
  }
  let lastAutoAt: number | null = null;
  for (const snapshot of index) {
    if (snapshot.kind !== "auto") {
      continue;
    }
    if (lastAutoAt === null || snapshot.createdAt > lastAutoAt) {
      lastAutoAt = snapshot.createdAt;
    }
  }
  const firstCapture = lastAutoAt === null && liveElementCount > 0;
  const intervalElapsed =
    lastAutoAt !== null && now - lastAutoAt >= AUTO_SNAPSHOT_INTERVAL_MS;
  return firstCapture || intervalElapsed;
};

export const isAutoSnapshotQuiet = (
  lastAcceptedChangeAt: number | null | undefined,
  now: number
): boolean =>
  lastAcceptedChangeAt === null ||
  lastAcceptedChangeAt === undefined ||
  now - lastAcceptedChangeAt >= AUTO_SNAPSHOT_QUIET_MS;

export interface SettledAutoSnapshotDecisionInput {
  index: readonly SnapshotSummary[];
  revision: number;
  liveElementCount: number;
  lastAcceptedChangeAt: number | null | undefined;
  now: number;
}

/**
 * Settled-state auto-snapshot decision: the pending auto-snapshot rule must
 * hold for the current scene (first auto with live elements or interval
 * elapsed, and revision changed since the latest snapshot) AND edits must
 * have been quiet for at least AUTO_SNAPSHOT_QUIET_MS.
 */
export const shouldCaptureSettledAutoSnapshot = ({
  index,
  revision,
  liveElementCount,
  lastAcceptedChangeAt,
  now,
}: SettledAutoSnapshotDecisionInput): boolean =>
  isAutoSnapshotQuiet(lastAcceptedChangeAt, now) &&
  shouldCaptureAutoSnapshot({
    index,
    revision,
    liveElementCount,
    now,
    trigger: "edit",
  });

export interface CapturedSnapshotScene {
  persisted: PersistedScene;
  elementCount: number;
  bytes: number;
}

/**
 * Capture the live room state for snapshot storage: tombstones are stripped
 * and only inline files / R2 file refs referenced by live elements are kept.
 */
export const captureSnapshotScene = (
  scene: SceneSnapshot
): CapturedSnapshotScene => {
  const liveElements = scene.elements.filter((element) => !element.isDeleted);
  const referencedFileIds = collectLiveReferencedFileIds(scene.elements);
  const files: Record<string, SyncFile> = {};
  for (const [key, file] of Object.entries(scene.files ?? {})) {
    if (referencedFileIds.has(key) || referencedFileIds.has(file.id)) {
      files[key] = file;
    }
  }
  const fileRefs: Record<string, StoredFileRef> = {};
  for (const [key, ref] of Object.entries(scene.fileRefs ?? {})) {
    if (referencedFileIds.has(key) || referencedFileIds.has(ref.id)) {
      fileRefs[key] = ref;
    }
  }
  const persisted: PersistedScene = {
    version: PERSISTED_SCENE_VERSION,
    revision: scene.revision,
    elements: liveElements,
    files,
    fileRefs,
  };
  return {
    persisted,
    elementCount: liveElements.length,
    bytes: getUtf8ByteLength(JSON.stringify(persisted)),
  };
};

export interface CreateSnapshotSummaryInput {
  id: string;
  createdAt: number;
  kind: SnapshotKind;
  name?: string | null;
  createdBy?: string | null;
  revision: number;
  elementCount: number;
  bytes: number;
}

export const createSnapshotSummary = (
  input: CreateSnapshotSummaryInput
): SnapshotSummary => ({
  id: input.id,
  createdAt: input.createdAt,
  kind: input.kind,
  name: input.name ?? null,
  createdBy: input.createdBy ?? null,
  revision: input.revision,
  elementCount: input.elementCount,
  bytes: input.bytes,
});

export const generateRandomNonce = (): number =>
  Math.floor(Math.random() * 0x80000000);

/**
 * Build the restored scene from a snapshot:
 * - every snapshot element wins by version: `max(current, snapshot) + 1`,
 *   fresh random `versionNonce`, `updated = now`;
 * - live current elements absent from the snapshot become tombstones with
 *   bumped version/nonce/updated;
 * - existing tombstones are kept untouched;
 * - files/fileRefs are the union of current live-referenced entries and the
 *   snapshot's entries, with snapshot entries winning on id conflicts.
 */
export const buildRestoredScene = (
  current: SceneSnapshot,
  snapshotScene: SceneSnapshot,
  now: number,
  randomNonce: () => number = generateRandomNonce
): SceneSnapshot => {
  const currentById = new Map<string, SyncElement>();
  for (const element of current.elements) {
    currentById.set(element.id, element);
  }
  const snapshotIds = new Set<string>();
  const restoredElements: SyncElement[] = [];

  for (const snapshotElement of snapshotScene.elements) {
    snapshotIds.add(snapshotElement.id);
    const currentElement = currentById.get(snapshotElement.id);
    const currentVersion = currentElement ? currentElement.version : 0;
    restoredElements.push({
      ...snapshotElement,
      version: Math.max(currentVersion, snapshotElement.version) + 1,
      versionNonce: randomNonce(),
      updated: now,
    });
  }

  for (const currentElement of current.elements) {
    if (snapshotIds.has(currentElement.id)) {
      continue;
    }
    if (currentElement.isDeleted) {
      restoredElements.push(currentElement);
      continue;
    }
    restoredElements.push({
      ...currentElement,
      isDeleted: true,
      version: currentElement.version + 1,
      versionNonce: randomNonce(),
      updated: now,
    });
  }

  const snapshotIdsAcrossMaps = new Set<string>();
  for (const [key, file] of Object.entries(snapshotScene.files ?? {})) {
    snapshotIdsAcrossMaps.add(key);
    snapshotIdsAcrossMaps.add(file.id);
  }
  for (const [key, ref] of Object.entries(snapshotScene.fileRefs ?? {})) {
    snapshotIdsAcrossMaps.add(key);
    snapshotIdsAcrossMaps.add(ref.id);
  }
  const currentLiveReferencedIds = collectLiveReferencedFileIds(
    current.elements
  );

  const files: Record<string, SyncFile> = {};
  const fileRefs: Record<string, StoredFileRef> = {};
  for (const [key, file] of Object.entries(current.files ?? {})) {
    if (snapshotIdsAcrossMaps.has(key) || snapshotIdsAcrossMaps.has(file.id)) {
      continue;
    }
    if (
      !currentLiveReferencedIds.has(key) &&
      !currentLiveReferencedIds.has(file.id)
    ) {
      continue;
    }
    files[key] = file;
  }
  for (const [key, ref] of Object.entries(current.fileRefs ?? {})) {
    if (snapshotIdsAcrossMaps.has(key) || snapshotIdsAcrossMaps.has(ref.id)) {
      continue;
    }
    if (
      !currentLiveReferencedIds.has(key) &&
      !currentLiveReferencedIds.has(ref.id)
    ) {
      continue;
    }
    fileRefs[key] = ref;
  }
  for (const [key, file] of Object.entries(snapshotScene.files ?? {})) {
    files[key] = file;
  }
  for (const [key, ref] of Object.entries(snapshotScene.fileRefs ?? {})) {
    fileRefs[key] = ref;
  }

  return {
    revision: current.revision + 1,
    elements: restoredElements,
    files,
    fileRefs,
  };
};
