import { describe, expect, test } from "bun:test";
import type {
  StoredFileRef,
  SyncElement,
  SyncFile,
} from "../../src/types/event.schema";
import { MAX_SCENE_BYTES, PROTOCOL_LIMITS } from "../../src/types/event.schema";
import {
  buildPostApplyBaseMap,
  collectLiveReferencedFileIds,
  createEmptyRejectedSceneChange,
  elementSignature,
  elementWins,
  hasRejectedSceneChange,
  isRetryableServerError,
  LEGACY_ELEMENTS_STORAGE_KEY,
  loadSceneFromStorage,
  measurePersistedSceneBytes,
  mergeScene,
  nextPersistenceRetryDelayMs,
  omitElementsReferencingFiles,
  partitionUnsupportedFiles,
  PERSISTENCE_RETRY_BASE_DELAY_MS,
  PERSISTENCE_RETRY_MAX_DELAY_MS,
  pruneRejectedSceneChange,
  recordRejectedSceneChange,
  SCENE_STORAGE_KEY,
  selectElementsToSend,
  selectFilesToSend,
  shouldRejectSceneGrowth,
  toPersistedScene,
  type SceneSnapshot,
} from "../../src/types/scene";

const makeElement = (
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

const makeFile = (id: string, overrides: Partial<SyncFile> = {}): SyncFile => ({
  id,
  mimeType: "image/png",
  dataURL: `data:image/png;base64,${id}`,
  created: 1000,
  ...overrides,
});

const makeFileRef = (
  id: string,
  overrides: Partial<StoredFileRef> = {}
): StoredFileRef => ({
  id,
  mimeType: "image/png",
  created: 1000,
  size: 1024,
  storage: "r2",
  ...overrides,
});

const snapshot = (
  elements: SyncElement[] = [],
  files: Record<string, SyncFile> = {},
  revision = 0,
  fileRefs: Record<string, StoredFileRef> = {}
): SceneSnapshot => ({ elements, files, revision, fileRefs });

describe("elementWins", () => {
  test("higher version wins regardless of versionNonce", () => {
    const current = makeElement("a", { version: 2, versionNonce: 1 });
    const incoming = makeElement("a", { version: 3, versionNonce: 999 });
    expect(elementWins(current, incoming)).toBe(true);
    expect(elementWins(incoming, current)).toBe(false);
  });

  test("equal version tie-breaks by lowest versionNonce", () => {
    const current = makeElement("a", { version: 2, versionNonce: 50 });
    const incoming = makeElement("a", { version: 2, versionNonce: 10 });
    expect(elementWins(current, incoming)).toBe(true);
    expect(elementWins(incoming, current)).toBe(false);
  });

  test("identical version and nonce is a no-op", () => {
    const current = makeElement("a", { version: 2, versionNonce: 10 });
    const incoming = makeElement("a", { version: 2, versionNonce: 10 });
    expect(elementWins(current, incoming)).toBe(false);
  });
});

describe("mergeScene", () => {
  test("merges disjoint elements and increments revision", () => {
    const current = snapshot([makeElement("a")]);
    const result = mergeScene(current, [makeElement("b")], undefined);
    expect(result.changed).toBe(true);
    expect(result.snapshot.revision).toBe(1);
    expect(result.snapshot.elements.map((el) => el.id)).toEqual(["a", "b"]);
    // original snapshot is not mutated
    expect(current.elements.map((el) => el.id)).toEqual(["a"]);
    expect(current.revision).toBe(0);
  });

  test("partial/stale payload does not delete existing elements", () => {
    const current = snapshot([makeElement("a"), makeElement("b")]);
    const stale = makeElement("a", { version: 0, versionNonce: 1 });
    const result = mergeScene(current, [stale]);
    expect(result.changed).toBe(false);
    expect(result.snapshot).toBe(current);
    expect(result.snapshot.elements.map((el) => el.id)).toEqual(["a", "b"]);
  });

  test("replaces element in place when incoming wins", () => {
    const current = snapshot([makeElement("a"), makeElement("b")]);
    const newer = makeElement("a", { version: 5, versionNonce: 2, x: 42 });
    const result = mergeScene(current, [newer]);
    expect(result.changed).toBe(true);
    expect(result.snapshot.elements.map((el) => el.id)).toEqual(["a", "b"]);
    expect(result.snapshot.elements[0].x).toBe(42);
  });

  test("deterministically picks best element from duplicate ids in one payload", () => {
    const current = snapshot();
    const loser = makeElement("a", { version: 2, versionNonce: 500 });
    const winner = makeElement("a", { version: 2, versionNonce: 5 });
    const result = mergeScene(current, [loser, winner]);
    expect(result.snapshot.elements).toHaveLength(1);
    expect(result.snapshot.elements[0].versionNonce).toBe(5);
  });

  test("tombstone beats stale non-deleted element", () => {
    const deleted = makeElement("a", {
      version: 3,
      versionNonce: 100,
      isDeleted: true,
    });
    const current = snapshot([deleted]);
    const stale = makeElement("a", {
      version: 2,
      versionNonce: 1,
      isDeleted: false,
    });
    const result = mergeScene(current, [stale]);
    expect(result.changed).toBe(false);
    expect(result.snapshot.elements[0].isDeleted).toBe(true);
  });

  test("tombstone with equal version and lower nonce wins", () => {
    const current = snapshot([makeElement("a", { version: 3, versionNonce: 50 })]);
    const tombstone = makeElement("a", {
      version: 3,
      versionNonce: 10,
      isDeleted: true,
    });
    const result = mergeScene(current, [tombstone]);
    expect(result.changed).toBe(true);
    expect(result.snapshot.elements[0].isDeleted).toBe(true);
  });

  test("merge is idempotent and does not bump revision on repeat", () => {
    const current = snapshot([makeElement("a")]);
    const incoming = makeElement("a", { version: 2, versionNonce: 5 });
    const first = mergeScene(current, [incoming]);
    expect(first.changed).toBe(true);
    const second = mergeScene(first.snapshot, [incoming]);
    expect(second.changed).toBe(false);
    expect(second.snapshot).toBe(first.snapshot);
    expect(second.snapshot.revision).toBe(1);
  });

  test("merges files by id, adds missing, keeps existing versions", () => {
    const f1 = makeFile("f1");
    const current = snapshot([], { f1 });
    const f1Higher = makeFile("f1", { version: 2, dataURL: "data:new" });
    const f2 = makeFile("f2");
    const result = mergeScene(current, [], { f1: f1Higher, f2 });
    expect(result.changed).toBe(true);
    expect(result.snapshot.files.f1.dataURL).toBe("data:new");
    expect(result.snapshot.files.f2.id).toBe("f2");
    expect(current.files.f1.dataURL).toBe("data:image/png;base64,f1");

    const repeat = mergeScene(result.snapshot, [], { f1: f1Higher, f2 });
    expect(repeat.changed).toBe(false);
  });

  test("lower version incoming file does not replace existing file", () => {
    const current = snapshot([], {
      f1: makeFile("f1", { version: 3, dataURL: "data:new" }),
    });
    const stale = makeFile("f1", { version: 1, dataURL: "data:old" });
    const result = mergeScene(current, [], { f1: stale });
    expect(result.changed).toBe(false);
    expect(result.snapshot.files.f1.dataURL).toBe("data:new");
  });
});

describe("selectElementsToSend", () => {
  test("includes new, changed, and deleted elements; skips base and already-sent", () => {
    const baseElement = makeElement("base");
    const changedBase = makeElement("changed", { version: 1 });
    const base = new Map<string, SyncElement>([
      ["base", baseElement],
      ["changed", changedBase],
      ["tombstone", makeElement("tombstone", { isDeleted: true, version: 1 })],
    ]);
    const current = [
      baseElement,
      makeElement("changed", { version: 2, versionNonce: 7 }),
      makeElement("tombstone", { isDeleted: true, version: 1 }),
      makeElement("deleted-now", { isDeleted: true, version: 1 }),
      makeElement("new"),
    ];
    const changed = selectElementsToSend(current, base, new Map());
    expect(changed.map((el) => el.id)).toEqual([
      "changed",
      "deleted-now",
      "new",
    ]);

    const sent = new Map<string, string>([
      ["changed", elementSignature(current[1])],
      ["new", elementSignature(current[4])],
    ]);
    const remaining = selectElementsToSend(current, base, sent);
    expect(remaining.map((el) => el.id)).toEqual(["deleted-now"]);
  });

  test("deduplicates by id", () => {
    const base = new Map<string, SyncElement>();
    const duplicate = makeElement("dup");
    const result = selectElementsToSend([duplicate, duplicate], base, new Map());
    expect(result).toHaveLength(1);
  });
});

describe("buildPostApplyBaseMap", () => {
  test("records normalized remote winner in base so it is not echoed back", () => {
    const rawRemote = makeElement("a", { version: 1, versionNonce: 10 });
    const restoredRemote = makeElement("a", { version: 2, versionNonce: 99 });
    const base = buildPostApplyBaseMap(
      [rawRemote],
      [restoredRemote],
      [],
      [restoredRemote]
    );
    expect(base.get("a")?.version).toBe(2);
    expect(
      selectElementsToSend([restoredRemote], base, new Map())
    ).toHaveLength(0);
  });

  test("keeps raw remote for locally-won edits so they are sent", () => {
    const rawRemote = makeElement("a", { version: 1, versionNonce: 10 });
    const localNewer = makeElement("a", { version: 3, versionNonce: 5 });
    const base = buildPostApplyBaseMap(
      [rawRemote],
      [localNewer],
      [localNewer],
      [rawRemote]
    );
    expect(base.get("a")?.version).toBe(1);
    const toSend = selectElementsToSend([localNewer], base, new Map());
    expect(toSend.map((el) => el.id)).toEqual(["a"]);
  });

  test("keeps raw remote for elements missing from reconciled scene", () => {
    const rawRemote = makeElement("filtered", { version: 1 });
    const base = buildPostApplyBaseMap([rawRemote], [], [], []);
    expect(base.get("filtered")).toEqual(rawRemote);
  });
});

describe("scene storage migration", () => {
  const fakeStorage = (data: Record<string, unknown>) => ({
    get: async <T,>(key: string): Promise<T | undefined> =>
      data[key] as T | undefined,
  });

  test("loads legacy elements array from 'elements' key", async () => {
    const legacy = [makeElement("legacy-1"), makeElement("legacy-2")];
    const storage = fakeStorage({ [LEGACY_ELEMENTS_STORAGE_KEY]: legacy });
    const loaded = await loadSceneFromStorage(storage);
    expect(loaded.elements.map((el) => el.id)).toEqual([
      "legacy-1",
      "legacy-2",
    ]);
    expect(loaded.files).toEqual({});
    expect(loaded.revision).toBe(0);
    // legacy data is read, never rewritten/deleted by loading
    expect(storage).not.toHaveProperty("put");
  });

  test("prefers canonical 'scene' key including files and revision", async () => {
    const file = makeFile("img");
    const persisted = toPersistedScene(
      snapshot([makeElement("e1")], { img: file }, 7)
    );
    const storage = fakeStorage({
      [SCENE_STORAGE_KEY]: persisted,
      [LEGACY_ELEMENTS_STORAGE_KEY]: [makeElement("legacy")],
    });
    const loaded = await loadSceneFromStorage(storage);
    expect(loaded.revision).toBe(7);
    expect(loaded.elements.map((el) => el.id)).toEqual(["e1"]);
    expect(loaded.files.img.id).toBe("img");
    expect(persisted.version).toBe(1);
  });

  test("filters invalid stored entries without throwing", async () => {
    const storage = fakeStorage({
      [LEGACY_ELEMENTS_STORAGE_KEY]: [
        makeElement("ok"),
        { id: "broken" },
        null,
      ],
    });
    const loaded = await loadSceneFromStorage(storage);
    expect(loaded.elements.map((el) => el.id)).toEqual(["ok"]);
  });

  test("returns empty scene when nothing is stored", async () => {
    expect(
      await loadSceneFromStorage(fakeStorage({}))
    ).toEqual({ revision: 0, elements: [], files: {}, fileRefs: {} });
  });

  test("loads and persists fileRefs, defaulting missing legacy records to {}", async () => {
    const ref = makeFileRef("ref-1", { version: 2, size: 4096 });
    const persisted = toPersistedScene(
      snapshot([makeElement("e1")], {}, 3, { [ref.id]: ref })
    );
    expect(persisted.fileRefs).toEqual({ [ref.id]: ref });
    const storage = fakeStorage({ [SCENE_STORAGE_KEY]: persisted });
    const loaded = await loadSceneFromStorage(storage);
    expect(loaded.fileRefs).toEqual({ [ref.id]: ref });
    expect(loaded.revision).toBe(3);

    const legacyScene = {
      version: 1,
      revision: 2,
      elements: [makeElement("old")],
      files: {},
    };
    const legacyLoaded = await loadSceneFromStorage(
      fakeStorage({ [SCENE_STORAGE_KEY]: legacyScene })
    );
    expect(legacyLoaded.fileRefs).toEqual({});
    expect(legacyLoaded.revision).toBe(2);

    const legacyElements = await loadSceneFromStorage(
      fakeStorage({ [LEGACY_ELEMENTS_STORAGE_KEY]: [makeElement("legacy")] })
    );
    expect(legacyElements.fileRefs).toEqual({});
  });

  test("filters invalid stored fileRefs including dataURL refs", async () => {
    const good = makeFileRef("good");
    const loaded = await loadSceneFromStorage(
      fakeStorage({
        [SCENE_STORAGE_KEY]: {
          version: 1,
          revision: 1,
          elements: [],
          files: {},
          fileRefs: {
            good,
            withData: {
              ...makeFileRef("withData"),
              dataURL: "data:image/png;base64,AAAA",
            },
            badMime: makeFileRef("badMime", { mimeType: "text/html" }),
            tooBig: makeFileRef("tooBig", { size: Infinity }),
            broken: { id: "broken" },
          },
        },
      })
    );
    expect(Object.keys(loaded.fileRefs)).toEqual(["good"]);
  });
});

describe("fileRefs merge rules", () => {
  test("merges fileRefs by id using the strict version rule", () => {
    const existing = makeFileRef("ref", { version: 2, size: 100 });
    const current = snapshot([], {}, 0, { ref: existing });
    const stale = makeFileRef("ref", { version: 1, size: 50 });
    const staleResult = mergeScene(current, [], undefined, { ref: stale });
    expect(staleResult.changed).toBe(false);
    expect(staleResult.snapshot).toBe(current);

    const sameVersion = makeFileRef("ref", { version: 2, size: 200 });
    expect(
      mergeScene(current, [], undefined, { ref: sameVersion }).changed
    ).toBe(false);

    const newer = makeFileRef("ref", { version: 3, size: 300 });
    const fresh = makeFileRef("fresh", { version: 1 });
    const result = mergeScene(current, [], undefined, {
      ref: newer,
      fresh,
    });
    expect(result.changed).toBe(true);
    expect(result.snapshot.revision).toBe(1);
    expect(result.snapshot.fileRefs.ref).toEqual(newer);
    expect(result.snapshot.fileRefs.fresh).toEqual(fresh);
    expect(result.snapshot.files).toEqual({});

    const repeat = mergeScene(
      result.snapshot,
      [],
      undefined,
      { ref: newer, fresh }
    );
    expect(repeat.changed).toBe(false);
    expect(repeat.snapshot).toBe(result.snapshot);
  });

  test("cross-map inline vs ref resolves by higher version and removes loser", () => {
    const inline = makeFile("shared", { version: 2 });
    const current = snapshot([], { shared: inline });
    const lowerRef = makeFileRef("shared", { version: 1 });
    const refLoses = mergeScene(current, [], undefined, { shared: lowerRef });
    expect(refLoses.changed).toBe(false);
    expect(refLoses.snapshot.files.shared).toEqual(inline);
    expect(refLoses.snapshot.fileRefs).toEqual({});

    const tieRef = makeFileRef("shared", { version: 2 });
    const tieKeepsFile = mergeScene(current, [], undefined, { shared: tieRef });
    expect(tieKeepsFile.changed).toBe(false);
    expect(tieKeepsFile.snapshot.files.shared).toEqual(inline);
    expect(tieKeepsFile.snapshot.fileRefs).toEqual({});

    const higherRef = makeFileRef("shared", { version: 3 });
    const refWins = mergeScene(current, [], undefined, { shared: higherRef });
    expect(refWins.changed).toBe(true);
    expect(refWins.snapshot.files.shared).toBeUndefined();
    expect(refWins.snapshot.fileRefs.shared).toEqual(higherRef);
    expect(refWins.snapshot.revision).toBe(1);

    // Incoming inline file beats an existing lower-version ref.
    const currentRef = snapshot([], {}, 0, {
      shared: makeFileRef("shared", { version: 2 }),
    });
    const higherInline = makeFile("shared", { version: 4 });
    const fileWins = mergeScene(currentRef, [], { shared: higherInline });
    expect(fileWins.changed).toBe(true);
    expect(fileWins.snapshot.files.shared).toEqual(higherInline);
    expect(fileWins.snapshot.fileRefs.shared).toBeUndefined();

    const lowerInline = makeFile("shared", { version: 1 });
    const fileLoses = mergeScene(currentRef, [], { shared: lowerInline });
    expect(fileLoses.changed).toBe(false);
    expect(fileLoses.snapshot.fileRefs.shared.version).toBe(2);
    expect(fileLoses.snapshot.files).toEqual({});
  });

  test("inline and ref changes in the same merge bump revision once", () => {
    const current = snapshot([makeElement("a")], {}, 2, {
      r1: makeFileRef("r1"),
    });
    const result = mergeScene(
      current,
      [makeElement("b")],
      { f1: makeFile("f1") },
      { r2: makeFileRef("r2") }
    );
    expect(result.changed).toBe(true);
    expect(result.snapshot.revision).toBe(3);
    expect(Object.keys(result.snapshot.files)).toEqual(["f1"]);
    expect(Object.keys(result.snapshot.fileRefs).sort()).toEqual(["r1", "r2"]);
    expect(result.snapshot.elements.map((el) => el.id)).toEqual(["a", "b"]);
  });
});

describe("selectFilesToSend", () => {
  test("returns new and upgraded files only", () => {
    const known = makeFile("known");
    const upgradedBase = makeFile("upgraded", { version: 1 });
    const base = new Map<string, SyncFile>([
      ["known", known],
      ["upgraded", upgradedBase],
    ]);
    const current = {
      known,
      upgraded: makeFile("upgraded", { version: 2 }),
      fresh: makeFile("fresh"),
    };
    const toSend = selectFilesToSend(current, base, new Map());
    expect(Object.keys(toSend).sort()).toEqual(["fresh", "upgraded"]);

    const sent = new Map<string, SyncFile>([
      ["fresh", makeFile("fresh")],
      ["upgraded", makeFile("upgraded", { version: 2 })],
    ]);
    expect(Object.keys(selectFilesToSend(current, base, sent))).toEqual([]);
  });

  test("accepts file arrays", () => {
    const files = [makeFile("a"), makeFile("b")];
    const toSend = selectFilesToSend(files, new Map(), new Map());
    expect(Object.keys(toSend).sort()).toEqual(["a", "b"]);
  });
});

describe("oversized file filtering", () => {
  const oversized = makeFile("oversized", {
    dataURL: `data:image/png;base64,${"x".repeat(
      PROTOCOL_LIMITS.maxFileDataUrlChars
    )}`,
  });
  const atLimit = makeFile("limit", {
    dataURL: `x`.repeat(PROTOCOL_LIMITS.maxFileDataUrlChars),
  });

  test("partitions files that exceed the protocol dataURL limit", () => {
    const result = partitionUnsupportedFiles({
      [oversized.id]: oversized,
      [atLimit.id]: atLimit,
    });
    expect([...result.unsupportedIds]).toEqual(["oversized"]);
    expect(Object.keys(result.supported)).toEqual(["limit"]);
  });

  test("omits image elements that reference unsupported files", () => {
    const image = {
      ...makeElement("image-el"),
      type: "image",
      fileId: "oversized",
    };
    const otherImage = {
      ...makeElement("ok-image"),
      type: "image",
      fileId: "limit",
    };
    const rect = makeElement("rect");
    const result = omitElementsReferencingFiles(
      [image, otherImage, rect],
      new Set(["oversized"])
    );
    expect(result.map((el) => el.id)).toEqual(["ok-image", "rect"]);
    // Returns all elements unchanged as a copy when nothing is unsupported.
    const untouched = omitElementsReferencingFiles([rect], new Set());
    expect(untouched).toEqual([rect]);
    expect(untouched).not.toBe([rect]);
  });
});

describe("live file references", () => {
  test("collects file ids only from non-deleted image elements", () => {
    const liveImage = {
      ...makeElement("live-image"),
      type: "image",
      fileId: "file-a",
    };
    const deletedImage = {
      ...makeElement("deleted-image", { isDeleted: true }),
      type: "image",
      fileId: "file-b",
    };
    const placeholderImage = {
      ...makeElement("placeholder-image"),
      type: "image",
      fileId: "",
    };
    const rectangle = makeElement("rect");
    expect(
      [...collectLiveReferencedFileIds([
        liveImage,
        deletedImage,
        placeholderImage,
        rectangle,
      ])]
    ).toEqual(["file-a"]);
  });
});

describe("rejected scene changes", () => {
  const imageElement = (id: string, fileId: string, overrides: Partial<SyncElement> = {}) => ({
    ...makeElement(id),
    type: "image",
    fileId,
    ...overrides,
  });

  test("records sent payload entries without dropping earlier rejections", () => {
    const rejected = createEmptyRejectedSceneChange();
    const element = makeElement("e1", { version: 2, versionNonce: 7 });
    const file = makeFile("f1");
    const ref = makeFileRef("r1");
    const next = recordRejectedSceneChange(
      rejected,
      new Map([["e1", elementSignature(element)]]),
      new Map([["f1", file]]),
      new Map([["r1", ref]])
    );
    expect(hasRejectedSceneChange(rejected)).toBe(false);
    expect(hasRejectedSceneChange(next)).toBe(true);
    expect(next.elements.get("e1")).toBe(elementSignature(element));
    expect(next.files.get("f1")).toEqual(file);
    expect(next.fileRefs.get("r1")).toEqual(ref);

    const merged = recordRejectedSceneChange(
      next,
      new Map([["e2", elementSignature(makeElement("e2"))]]),
      new Map(),
      new Map()
    );
    expect(merged.elements.get("e1")).toBe(elementSignature(element));
    expect(merged.elements.has("e2")).toBe(true);
  });

  test("prunes unchanged entries only when still matching local, unconfirmed state", () => {
    const element = imageElement("img", "f1");
    const file = makeFile("f1");
    const rejected = recordRejectedSceneChange(
      createEmptyRejectedSceneChange(),
      new Map([["img", elementSignature(element)]]),
      new Map([["f1", file]]),
      new Map()
    );

    const kept = pruneRejectedSceneChange({
      rejected,
      elements: [element],
      files: { f1: file },
      baseElements: new Map(),
      baseFiles: new Map(),
      baseFileRefs: new Map(),
    });
    expect(kept.elements.get("img")).toBe(elementSignature(element));
    expect(kept.files.get("f1")).toEqual(file);

    // Changed element signature releases both the element and its file.
    const moved = { ...element, version: 2, versionNonce: 99 };
    const movedPruned = pruneRejectedSceneChange({
      rejected,
      elements: [moved],
      files: { f1: file },
      baseElements: new Map(),
      baseFiles: new Map(),
      baseFileRefs: new Map(),
    });
    expect(movedPruned.elements.size).toBe(0);
    // The file is still referenced by a live element, so it stays blocked
    // until a selected element change needs it.
    expect(movedPruned.files.get("f1")).toEqual(file);

    // Base-confirmed entries are no longer blocked.
    const confirmed = pruneRejectedSceneChange({
      rejected,
      elements: [element],
      files: { f1: file },
      baseElements: new Map([["img", element]]),
      baseFiles: new Map([["f1", file]]),
      baseFileRefs: new Map(),
    });
    expect(hasRejectedSceneChange(confirmed)).toBe(false);
  });

  test("releases rejected files once no live element references them", () => {
    const element = imageElement("img", "f1");
    const file = makeFile("f1");
    const rejected = recordRejectedSceneChange(
      createEmptyRejectedSceneChange(),
      new Map([["img", elementSignature(element)]]),
      new Map([["f1", file]]),
      new Map()
    );
    const tombstone = {
      ...element,
      version: 2,
      versionNonce: 1,
      isDeleted: true,
    };
    const pruned = pruneRejectedSceneChange({
      rejected,
      elements: [tombstone],
      files: { f1: file },
      baseElements: new Map(),
      baseFiles: new Map(),
      baseFileRefs: new Map(),
    });
    expect(hasRejectedSceneChange(pruned)).toBe(false);
  });
});

describe("scene size cap", () => {
  test("measures persisted scene JSON as UTF-8 bytes for ASCII content", () => {
    const scene = snapshot(
      [makeElement("ascii")],
      { "file-1": makeFile("file-1") }
    );
    const serialized = JSON.stringify(toPersistedScene(scene));
    expect(measurePersistedSceneBytes(scene)).toBe(serialized.length);
    expect(measurePersistedSceneBytes(scene)).toBeGreaterThan(0);
  });

  test("measures multi-byte UTF-8 characters by their byte length", () => {
    const text = "café 日本語 🎨";
    const scene = snapshot([
      makeElement("unicode", {
        text,
      } as Partial<SyncElement>),
    ]);
    const serialized = JSON.stringify(toPersistedScene(scene));
    const utf8Bytes = new TextEncoder().encode(serialized).byteLength;
    expect(utf8Bytes).toBeGreaterThan(serialized.length);
    expect(measurePersistedSceneBytes(scene)).toBe(utf8Bytes);
  });

  test("accepts growth within the cap", () => {
    expect(shouldRejectSceneGrowth(100, 200, 300)).toBe(false);
    expect(shouldRejectSceneGrowth(100, 300, 300)).toBe(false);
    expect(
      shouldRejectSceneGrowth(MAX_SCENE_BYTES - 10, MAX_SCENE_BYTES)
    ).toBe(false);
  });

  test("rejects growth past the cap when the scene is getting larger", () => {
    expect(shouldRejectSceneGrowth(100, 301, 300)).toBe(true);
    expect(
      shouldRejectSceneGrowth(MAX_SCENE_BYTES - 1, MAX_SCENE_BYTES + 1)
    ).toBe(true);
  });

  test("accepts shrinking or same-size changes even when already over the cap", () => {
    expect(shouldRejectSceneGrowth(400, 350, 300)).toBe(false);
    expect(shouldRejectSceneGrowth(400, 400, 300)).toBe(false);
    expect(shouldRejectSceneGrowth(400, 401, 300)).toBe(true);
  });
});

describe("server error retry policy", () => {
  test("only persistence failures are retryable", () => {
    expect(isRetryableServerError("PERSISTENCE_FAILED")).toBe(true);
    for (const code of [
      "INVALID_PAYLOAD",
      "MESSAGE_TOO_LARGE",
      "INVALID_JSON",
      "UNKNOWN_MESSAGE_TYPE",
      "SCENE_TOO_LARGE",
    ]) {
      expect(isRetryableServerError(code)).toBe(false);
    }
  });

  test("persistence retry delay backs off exponentially and caps", () => {
    expect(nextPersistenceRetryDelayMs(0)).toBe(
      PERSISTENCE_RETRY_BASE_DELAY_MS
    );
    expect(nextPersistenceRetryDelayMs(1)).toBe(
      PERSISTENCE_RETRY_BASE_DELAY_MS * 2
    );
    expect(nextPersistenceRetryDelayMs(4)).toBe(
      PERSISTENCE_RETRY_BASE_DELAY_MS * 16
    );
    expect(nextPersistenceRetryDelayMs(20)).toBe(
      PERSISTENCE_RETRY_MAX_DELAY_MS
    );
    expect(nextPersistenceRetryDelayMs(-1)).toBe(
      PERSISTENCE_RETRY_BASE_DELAY_MS
    );
  });
});
