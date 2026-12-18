import type { SyncElement, SyncFile } from "./event.schema";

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

export interface SceneSnapshot {
  revision: number;
  elements: SyncElement[];
  files: Record<string, SyncFile>;
}

export interface MergeSceneResult {
  snapshot: SceneSnapshot;
  changed: boolean;
}

/**
 * Merge an incoming (possibly partial/stale) element+files payload into the
 * canonical room snapshot.
 *
 * - Elements are merged per `id` using the Excalidraw conflict rule.
 * - Tombstones (`isDeleted: true`) are regular elements and are preserved.
 * - Elements missing from the incoming payload are kept.
 * - Files are merged per `id`; existing files are kept unless the incoming
 *   file has a strictly higher `version`.
 * - `revision` only increments when the canonical state actually changed.
 */
export const mergeScene = (
  current: SceneSnapshot,
  incomingElements: readonly SyncElement[],
  incomingFiles?: Record<string, SyncFile>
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

  let nextFiles = current.files;
  let filesCloned = false;
  if (incomingFiles) {
    for (const incomingFile of Object.values(incomingFiles)) {
      const existingFile = nextFiles[incomingFile.id];
      const incomingVersion = incomingFile.version ?? 0;
      const shouldAccept = !existingFile
        ? true
        : incomingVersion > (existingFile.version ?? 0);

      if (!shouldAccept) {
        continue;
      }
      if (!filesCloned) {
        nextFiles = { ...current.files };
        filesCloned = true;
      }
      nextFiles[incomingFile.id] = incomingFile;
      changed = true;
    }
  }

  if (!changed) {
    return { snapshot: current, changed: false };
  }

  return {
    changed: true,
    snapshot: {
      revision: current.revision + 1,
      elements: nextElements,
      files: nextFiles,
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
