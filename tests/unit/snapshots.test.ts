import { describe, expect, test } from "bun:test";
import {
  AUTO_SNAPSHOT_INTERVAL_MS,
  AUTO_SNAPSHOT_QUIET_MS,
  MAX_AUTO_SNAPSHOTS,
  MAX_MANUAL_SNAPSHOTS,
  MAX_SNAPSHOT_NAME_LENGTH,
  ServerMessageSchema,
  SnapshotKindSchema,
  SnapshotSummarySchema,
  SnapshotsMessageSchema,
  WS_ERROR_CODES,
  getUtf8ByteLength,
  type SnapshotSummary,
} from "../../src/types/event.schema";
import {
  buildRestoredScene,
  captureSnapshotScene,
  countAutoPoolSnapshots,
  countManualSnapshots,
  createSnapshotSummary,
  generateSnapshotId,
  getLatestSnapshot,
  isAutoSnapshotQuiet,
  isValidSnapshotId,
  loadSnapshotIndexFromStorage,
  pruneSnapshotIndex,
  sanitizeSnapshotIndex,
  shouldCaptureAutoSnapshot,
  shouldCaptureSettledAutoSnapshot,
  snapshotSceneStorageKey,
  validateSnapshotCreateBody,
  validateSnapshotName,
  validateSnapshotRenameBody,
  validateSnapshotRestoreBody,
} from "../../src/worker/snapshots";
import {
  elementWins,
  type SceneSnapshot,
} from "../../src/types/scene";
import type {
  StoredFileRef,
  SyncElement,
  SyncFile,
} from "../../src/types/event.schema";

const baseElement = (
  id: string,
  overrides: Partial<SyncElement> = {}
): SyncElement => ({
  id,
  type: "rectangle",
  version: 1,
  versionNonce: 100,
  isDeleted: false,
  x: 0,
  y: 0,
  ...overrides,
});

const imageElement = (
  id: string,
  fileId: string,
  overrides: Partial<SyncElement> = {}
): SyncElement =>
  baseElement(id, {
    type: "image",
    fileId,
    ...overrides,
  });

const makeFile = (id: string, version = 1): SyncFile => ({
  id,
  mimeType: "image/png",
  dataURL: `data:image/png;base64,${id}`,
  created: 1700000000000,
  version,
});

const makeFileRef = (id: string, version = 1): StoredFileRef => ({
  id,
  mimeType: "image/png",
  created: 1700000000000,
  version,
  size: 100,
  storage: "r2",
});

const summary = (
  id: string,
  createdAt: number,
  kind: SnapshotSummary["kind"],
  revision = 1
): SnapshotSummary => ({
  id,
  createdAt,
  kind,
  name: null,
  createdBy: null,
  revision,
  elementCount: 1,
  bytes: 100,
});

const emptyScene = (): SceneSnapshot => ({
  revision: 0,
  elements: [],
  files: {},
  fileRefs: {},
});

