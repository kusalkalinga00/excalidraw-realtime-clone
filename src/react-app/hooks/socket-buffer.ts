import type {
  BufferEventType,
  ExcalidrawElementChange,
} from "../../types/event.schema";
import { VIEWPORT_MIN_SEND_INTERVAL_MS } from "../follow";

/** Minimum interval between pointer frames (~30 per second). */
export const POINTER_MIN_SEND_INTERVAL_MS = 33;

export type BufferedEvents = Record<string, BufferEventType>;

/**
 * Merge an outgoing elementChange into the pending buffer, combining elements
 * by id and unioning inline files + R2 fileRefs by id. Frames containing only
 * fileRefs are kept so a snapshot/upload completion can be announced without
 * resending element payloads.
 */
export const mergeElementChangeEvent = (
  existing: ExcalidrawElementChange | undefined,
  event: ExcalidrawElementChange
): ExcalidrawElementChange | null => {
  const byId = new Map<string, (typeof event.data)[number]>();
  if (existing) {
    for (const element of existing.data) {
      byId.set(element.id, element);
    }
  }
  for (const element of event.data) {
    byId.set(element.id, element);
  }

  const files: NonNullable<ExcalidrawElementChange["files"]> = {
    ...(existing?.files ?? {}),
    ...(event.files ?? {}),
  };
  const fileRefs: NonNullable<ExcalidrawElementChange["fileRefs"]> = {
    ...(existing?.fileRefs ?? {}),
    ...(event.fileRefs ?? {}),
  };
  const hasFiles = Object.keys(files).length > 0;
  const hasFileRefs = Object.keys(fileRefs).length > 0;
  const data = Array.from(byId.values());

  if (data.length === 0 && !hasFiles && !hasFileRefs) {
    return null;
  }

  return {
    type: "elementChange",
    data,
    ...(hasFiles ? { files } : {}),
    ...(hasFileRefs ? { fileRefs } : {}),
  };
};

/** Buffer one outgoing event; ephemeral frames overwrite latest per key. */
export const bufferOutgoingEvent = (
  buffered: BufferedEvents,
  event: BufferEventType
): void => {
  if (event.type === "pointer") {
    buffered[`pointer:${event.data.userId}`] = event;
    return;
  }

  if (event.type === "viewport") {
    buffered[`viewport:${event.data.userId}`] = event;
    return;
  }

  if (event.type === "follow") {
    buffered[
      `follow:${event.data.userId}:${event.data.targetUserId}`
    ] = event;
    return;
  }

  if (event.type === "presentation") {
    buffered[`presentation:${event.data.userId}`] = event;
    return;
  }

  const existing = buffered["elementChange"];
  const existingChange =
    existing && existing.type === "elementChange" ? existing : undefined;
  const merged = mergeElementChangeEvent(existingChange, event);
  if (merged) {
    buffered["elementChange"] = merged;
  }
};

export interface BufferedFlushResult {
  ready: Array<{ key: string; event: BufferEventType }>;
  remaining: BufferedEvents;
}

/**
 * Split buffered events into those ready to send now and those that must stay
 * buffered. Pointer and presentation frames are throttled to at most one per
 * user per interval; viewport frames are limited to <=10/s. The latest
 * position/bounds/slide stays buffered and is sent on a later tick (trailing).
 */
export const collectFlushableBufferedEvents = (
  buffered: BufferedEvents,
  now: number,
  lastPointerSentAt: ReadonlyMap<string, number>,
  minPointerIntervalMs: number = POINTER_MIN_SEND_INTERVAL_MS
): BufferedFlushResult => {
  const ready: BufferedFlushResult["ready"] = [];
  const remaining: BufferedEvents = {};
  for (const key of Object.keys(buffered)) {
    const event = buffered[key];
    if (key.startsWith("pointer:") || key.startsWith("presentation:")) {
      const last = lastPointerSentAt.get(key);
      if (last !== undefined && now - last < minPointerIntervalMs) {
        remaining[key] = event;
        continue;
      }
      ready.push({ key, event });
      continue;
    }
    if (key.startsWith("viewport:")) {
      const last = lastPointerSentAt.get(key);
      if (last !== undefined && now - last < VIEWPORT_MIN_SEND_INTERVAL_MS) {
        remaining[key] = event;
        continue;
      }
      ready.push({ key, event });
      continue;
    }
    ready.push({ key, event });
  }
  return { ready, remaining };
};
