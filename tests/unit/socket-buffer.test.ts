import { describe, expect, test } from "bun:test";
import {
  POINTER_MIN_SEND_INTERVAL_MS,
  bufferOutgoingEvent,
  collectFlushableBufferedEvents,
  mergeElementChangeEvent,
  type BufferedEvents,
} from "../../src/react-app/hooks/socket-buffer";
import { VIEWPORT_MIN_SEND_INTERVAL_MS } from "../../src/react-app/follow";
import type {
  ExcalidrawElementChange,
  FollowEvent,
  PointerEvent,
  PresentationEvent,
  ViewportEvent,
} from "../../src/types/event.schema";

const element = (id: string, version = 1) => ({
  id,
  type: "rectangle",
  version,
  versionNonce: 1,
  isDeleted: false,
});

const pointer = (userId: string, x: number, y = 0): PointerEvent => ({
  type: "pointer",
  data: { userId, x, y },
});

const viewport = (
  userId: string,
  bounds: [number, number, number, number]
): ViewportEvent => ({
  type: "viewport",
  data: { userId, bounds },
});

const follow = (
  userId: string,
  targetUserId: string,
  action: "follow" | "unfollow"
): FollowEvent => ({
  type: "follow",
  data: { userId, targetUserId, action },
});

describe("outgoing elementChange buffering", () => {
  test("merges elements by id and unions files and fileRefs by id", () => {
    const fileA = {
      id: "f-a",
      mimeType: "image/png",
      dataURL: "data:image/png;base64,AA",
      created: 1,
    };
    const fileB = { ...fileA, id: "f-b" };
    const refA = {
      id: "r-a",
      mimeType: "image/png",
      created: 2,
      size: 10,
      storage: "r2" as const,
    };
    const refB = { ...refA, id: "r-b", size: 20 };
    const existing: ExcalidrawElementChange = {
      type: "elementChange",
      data: [element("e1", 1), element("e2", 2)],
      files: { "f-a": fileA },
      fileRefs: { "r-a": refA },
    };
    const incoming: ExcalidrawElementChange = {
      type: "elementChange",
      data: [element("e1", 3), element("e3", 1)],
      files: { "f-b": fileB },
      fileRefs: { "r-b": refB },
    };
    const merged = mergeElementChangeEvent(existing, incoming);
    expect(merged?.data.map((item) => `${item.id}@${item.version}`)).toEqual([
      "e1@3",
      "e2@2",
      "e3@1",
    ]);
    expect(Object.keys(merged?.files ?? {}).sort()).toEqual(["f-a", "f-b"]);
    expect(Object.keys(merged?.fileRefs ?? {}).sort()).toEqual(["r-a", "r-b"]);
    expect(merged?.fileRefs?.["r-b"].size).toBe(20);
  });

  test("accepts frames containing only fileRefs or only files/files refs", () => {
    const ref = {
      id: "r-only",
      mimeType: "image/png",
      created: 5,
      size: 12,
      storage: "r2" as const,
    };
    const buffered: BufferedEvents = {};
    bufferOutgoingEvent(buffered, {
      type: "elementChange",
      data: [],
      fileRefs: { "r-only": ref },
    });
    expect(buffered.elementChange).toEqual({
      type: "elementChange",
      data: [],
      fileRefs: { "r-only": ref },
    });

    bufferOutgoingEvent(buffered, {
      type: "elementChange",
      data: [],
      fileRefs: { "r-only": ref },
    });
    expect(buffered.elementChange).toEqual({
      type: "elementChange",
      data: [],
      fileRefs: { "r-only": ref },
    });

    const empty: BufferedEvents = {};
    bufferOutgoingEvent(empty, { type: "elementChange", data: [] });
    expect(empty).toEqual({});
  });

  test("keeps latest pointer per user and overwrites scene buffer", () => {
    const buffered: BufferedEvents = {};
    bufferOutgoingEvent(buffered, pointer("user-1", 1));
    bufferOutgoingEvent(buffered, pointer("user-2", 2));
    bufferOutgoingEvent(buffered, pointer("user-1", 3));
    expect(Object.keys(buffered).sort()).toEqual([
      "pointer:user-1",
      "pointer:user-2",
    ]);
    expect(buffered["pointer:user-1"]).toMatchObject({ data: { x: 3 } });
  });
});