describe("snapshot schema additions", () => {
  test("exports the snapshot limits and error codes", () => {
    expect(MAX_AUTO_SNAPSHOTS).toBe(50);
    expect(MAX_MANUAL_SNAPSHOTS).toBe(50);
    expect(AUTO_SNAPSHOT_INTERVAL_MS).toBe(10 * 60 * 1000);
    expect(AUTO_SNAPSHOT_QUIET_MS).toBe(3_000);
    expect(MAX_SNAPSHOT_NAME_LENGTH).toBe(80);
    expect(WS_ERROR_CODES).toContain("SNAPSHOT_NOT_FOUND");
    expect(WS_ERROR_CODES).toContain("SNAPSHOT_LIMIT");
    expect(WS_ERROR_CODES).toContain("INVALID_SNAPSHOT_ID");
    expect(WS_ERROR_CODES).toContain("SCENE_TOO_LARGE");
    expect(WS_ERROR_CODES).toContain("INVALID_TOKEN");
    expect(WS_ERROR_CODES).toContain("RATE_LIMITED");
  });

  test("parses snapshot summary kinds and shapes", () => {
    expect(SnapshotKindSchema.parse("auto")).toBe("auto");
    expect(SnapshotKindSchema.parse("manual")).toBe("manual");
    expect(SnapshotKindSchema.parse("pre-restore")).toBe("pre-restore");
    expect(SnapshotKindSchema.safeParse("snapshot").success).toBe(false);

    const valid = summary("abc-12345678", 10, "manual");
    expect(SnapshotSummarySchema.parse(valid)).toEqual(valid);
    expect(
      SnapshotSummarySchema.parse({
        ...valid,
        name: "a".repeat(MAX_SNAPSHOT_NAME_LENGTH),
        createdBy: "Alice",
      }).createdBy
    ).toBe("Alice");
    expect(SnapshotSummarySchema.safeParse({ ...valid, name: null }).success).toBe(
      true
    );

    for (const invalid of [
      { ...valid, id: "" },
      { ...valid, id: "x".repeat(65) },
      { ...valid, createdAt: "now" },
      { ...valid, kind: "other" },
      { ...valid, name: "a".repeat(MAX_SNAPSHOT_NAME_LENGTH + 1) },
      { ...valid, createdBy: "a".repeat(65) },
      { ...valid, revision: -1 },
      { ...valid, revision: 1.5 },
      { ...valid, elementCount: -1 },
      { ...valid, bytes: 1.2 },
      { ...valid, name: undefined },
    ]) {
      expect(SnapshotSummarySchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("parses snapshots broadcast messages and includes them in ServerMessageSchema", () => {
    for (const reason of ["created", "renamed", "deleted", "restored"] as const) {
      const message = {
        type: "snapshots",
        reason,
        snapshotId: "abc-12345678",
        by: reason === "restored" ? "Alice" : null,
      };
      expect(SnapshotsMessageSchema.parse(message)).toEqual(message);
      expect(ServerMessageSchema.parse(message)).toEqual(message);
    }
    expect(
      SnapshotsMessageSchema.safeParse({
        type: "snapshots",
        reason: "created",
        snapshotId: "x",
        by: "x".repeat(65),
      }).success
    ).toBe(false);
    expect(
      ServerMessageSchema.safeParse({
        type: "snapshots",
        reason: "bogus",
        snapshotId: "x",
        by: null,
      }).success
    ).toBe(false);
  });

});

describe("snapshot id generation", () => {
  test("formats ids as base36 timestamp plus 8 random base36 chars", () => {
    const id = generateSnapshotId(1_700_000_000_000, "abc12345");
    expect(id).toBe(`${(1_700_000_000_000).toString(36)}-abc12345`);
    expect(isValidSnapshotId(id)).toBe(true);

    const first = generateSnapshotId();
    const second = generateSnapshotId();
    expect(isValidSnapshotId(first)).toBe(true);
    expect(isValidSnapshotId(second)).toBe(true);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[0-9a-z]+-[0-9a-z]{8}$/);
  });

  test("rejects malformed snapshot ids", () => {
    for (const bad of [
      "",
      "abc",
      "abc-1234567",
      "abc-123456789",
      "ABC-12345678",
      "abc-1234!678",
      "abc_12345678",
      "a".repeat(56) + "-12345678",
      null,
      123,
      undefined,
    ]) {
      expect(isValidSnapshotId(bad)).toBe(false);
    }
    expect(snapshotSceneStorageKey("abc-12345678")).toBe(
      "snapshot:abc-12345678"
    );
  });
});

describe("snapshot index sanitize and prune", () => {
  test("sanitizes invalid entries, dedupes ids, and sorts newest first", () => {
    const a = summary("a-11111111", 10, "auto");
    const b = summary("b-22222222", 30, "manual");
    const c = summary("c-33333333", 20, "pre-restore");
    const sanitized = sanitizeSnapshotIndex([
      a,
      { bad: true },
      b,
      { ...c, kind: "bogus" },
      c,
      a,
      null,
    ]);
    expect(sanitized.map((item) => item.id)).toEqual([b.id, c.id, a.id]);
    expect(sanitizeSnapshotIndex(null)).toEqual([]);
    expect(sanitizeSnapshotIndex({})).toEqual([]);
    expect(sanitizeSnapshotIndex("snapshots")).toEqual([]);
  });

  test("loads and sanitizes the index from the snapshots key", async () => {
    const requested: string[] = [];
    const stored = [summary("a-11111111", 10, "auto")];
    const storage = {
      get: async <T,>(key: string) => {
        requested.push(key);
        return (key === "snapshots" ? stored : undefined) as T | undefined;
      },
    };
    expect(await loadSnapshotIndexFromStorage(storage)).toEqual(stored);
    expect(requested).toEqual(["snapshots"]);
  });

  test("prunes the oldest auto/pre-restore pool entries first", () => {
    const entries: SnapshotSummary[] = [];
    for (let index = 0; index < 55; index += 1) {
      const kind = index % 2 === 0 ? "auto" : "pre-restore";
      entries.push(
        summary(`${kind}-${index}`, 1000 + index, kind as SnapshotSummary["kind"])
      );
    }
    entries.push(summary("manual-new", 2000, "manual"));
    const result = pruneSnapshotIndex(entries);
    expect(countAutoPoolSnapshots(result.index)).toBe(MAX_AUTO_SNAPSHOTS);
    expect(countManualSnapshots(result.index)).toBe(1);
    expect(result.removed).toHaveLength(5);
    const removedCreatedAts = result.removed
      .map((item) => item.createdAt)
      .sort((x, y) => x - y);
    expect(removedCreatedAts).toEqual([1000, 1001, 1002, 1003, 1004]);
    expect(result.index.map((item) => item.createdAt)).toEqual(
      [...result.index.map((item) => item.createdAt)].sort((x, y) => y - x)
    );
  });

  test("prunes excess manual snapshots and keeps the newest ones", () => {
    const entries = Array.from({ length: MAX_MANUAL_SNAPSHOTS + 3 }, (_, i) =>
      summary(`manual-${i}`, 100 + i, "manual")
    );
    const result = pruneSnapshotIndex(entries);
    expect(result.index).toHaveLength(MAX_MANUAL_SNAPSHOTS);
    expect(result.removed.map((item) => item.createdAt).sort((x, y) => x - y)).toEqual(
      [100, 101, 102]
    );
    expect(result.index.some((item) => item.id === "manual-0")).toBe(false);
    expect(result.index.some((item) => item.id === "manual-52")).toBe(true);
  });

  test("getLatestSnapshot picks the newest createdAt", () => {
    expect(getLatestSnapshot([])).toBeNull();
    const old = summary("old-11111111", 10, "auto", 2);
    const recent = summary("new-22222222", 20, "manual", 3);
    expect(getLatestSnapshot([old, recent])?.id).toBe(recent.id);
  });
});

describe("shouldCaptureAutoSnapshot decision matrix", () => {
  const now = 1_000_000_000;

  test("captures the first auto snapshot after an edit with live elements", () => {
    expect(
      shouldCaptureAutoSnapshot({
        index: [],
        revision: 1,
        liveElementCount: 1,
        now,
      })
    ).toBe(true);
    expect(
      shouldCaptureAutoSnapshot({
        index: [],
        revision: 1,
        liveElementCount: 0,
        now,
      })
    ).toBe(false);
    expect(
      shouldCaptureAutoSnapshot({
        index: [],
        revision: 0,
        liveElementCount: 1,
        now,
      })
    ).toBe(false);
  });

  test("does not capture when revision is unchanged since any snapshot", () => {
    const index = [summary("manual-a", now - 1000, "manual", 4)];
    expect(
      shouldCaptureAutoSnapshot({
        index,
        revision: 4,
        liveElementCount: 2,
        now,
      })
    ).toBe(false);
    expect(
      shouldCaptureAutoSnapshot({
        index,
        revision: 3,
        liveElementCount: 2,
        now,
      })
    ).toBe(false);
    expect(
      shouldCaptureAutoSnapshot({
        index,
        revision: 5,
        liveElementCount: 2,
        now,
      })
    ).toBe(true);
  });

  test("captures on interval elapsed since the newest auto snapshot", () => {
    const auto = summary("auto-a", now - AUTO_SNAPSHOT_INTERVAL_MS, "auto", 2);
    expect(
      shouldCaptureAutoSnapshot({
        index: [auto],
        revision: 3,
        liveElementCount: 0,
        now,
      })
    ).toBe(true);
    expect(
      shouldCaptureAutoSnapshot({
        index: [
          summary("auto-a", now - AUTO_SNAPSHOT_INTERVAL_MS + 1, "auto", 2),
        ],
        revision: 3,
        liveElementCount: 5,
        now,
      })
    ).toBe(false);
  });

  test("pre-restore does not count as an existing auto snapshot for first capture", () => {
    const preRestore = summary("pre-a", now - 1000, "pre-restore", 2);
    expect(
      shouldCaptureAutoSnapshot({
        index: [preRestore],
        revision: 3,
        liveElementCount: 1,
        now,
      })
    ).toBe(true);
  });

  test("disconnect trigger captures whenever the revision changed", () => {
    const index = [summary("auto-a", now, "auto", 2)];
    expect(
      shouldCaptureAutoSnapshot({
        index,
        revision: 3,
        liveElementCount: 0,
        now,
        trigger: "disconnect",
      })
    ).toBe(true);
    expect(
      shouldCaptureAutoSnapshot({
        index,
        revision: 2,
        liveElementCount: 3,
        now,
        trigger: "disconnect",
      })
    ).toBe(false);
    expect(
      shouldCaptureAutoSnapshot({
        index: [],
        revision: 1,
        liveElementCount: 0,
        now,
        trigger: "disconnect",
      })
    ).toBe(true);
    expect(
      shouldCaptureAutoSnapshot({
        index: [],
        revision: 0,
        liveElementCount: 1,
        now,
        trigger: "disconnect",
      })
    ).toBe(false);
  });
});

describe("settled auto-snapshot decision", () => {
  const now = 1_000_000_000;

  test("quiet period elapses after AUTO_SNAPSHOT_QUIET_MS or with no accepted change yet", () => {
    expect(isAutoSnapshotQuiet(null, now)).toBe(true);
    expect(isAutoSnapshotQuiet(undefined, now)).toBe(true);
    expect(isAutoSnapshotQuiet(now - AUTO_SNAPSHOT_QUIET_MS, now)).toBe(true);
    expect(isAutoSnapshotQuiet(now - AUTO_SNAPSHOT_QUIET_MS - 1, now)).toBe(
      true
    );
    expect(isAutoSnapshotQuiet(now - AUTO_SNAPSHOT_QUIET_MS + 1, now)).toBe(
      false
    );
    expect(isAutoSnapshotQuiet(now, now)).toBe(false);
    expect(isAutoSnapshotQuiet(now + 10, now)).toBe(false);
  });

  test("waits for quiet even when the first auto snapshot is pending", () => {
    expect(
      shouldCaptureSettledAutoSnapshot({
        index: [],
        revision: 1,
        liveElementCount: 1,
        lastAcceptedChangeAt: now - 100,
        now,
      })
    ).toBe(false);
    expect(
      shouldCaptureSettledAutoSnapshot({
        index: [],
        revision: 1,
        liveElementCount: 1,
        lastAcceptedChangeAt: now - AUTO_SNAPSHOT_QUIET_MS,
        now,
      })
    ).toBe(true);
  });

  test("captures a pending settled scene with no prior accepted change timestamp", () => {
    expect(
      shouldCaptureSettledAutoSnapshot({
        index: [],
        revision: 1,
        liveElementCount: 1,
        lastAcceptedChangeAt: null,
        now,
      })
    ).toBe(true);
    expect(
      shouldCaptureSettledAutoSnapshot({
        index: [],
        revision: 1,
        liveElementCount: 0,
        lastAcceptedChangeAt: null,
        now,
      })
    ).toBe(false);
    expect(
      shouldCaptureSettledAutoSnapshot({
        index: [],
        revision: 0,
        liveElementCount: 1,
        lastAcceptedChangeAt: null,
        now,
      })
    ).toBe(false);
  });

  test("requires a revision change since the latest snapshot and an elapsed interval for later captures", () => {
    const recentAuto = summary("auto-recent", now - 1000, "auto", 2);
    expect(
      shouldCaptureSettledAutoSnapshot({
        index: [recentAuto],
        revision: 3,
        liveElementCount: 2,
        lastAcceptedChangeAt: now - AUTO_SNAPSHOT_QUIET_MS,
        now,
      })
    ).toBe(false);

    const oldAuto = summary(
      "auto-old",
      now - AUTO_SNAPSHOT_INTERVAL_MS,
      "auto",
      2
    );
    expect(
      shouldCaptureSettledAutoSnapshot({
        index: [oldAuto],
        revision: 3,
        liveElementCount: 2,
        lastAcceptedChangeAt: now - AUTO_SNAPSHOT_QUIET_MS,
        now,
      })
    ).toBe(true);
    expect(
      shouldCaptureSettledAutoSnapshot({
        index: [oldAuto],
        revision: 2,
        liveElementCount: 2,
        lastAcceptedChangeAt: now - AUTO_SNAPSHOT_QUIET_MS,
        now,
      })
    ).toBe(false);
    expect(
      shouldCaptureSettledAutoSnapshot({
        index: [summary("manual", now - 1000, "manual", 2)],
        revision: 3,
        liveElementCount: 1,
        lastAcceptedChangeAt: now - AUTO_SNAPSHOT_QUIET_MS + 1,
        now,
      })
    ).toBe(false);
  });
});

describe("captureSnapshotScene", () => {
  test("strips tombstones and unreferenced files and file refs", () => {
    const scene: SceneSnapshot = {
      revision: 7,
      elements: [
        baseElement("live-rect"),
        imageElement("live-image", "img-live"),
        imageElement("deleted-image", "img-dead", { isDeleted: true, version: 4 }),
        baseElement("tomb", { isDeleted: true }),
      ],
      files: {
        "img-live": makeFile("img-live"),
        "img-dead": makeFile("img-dead"),
        "img-orphan": makeFile("img-orphan"),
      },
      fileRefs: {
        "ref-live": makeFileRef("ref-live"),
        "ref-dead": makeFileRef("ref-dead"),
      },
    };
    // Make the live inline image reference the inline file and add an element
    // referencing the live R2 ref as well.
    scene.elements.push(imageElement("live-ref-image", "ref-live"));

    const captured = captureSnapshotScene(scene);
    expect(captured.elementCount).toBe(3);
    expect(captured.persisted.version).toBe(1);
    expect(captured.persisted.revision).toBe(7);
    expect(captured.persisted.elements.map((el) => el.id)).toEqual([
      "live-rect",
      "live-image",
      "live-ref-image",
    ]);
    expect(Object.keys(captured.persisted.files)).toEqual(["img-live"]);
    expect(Object.keys(captured.persisted.fileRefs)).toEqual(["ref-live"]);
    expect(captured.bytes).toBe(
      getUtf8ByteLength(JSON.stringify(captured.persisted))
    );
  });

  test("captures an empty scene without errors", () => {
    const captured = captureSnapshotScene({
      ...emptyScene(),
      elements: [baseElement("tomb", { isDeleted: true })],
      files: { orphan: makeFile("orphan") },
    });
    expect(captured.elementCount).toBe(0);
    expect(captured.persisted.elements).toEqual([]);
    expect(captured.persisted.files).toEqual({});
    expect(captured.persisted.fileRefs).toEqual({});
  });
});

describe("buildRestoredScene", () => {
  test("bumps versions above both current and snapshot, tombstones extras, and unions files", () => {
    let nonce = 500;
    const nextNonce = () => {
      nonce += 1;
      return nonce;
    };
    const current: SceneSnapshot = {
      revision: 10,
      elements: [
        baseElement("shared", { version: 5, x: 1, versionNonce: 1 }),
        imageElement("extra-live", "file-current-live", {
          version: 2,
          versionNonce: 2,
        }),
        baseElement("tomb", {
          version: 3,
          isDeleted: true,
          versionNonce: 3,
        }),
      ],
      files: {
        "file-current-live": makeFile("file-current-live", 1),
        "file-shared": makeFile("file-shared", 1),
        "file-dead": makeFile("file-dead", 1),
      },
      fileRefs: {
        "ref-current-live": makeFileRef("ref-current-live", 1),
        "ref-shared": makeFileRef("ref-shared", 1),
      },
    };
    // Add a live element referencing the current R2 ref so it is kept.
    current.elements.push(
      imageElement("extra-ref-image", "ref-current-live", { version: 1 })
    );

    const snapshotScene: SceneSnapshot = {
      revision: 4,
      elements: [
        baseElement("shared", { version: 3, x: 99, versionNonce: 4 }),
        imageElement("snapshot-new", "file-snapshot", {
          version: 7,
          versionNonce: 5,
        }),
        imageElement("snapshot-ref-image", "ref-shared", { version: 1 }),
      ],
      files: {
        "file-shared": makeFile("file-shared", 9),
        "file-snapshot": makeFile("file-snapshot", 2),
      },
      fileRefs: {
        "ref-shared": makeFileRef("ref-shared", 9),
      },
    };

    const restored = buildRestoredScene(current, snapshotScene, 123456, nextNonce);
    expect(restored.revision).toBe(11);

    const byId = new Map(restored.elements.map((el) => [el.id, el]));
    const shared = byId.get("shared")!;
    expect(shared.version).toBe(6);
    expect(shared.x).toBe(99);
    expect(shared.updated).toBe(123456);
    expect(shared.versionNonce).toBe(501);
    expect(shared.isDeleted).toBe(false);

    const snapshotNew = byId.get("snapshot-new")!;
    expect(snapshotNew.version).toBe(8);
    expect(snapshotNew.updated).toBe(123456);
    expect(snapshotNew.versionNonce).toBe(502);

    const extraLive = byId.get("extra-live")!;
    expect(extraLive.isDeleted).toBe(true);
    expect(extraLive.version).toBe(3);
    expect(extraLive.updated).toBe(123456);
    expect(extraLive.versionNonce).toBe(504);
    expect(byId.has("extra-ref-image")).toBe(true);
    const extraRef = byId.get("extra-ref-image")!;
    expect(extraRef.isDeleted).toBe(true);
    expect(extraRef.version).toBe(2);
    expect(extraRef.versionNonce).toBe(505);

    const tomb = byId.get("tomb")!;
    expect(tomb.version).toBe(3);
    expect(tomb.versionNonce).toBe(3);
    expect(tomb.isDeleted).toBe(true);

    // Restored versions beat any client copy of the old/snapshot versions.
    expect(restored.elements.some((el) => el.isDeleted && el.id === "extra-live")).toBe(true);
    expect(elementWins(baseElement("shared", { version: 5 }), shared)).toBe(true);
    expect(elementWins(shared, baseElement("shared", { version: 5 }))).toBe(false);
    expect(elementWins(baseElement("shared", { version: 6 }), shared)).toBe(false);

    // Fresh nonces.
    const nonces = restored.elements.map((el) => el.versionNonce);
    expect(new Set(nonces).size).toBe(nonces.length);

    // Files: snapshot wins on conflicts, current live-referenced kept, dead/orphan dropped.
    expect(restored.files["file-shared"]).toEqual(makeFile("file-shared", 9));
    expect(restored.files["file-snapshot"]).toEqual(makeFile("file-snapshot", 2));
    expect(restored.files["file-current-live"]).toEqual(
      makeFile("file-current-live", 1)
    );
    expect(restored.files["file-dead"]).toBeUndefined();
    expect(restored.files["ref-shared"]).toBeUndefined();

    expect(restored.fileRefs["ref-shared"]).toEqual(
      makeFileRef("ref-shared", 9)
    );
    expect(restored.fileRefs["ref-current-live"]).toEqual(
      makeFileRef("ref-current-live", 1)
    );
  });

  test("snapshot files win across inline and ref maps", () => {
    const current: SceneSnapshot = {
      revision: 1,
      elements: [
        imageElement("a", "cross"),
        imageElement("b", "inline-only"),
        imageElement("c", "ref-only"),
      ],
      files: {
        "inline-only": makeFile("inline-only"),
        "cross": makeFile("cross"),
      },
      fileRefs: {
        "ref-only": makeFileRef("ref-only"),
      },
    };
    const snapshotScene: SceneSnapshot = {
      revision: 0,
      elements: [imageElement("a", "cross")],
      files: {},
      fileRefs: {
        cross: makeFileRef("cross", 5),
      },
    };
    const restored = buildRestoredScene(
      current,
      snapshotScene,
      2000,
      () => 77
    );
    expect(restored.fileRefs["cross"]).toEqual(makeFileRef("cross", 5));
    expect(restored.files["cross"]).toBeUndefined();
    // Current live-referenced inline/ref files that do not conflict are kept.
    expect(restored.files["inline-only"]).toBeDefined();
    expect(restored.fileRefs["ref-only"]).toBeDefined();
    // Extra elements are tombstoned.
    const byId = new Map(restored.elements.map((el) => [el.id, el]));
    expect(byId.get("b")?.isDeleted).toBe(true);
    expect(byId.get("c")?.isDeleted).toBe(true);
  });

  test("restoring an element that was deleted in current resurrects it with a higher version", () => {
    const current: SceneSnapshot = {
      revision: 2,
      elements: [
        baseElement("gone", {
          version: 9,
          isDeleted: true,
          versionNonce: 1,
        }),
      ],
      files: {},
      fileRefs: {},
    };
    const snapshotScene: SceneSnapshot = {
      revision: 1,
      elements: [baseElement("gone", { version: 4, isDeleted: false })],
      files: {},
      fileRefs: {},
    };
    const restored = buildRestoredScene(
      current,
      snapshotScene,
      5000,
      () => 42
    );
    expect(restored.elements).toHaveLength(1);
    expect(restored.elements[0].id).toBe("gone");
    expect(restored.elements[0].isDeleted).toBe(false);
    expect(restored.elements[0].version).toBe(10);
    expect(restored.elements[0].versionNonce).toBe(42);
    expect(restored.elements[0].updated).toBe(5000);
    expect(
      elementWins(
        baseElement("gone", { version: 9, isDeleted: true }),
        restored.elements[0]
      )
    ).toBe(true);
  });
});

describe("snapshot request body validation", () => {
  test("validates names: trims, empty to null, max length", () => {
    expect(validateSnapshotName("  Draft  ")).toEqual({
      ok: true,
      name: "Draft",
    });
    expect(validateSnapshotName("   ")).toEqual({ ok: true, name: null });
    expect(validateSnapshotName(null)).toEqual({ ok: true, name: null });
    expect(validateSnapshotName(123).ok).toBe(false);
    expect(
      validateSnapshotName("a".repeat(MAX_SNAPSHOT_NAME_LENGTH)).ok
    ).toBe(true);
    expect(
      validateSnapshotName("a".repeat(MAX_SNAPSHOT_NAME_LENGTH + 1)).ok
    ).toBe(false);
  });

  test("validates create, rename and restore bodies", () => {
    expect(validateSnapshotCreateBody({})).toEqual({
      ok: true,
      value: { name: null, createdBy: null },
    });
    expect(
      validateSnapshotCreateBody({ name: "  v1 ", createdBy: " Alice " })
    ).toEqual({
      ok: true,
      value: { name: "v1", createdBy: "Alice" },
    });
    expect(validateSnapshotCreateBody({ name: 5 }).ok).toBe(false);
    expect(validateSnapshotCreateBody(null).ok).toBe(false);
    expect(validateSnapshotCreateBody([]).ok).toBe(false);
    expect(validateSnapshotCreateBody({ createdBy: "x".repeat(65) }).ok).toBe(
      false
    );

    expect(validateSnapshotRenameBody({ name: "  Pinned " })).toEqual({
      ok: true,
      value: { name: "Pinned" },
    });
    expect(validateSnapshotRenameBody({ name: null })).toEqual({
      ok: true,
      value: { name: null },
    });
    expect(validateSnapshotRenameBody({}).ok).toBe(false);
    expect(validateSnapshotRenameBody({ name: 7 }).ok).toBe(false);

    expect(validateSnapshotRestoreBody({})).toEqual({
      ok: true,
      value: { by: null },
    });
    expect(validateSnapshotRestoreBody({ by: " Bob " })).toEqual({
      ok: true,
      value: { by: "Bob" },
    });
    expect(validateSnapshotRestoreBody({ by: 1 }).ok).toBe(false);
    expect(validateSnapshotRestoreBody(null).ok).toBe(false);
  });

  test("createSnapshotSummary defaults nullable fields", () => {
    expect(
      createSnapshotSummary({
        id: "a-12345678",
        createdAt: 10,
        kind: "auto",
        revision: 2,
        elementCount: 1,
        bytes: 50,
      })
    ).toEqual({
      id: "a-12345678",
      createdAt: 10,
      kind: "auto",
      name: null,
      createdBy: null,
      revision: 2,
      elementCount: 1,
      bytes: 50,
    });
  });
});