describe("buffered flush and pointer throttling", () => {
  test("throttles pointer frames to <=30/s and keeps the trailing position", () => {
    const buffered: BufferedEvents = {
      "pointer:u1": pointer("u1", 10),
      elementChange: { type: "elementChange", data: [element("e1")] },
    };
    const lastSent = new Map<string, number>();
    const first = collectFlushableBufferedEvents(buffered, 1000, lastSent);
    expect(first.ready.map((item) => item.key).sort()).toEqual([
      "elementChange",
      "pointer:u1",
    ]);
    expect(first.remaining).toEqual({});
    lastSent.set("pointer:u1", 1000);

    buffered["pointer:u1"] = pointer("u1", 20);
    delete buffered.elementChange;
    const early = collectFlushableBufferedEvents(
      buffered,
      1000 + POINTER_MIN_SEND_INTERVAL_MS - 1,
      lastSent
    );
    expect(early.ready).toEqual([]);
    expect(early.remaining["pointer:u1"]).toMatchObject({ data: { x: 20 } });

    // Once the interval passes the trailing position is flushed.
    const later = collectFlushableBufferedEvents(
      buffered,
      1000 + POINTER_MIN_SEND_INTERVAL_MS,
      lastSent
    );
    expect(later.ready).toHaveLength(1);
    expect(later.ready[0].event).toMatchObject({ data: { x: 20 } });
    expect(later.remaining).toEqual({});

    // Repeated updates over one second flush at most ~30 frames.
    let sentCount = 0;
    const map = new Map<string, number>();
    let clock = 0;
    let scratch: BufferedEvents = {};
    for (let tick = 0; tick < 100; tick += 1) {
      bufferOutgoingEvent(scratch, pointer("u1", tick));
      const result = collectFlushableBufferedEvents(scratch, clock, map);
      for (const item of result.ready) {
        sentCount += 1;
        expect(item.key).toBe("pointer:u1");
        map.set("pointer:u1", clock);
      }
      scratch = result.remaining;
      clock += 10;
    }
    expect(sentCount).toBeLessThanOrEqual(30);
    expect(sentCount).toBeGreaterThanOrEqual(20);
  });

  test("flushes non-pointer frames immediately regardless of pointer timing", () => {
    const buffered: BufferedEvents = {
      elementChange: {
        type: "elementChange",
        data: [element("e1")],
        fileRefs: {
          r1: {
            id: "r1",
            mimeType: "image/png",
            created: 1,
            size: 3,
            storage: "r2",
          },
        },
      },
    };
    const result = collectFlushableBufferedEvents(
      buffered,
      500,
      new Map([["pointer:u1", 499]])
    );
    expect(result.ready).toHaveLength(1);
    expect(result.ready[0].event.type).toBe("elementChange");
    expect(result.remaining).toEqual({});
  });
});

describe("outgoing viewport and follow buffering", () => {
  test("coalesces viewport frames to the latest per user", () => {
    const buffered: BufferedEvents = {};
    bufferOutgoingEvent(buffered, viewport("u1", [0, 0, 100, 100]));
    bufferOutgoingEvent(buffered, viewport("u2", [10, 10, 20, 20]));
    bufferOutgoingEvent(buffered, viewport("u1", [5, 6, 15, 16]));
    expect(Object.keys(buffered).sort()).toEqual([
      "viewport:u1",
      "viewport:u2",
    ]);
    expect(buffered["viewport:u1"]).toEqual({
      type: "viewport",
      data: { userId: "u1", bounds: [5, 6, 15, 16] },
    });
    expect(buffered["viewport:u2"]).toEqual({
      type: "viewport",
      data: { userId: "u2", bounds: [10, 10, 20, 20] },
    });
  });

  test("viewport frames flush on the next tick and remain independent of pointer throttling", () => {
    const buffered: BufferedEvents = {
      "pointer:u1": pointer("u1", 1),
      "viewport:u1": viewport("u1", [0, 0, 100, 100]),
    };
    const lastSent = new Map([["pointer:u1", 1000]]);
    const result = collectFlushableBufferedEvents(buffered, 1001, lastSent);
    expect(result.ready.map((item) => item.key)).toEqual(["viewport:u1"]);
    expect(result.remaining["pointer:u1"]).toBeDefined();
  });

  test("throttles viewport frames to <=10/s with trailing latest bounds", () => {
    const buffered: BufferedEvents = {
      "viewport:u1": viewport("u1", [0, 0, 100, 100]),
    };
    const lastSent = new Map<string, number>();
    const first = collectFlushableBufferedEvents(buffered, 1000, lastSent);
    expect(first.ready.map((item) => item.key)).toEqual(["viewport:u1"]);
    lastSent.set("viewport:u1", 1000);

    buffered["viewport:u1"] = viewport("u1", [1, 1, 101, 101]);
    const early = collectFlushableBufferedEvents(
      buffered,
      1000 + VIEWPORT_MIN_SEND_INTERVAL_MS - 1,
      lastSent
    );
    expect(early.ready).toEqual([]);
    expect(early.remaining["viewport:u1"]).toEqual({
      type: "viewport",
      data: { userId: "u1", bounds: [1, 1, 101, 101] },
    });

    const later = collectFlushableBufferedEvents(
      buffered,
      1000 + VIEWPORT_MIN_SEND_INTERVAL_MS,
      lastSent
    );
    expect(later.ready.map((item) => item.key)).toEqual(["viewport:u1"]);
    expect(later.remaining).toEqual({});
  });

  test("buffers follow frames by actor and target without merging scenes", () => {
    const buffered: BufferedEvents = {};
    bufferOutgoingEvent(buffered, follow("u1", "u2", "follow"));
    bufferOutgoingEvent(buffered, follow("u1", "u3", "follow"));
    bufferOutgoingEvent(buffered, follow("u1", "u2", "unfollow"));
    expect(Object.keys(buffered).sort()).toEqual([
      "follow:u1:u2",
      "follow:u1:u3",
    ]);
    expect(buffered["follow:u1:u2"]).toEqual({
      type: "follow",
      data: { userId: "u1", targetUserId: "u2", action: "unfollow" },
    });
    expect(buffered.elementChange).toBeUndefined();
  });
});

describe("presentation buffering and throttling", () => {
  const presentation = (
    userId: string,
    action: "start" | "slide" | "stop",
    slideIndex: number,
    slideId: string | null = "frame-1"
  ): PresentationEvent => ({
    type: "presentation",
    data: {
      userId,
      action,
      slideId,
      slideIndex,
      slideCount: 3,
    },
  });

  test("keeps the latest presentation frame per user", () => {
    const buffered: BufferedEvents = {};
    bufferOutgoingEvent(buffered, presentation("u1", "start", 0));
    bufferOutgoingEvent(buffered, presentation("u1", "slide", 1, "frame-2"));
    bufferOutgoingEvent(buffered, presentation("u2", "start", 0));
    expect(Object.keys(buffered).sort()).toEqual([
      "presentation:u1",
      "presentation:u2",
    ]);
    expect(buffered["presentation:u1"]).toMatchObject({
      data: { action: "slide", slideIndex: 1, slideId: "frame-2" },
    });
  });

  test("throttles presentation frames like pointer frames with trailing slide", () => {
    const buffered: BufferedEvents = {
      "presentation:u1": presentation("u1", "slide", 2, "frame-3"),
    };
    const lastSent = new Map<string, number>([["presentation:u1", 1000]]);
    const early = collectFlushableBufferedEvents(buffered, 1010, lastSent);
    expect(early.ready).toEqual([]);
    expect(early.remaining["presentation:u1"]).toMatchObject({
      data: { slideIndex: 2 },
    });

    const due = collectFlushableBufferedEvents(
      early.remaining,
      1000 + POINTER_MIN_SEND_INTERVAL_MS,
      lastSent
    );
    expect(due.remaining).toEqual({});
    expect(due.ready.map((item) => item.key)).toEqual(["presentation:u1"]);
    expect(due.ready[0]?.event).toMatchObject({
      data: { action: "slide", slideIndex: 2 },
    });
  });
});
