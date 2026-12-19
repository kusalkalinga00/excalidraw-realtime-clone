import { describe, expect, test } from "bun:test";
import {
  createDefaultRoomLinksState,
  generateShareLinkToken,
  getShareLinkVersion,
  hashShareLinkToken,
  isEditorGrant,
  isManagementAuthorized,
  isShareLinkTokenFormat,
  isValidShareLinkKind,
  LINK_AUTH_DEADLINE_MS,
  loadRoomLinksFromStorage,
  requiresEditorCredentialForManagement,
  resolveAccess,
  resolveRoomCredential,
  roleForGrant,
  sanitizeRoomLinksRecord,
  SHARE_LINKS_STORAGE_KEY,
  SHARE_LINK_TOKEN_LENGTH,
  StoredRoomLinksSchema,
  toRoomLinksState,
  validateViewAccessUpdate,
  verifyShareLinkToken,
  withShareLink,
  withoutShareLink,
  withViewAccess,
  type StoredRoomLinks,
} from "../../src/worker/share-links";
import { createDefaultAuthState, createTokenRecord } from "../../src/worker/auth";
import { SHARE_LINK_TOKEN_BYTES } from "../../src/types/event.schema";

const fakeHash = (seed: string): string => seed.repeat(64).slice(0, 64);

describe("share link token helpers", () => {
  test("generates 43-character base64url tokens with 32 bytes of entropy", () => {
    expect(SHARE_LINK_TOKEN_BYTES).toBe(32);
    expect(SHARE_LINK_TOKEN_LENGTH).toBe(43);
    expect(LINK_AUTH_DEADLINE_MS).toBe(10_000);
    const tokens = new Set<string>();
    for (let index = 0; index < 32; index += 1) {
      const token = generateShareLinkToken();
      expect(token).toHaveLength(43);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(isShareLinkTokenFormat(token)).toBe(true);
      tokens.add(token);
    }
    expect(tokens.size).toBe(32);
    expect(isShareLinkTokenFormat("short")).toBe(false);
    expect(isShareLinkTokenFormat("a".repeat(43))).toBe(true);
    expect(isShareLinkTokenFormat(`${"a".repeat(42)}+`)).toBe(false);
    expect(isShareLinkTokenFormat(null)).toBe(false);
  });

  test("hashes tokens to SHA-256 hex and verifies in constant time", async () => {
    const token = generateShareLinkToken();
    const hash = await hashShareLinkToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashShareLinkToken(token)).toBe(hash);
    expect(await verifyShareLinkToken(token, hash)).toBe(true);
    expect(
      await verifyShareLinkToken(generateShareLinkToken(), hash)
    ).toBe(false);
    expect(await verifyShareLinkToken(token, "not-a-hash")).toBe(false);
    expect(await verifyShareLinkToken(token, hash.toUpperCase())).toBe(false);
  });
});

describe("share link state transitions and storage", () => {
  test("defaults to public with no active links", () => {
    expect(SHARE_LINKS_STORAGE_KEY).toBe("links");
    const state = createDefaultRoomLinksState();
    expect(state).toEqual({
      version: 1,
      viewAccess: "public",
      view: null,
      edit: null,
      counters: { view: 0, edit: 0 },
    });
    expect(toRoomLinksState(state)).toEqual({
      viewAccess: "public",
      links: {
        view: { active: false, createdAt: null },
        edit: { active: false, createdAt: null },
      },
    });
  });

  test("creates, rotates, and revokes links with monotonic per-kind versions", () => {
    const initial = createDefaultRoomLinksState();
    const withView = withShareLink(initial, "view", fakeHash("a"), 100);
    expect(initial.view).toBeNull();
    expect(withView.view).toEqual({
      hash: fakeHash("a"),
      createdAt: 100,
      version: 1,
    });
    expect(withView.edit).toBeNull();
    expect(withView.counters).toEqual({ view: 1, edit: 0 });
    expect(getShareLinkVersion(withView, "view")).toBe(1);
    expect(toRoomLinksState(withView).links.view).toEqual({
      active: true,
      createdAt: 100,
    });

    const withEdit = withShareLink(withView, "edit", fakeHash("b"), 200);
    expect(withEdit.view).toEqual(withView.view);
    expect(withEdit.edit).toEqual({
      hash: fakeHash("b"),
      createdAt: 200,
      version: 1,
    });
    expect(withEdit.counters).toEqual({ view: 1, edit: 1 });

    const rotated = withShareLink(withEdit, "view", fakeHash("c"), 300);
    expect(rotated.view).toEqual({
      hash: fakeHash("c"),
      createdAt: 300,
      version: 2,
    });
    expect(rotated.edit).toEqual(withEdit.edit);
    expect(rotated.counters).toEqual({ view: 2, edit: 1 });

    const revoked = withoutShareLink(rotated, "view");
    expect(revoked.view).toBeNull();
    expect(revoked.edit).toEqual(withEdit.edit);
    expect(revoked.counters).toEqual({ view: 2, edit: 1 });
    expect(withoutShareLink(revoked, "view")).toBe(revoked);

    const recreated = withShareLink(revoked, "view", fakeHash("d"), 400);
    expect(recreated.view?.version).toBe(3);
    expect(recreated.counters).toEqual({ view: 3, edit: 1 });
    expect(getShareLinkVersion(recreated, "edit")).toBe(1);
  });

  test("changes viewAccess without touching link records", () => {
    const state = withShareLink(
      createDefaultRoomLinksState(),
      "edit",
      fakeHash("a"),
      10
    );
    const linked = withViewAccess(state, "link");
    expect(linked.viewAccess).toBe("link");
    expect(linked.edit).toEqual(state.edit);
    expect(state.viewAccess).toBe("public");
    expect(withViewAccess(linked, "public").viewAccess).toBe("public");
  });

  test("sanitizes stored records with Zod and falls back on corrupt input", () => {
    const valid: StoredRoomLinks = {
      version: 1,
      viewAccess: "link",
      view: { hash: fakeHash("a"), createdAt: 10, version: 2 },
      edit: null,
      counters: { view: 2, edit: 0 },
    };
    expect(sanitizeRoomLinksRecord(valid)).toEqual(valid);
    // Missing counters are derived from the stored link version.
    expect(
      sanitizeRoomLinksRecord({
        version: 1,
        viewAccess: "link",
        view: { hash: fakeHash("b"), createdAt: 10, version: 4 },
        edit: null,
      })
    ).toEqual({
      version: 1,
      viewAccess: "link",
      view: { hash: fakeHash("b"), createdAt: 10, version: 4 },
      edit: null,
      counters: { view: 4, edit: 0 },
    });
    // Counters never fall behind an active record's version.
    expect(
      sanitizeRoomLinksRecord({
        version: 1,
        viewAccess: "public",
        view: { hash: fakeHash("c"), createdAt: 10, version: 5 },
        edit: null,
        counters: { view: 1, edit: 0 },
      }).counters.view
    ).toBe(5);

    for (const invalid of [
      null,
      undefined,
      "links",
      {},
      { ...valid, version: 2 },
      { ...valid, viewAccess: "private" },
      { ...valid, view: { hash: "bad", createdAt: 10, version: 1 } },
      { ...valid, view: { hash: fakeHash("a"), createdAt: -1, version: 1 } },
      { ...valid, view: { hash: fakeHash("a"), createdAt: 10, version: 1.5 } },
      { ...valid, counters: { view: -1, edit: 0 } },
    ]) {
      expect(sanitizeRoomLinksRecord(invalid)).toEqual(
        createDefaultRoomLinksState()
      );
      expect(StoredRoomLinksSchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("loads links from the 'links' storage key", async () => {
    const requestedKeys: string[] = [];
    const stored: StoredRoomLinks = {
      version: 1,
      viewAccess: "link",
      view: { hash: fakeHash("a"), createdAt: 11, version: 1 },
      edit: { hash: fakeHash("b"), createdAt: 22, version: 2 },
      counters: { view: 1, edit: 2 },
    };
    const storage = {
      get: async <T,>(key: string) => {
        requestedKeys.push(key);
        return (key === SHARE_LINKS_STORAGE_KEY ? stored : undefined) as
          | T
          | undefined;
      },
    };
    expect(await loadRoomLinksFromStorage(storage)).toEqual(stored);
    expect(requestedKeys).toEqual(["links"]);
    const emptyStorage = {
      get: async <T,>() => undefined as T | undefined,
    };
    expect(await loadRoomLinksFromStorage(emptyStorage)).toEqual(
      createDefaultRoomLinksState()
    );
  });
});

describe("viewAccess update validation and kinds", () => {
  test("accepts public/link bodies and rejects malformed shapes", () => {
    expect(validateViewAccessUpdate({ viewAccess: "public" })).toEqual({
      ok: true,
      viewAccess: "public",
    });
    expect(validateViewAccessUpdate({ viewAccess: "link", extra: true })).toEqual({
      ok: true,
      viewAccess: "link",
    });
    for (const body of [
      null,
      undefined,
      "link",
      123,
      [],
      {},
      { viewAccess: "private" },
      { viewAccess: 1 },
      { access: "link" },
    ]) {
      const result = validateViewAccessUpdate(body);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_BODY");
      }
    }
  });

  test("validates link kinds", () => {
    expect(isValidShareLinkKind("view")).toBe(true);
    expect(isValidShareLinkKind("edit")).toBe(true);
    expect(isValidShareLinkKind("owner")).toBe(false);
    expect(isValidShareLinkKind(undefined)).toBe(false);
  });
});

describe("credential resolution matrix", () => {
  const buildRoom = async (
    protectedRoom: boolean,
    viewAccess: "public" | "link",
    options: { editLink?: boolean; viewLink?: boolean } = {}
  ) => {
    const passphrase = "correct horse battery";
    const editToken = generateShareLinkToken();
    const viewToken = generateShareLinkToken();
    let links = createDefaultRoomLinksState();
    if (options.editLink ?? true) {
      links = withShareLink(
        links,
        "edit",
        await hashShareLinkToken(editToken),
        1
      );
    }
    if (options.viewLink ?? true) {
      links = withShareLink(
        links,
        "view",
        await hashShareLinkToken(viewToken),
        2
      );
    }
    links = withViewAccess(links, viewAccess);
    const auth = protectedRoom
      ? {
          protected: true,
          authVersion: 1,
          token: await createTokenRecord(passphrase, 1000),
          updatedAt: 1,
        }
      : createDefaultAuthState();
    return { auth, links, passphrase, editToken, viewToken };
  };

  const attempt = async (
    room: Awaited<ReturnType<typeof buildRoom>>,
    credential: string | null
  ) => {
    const match = await resolveRoomCredential(room, credential);
    const decision = resolveAccess(
      { protected: room.auth.protected, links: room.links },
      match
    );
    return { match, decision };
  };

  test("unprotected public allows everyone to view and edit", async () => {
    const room = await buildRoom(false, "public");
    for (const credential of [null, "wrong", room.passphrase]) {
      const { decision } = await attempt(room, credential);
      expect(decision).toMatchObject({
        canView: true,
        role: "editor",
        grant: "public",
        grantVersion: null,
        denial: null,
      });
    }
    const edit = await attempt(room, room.editToken);
    expect(edit.match).toEqual({ kind: "edit-link", version: 1 });
    expect(edit.decision).toMatchObject({
      canView: true,
      role: "editor",
      grant: "edit-link",
      grantVersion: 1,
    });
    const view = await attempt(room, room.viewToken);
    expect(view.match).toEqual({ kind: "view-link", version: 1 });
    // Unprotected rooms let every viewer edit; a view token is an editor here.
    expect(view.decision).toMatchObject({
      canView: true,
      role: "editor",
      grant: "view-link",
      grantVersion: 1,
    });
  });

  test("unprotected link-only requires a valid credential", async () => {
    const room = await buildRoom(false, "link");
    const none = await attempt(room, null);
    expect(none.decision).toMatchObject({
      canView: false,
      role: null,
      grant: null,
      denial: "LINK_REQUIRED",
    });
    for (const wrong of ["wrong", room.passphrase]) {
      const invalid = await attempt(room, wrong);
      expect(invalid.decision).toMatchObject({
        canView: false,
        role: null,
        grant: null,
        denial: "INVALID_LINK",
      });
    }
    const edit = await attempt(room, room.editToken);
    expect(edit.decision).toMatchObject({
      canView: true,
      role: "editor",
      grant: "edit-link",
      grantVersion: 1,
    });
    const view = await attempt(room, room.viewToken);
    expect(view.decision).toMatchObject({
      canView: true,
      role: "editor",
      grant: "view-link",
      grantVersion: 1,
    });
  });

  test("protected public allows open viewing with credentialed roles", async () => {
    const room = await buildRoom(true, "public");
    const none = await attempt(room, null);
    expect(none.match).toEqual({ kind: "none" });
    expect(none.decision).toMatchObject({
      canView: true,
      role: "viewer",
      grant: "public",
      denial: null,
    });
    const wrong = await attempt(room, "wrong passphrase");
    expect(wrong.match).toEqual({ kind: "invalid" });
    expect(wrong.decision).toMatchObject({
      canView: true,
      role: "viewer",
      grant: "public",
      denial: null,
    });
    const passphrase = await attempt(room, room.passphrase);
    expect(passphrase.match).toEqual({ kind: "passphrase" });
    expect(passphrase.decision).toMatchObject({
      canView: true,
      role: "editor",
      grant: "passphrase",
      grantVersion: null,
    });
    const edit = await attempt(room, room.editToken);
    expect(edit.decision).toMatchObject({
      canView: true,
      role: "editor",
      grant: "edit-link",
      grantVersion: 1,
    });
    const view = await attempt(room, room.viewToken);
    expect(view.decision).toMatchObject({
      canView: true,
      role: "viewer",
      grant: "view-link",
      grantVersion: 1,
    });
  });

  test("protected link-only requires a valid credential and keeps view tokens read-only", async () => {
    const room = await buildRoom(true, "link");
    const none = await attempt(room, null);
    expect(none.decision).toMatchObject({
      canView: false,
      role: null,
      grant: null,
      denial: "LINK_REQUIRED",
    });
    const wrong = await attempt(room, "wrong token");
    expect(wrong.decision).toMatchObject({
      canView: false,
      role: null,
      grant: null,
      denial: "INVALID_LINK",
    });
    const passphrase = await attempt(room, room.passphrase);
    expect(passphrase.decision).toMatchObject({
      canView: true,
      role: "editor",
      grant: "passphrase",
    });
    const edit = await attempt(room, room.editToken);
    expect(edit.decision).toMatchObject({
      canView: true,
      role: "editor",
      grant: "edit-link",
      grantVersion: 1,
    });
    const view = await attempt(room, room.viewToken);
    expect(view.decision).toMatchObject({
      canView: true,
      role: "viewer",
      grant: "view-link",
      grantVersion: 1,
    });
  });

  test("rejects stale link token versions and revoked links", async () => {
    const room = await buildRoom(true, "link");
    const staleDecision = resolveAccess(
      { protected: true, links: room.links },
      { kind: "edit-link", version: 99 }
    );
    expect(staleDecision).toMatchObject({
      canView: false,
      denial: "INVALID_LINK",
    });
    const revoked = withoutShareLink(room.links, "view");
    expect(
      resolveAccess(
        { protected: true, links: revoked },
        { kind: "view-link", version: revoked.counters.view }
      )
    ).toMatchObject({ canView: false, denial: "INVALID_LINK" });
    expect(
      await resolveRoomCredential({ auth: room.auth, links: revoked }, room.viewToken)
    ).toEqual({ kind: "invalid" });
  });

  test("management authorization matrix across all room states, credentials, and endpoint classes", async () => {
    const credentialKinds = [
      "none",
      "wrong",
      "passphrase",
      "edit-token",
      "view-token",
    ] as const;
    const endpointClasses = [
      "PUT /auth",
      "DELETE /auth",
      "POST /links/:kind",
      "DELETE /links/:kind",
      "PUT /access",
    ] as const;

    for (const protectedRoom of [false, true]) {
      for (const viewAccess of ["public", "link"] as const) {
        for (const editLink of [false, true]) {
          for (const viewLink of [false, true]) {
            const room = await buildRoom(protectedRoom, viewAccess, {
              editLink,
              viewLink,
            });
            const accessState = {
              protected: room.auth.protected,
              links: room.links,
            };
            const fullyOpen =
              !protectedRoom && viewAccess === "public" && !editLink;
            expect(requiresEditorCredentialForManagement(accessState)).toBe(
              !fullyOpen
            );

            for (const credentialKind of credentialKinds) {
              const rawCredential =
                credentialKind === "none"
                  ? null
                  : credentialKind === "wrong"
                    ? "wrong-credential"
                    : credentialKind === "passphrase"
                      ? room.passphrase
                      : credentialKind === "edit-token"
                        ? room.editToken
                        : room.viewToken;
              const match = await resolveRoomCredential(
                { auth: room.auth, links: room.links },
                rawCredential
              );

              let expected: boolean;
              if (fullyOpen) {
                expected = true;
              } else if (protectedRoom) {
                expected =
                  credentialKind === "passphrase" ||
                  (credentialKind === "edit-token" && editLink);
              } else {
                expected =
                  (credentialKind === "edit-token" && editLink) ||
                  (credentialKind === "view-token" && viewLink);
              }

              for (const endpointClass of endpointClasses) {
                expect(
                  isManagementAuthorized(accessState, match),
                  `${endpointClass} protected=${protectedRoom} viewAccess=${viewAccess} editLink=${editLink} viewLink=${viewLink} credential=${credentialKind}`
                ).toBe(expected);
              }
            }
          }
        }
      }
    }
  });
});

describe("role and management helpers", () => {
  test("maps grants to roles per room protection", () => {
    for (const protectedRoom of [false, true]) {
      expect(roleForGrant("passphrase", protectedRoom)).toBe("editor");
      expect(roleForGrant("edit-link", protectedRoom)).toBe("editor");
      expect(roleForGrant("view-link", protectedRoom)).toBe(
        protectedRoom ? "viewer" : "editor"
      );
      expect(roleForGrant("public", protectedRoom)).toBe(
        protectedRoom ? "viewer" : "editor"
      );
    }
    expect(isEditorGrant("passphrase")).toBe(true);
    expect(isEditorGrant("edit-link")).toBe(true);
    expect(isEditorGrant("view-link")).toBe(false);
    expect(isEditorGrant("public")).toBe(false);
    expect(isEditorGrant("view-link", false)).toBe(true);
    expect(isEditorGrant("public", false)).toBe(true);
    expect(isEditorGrant("passphrase", true)).toBe(true);
    expect(isEditorGrant("edit-link", true)).toBe(true);
  });

  test("owner grant resolves to editor in every room state and can manage everything", () => {
    for (const protectedRoom of [false, true]) {
      for (const viewAccess of ["public", "link"] as const) {
        for (const activeEditLink of [false, true]) {
          let links = createDefaultRoomLinksState();
          if (viewAccess === "link") {
            links = withViewAccess(links, "link");
          }
          if (activeEditLink) {
            links = withShareLink(links, "edit", fakeHash("a"), 1);
          }
          const room = { protected: protectedRoom, links };
          expect(resolveAccess(room, { kind: "owner" })).toEqual({
            canView: true,
            role: "editor",
            grant: "owner",
            grantVersion: null,
            denial: null,
          });
          expect(isManagementAuthorized(room, { kind: "owner" })).toBe(true);
          expect(roleForGrant("owner", protectedRoom)).toBe("editor");
          expect(isEditorGrant("owner", protectedRoom)).toBe(true);
        }
      }
    }
  });

  test("requires editor credentials for management unless the room is fully open", () => {
    const open: StoredRoomLinks = createDefaultRoomLinksState();
    expect(
      requiresEditorCredentialForManagement({ protected: false, links: open })
    ).toBe(false);
    expect(
      requiresEditorCredentialForManagement({ protected: true, links: open })
    ).toBe(true);
    expect(
      requiresEditorCredentialForManagement({
        protected: false,
        links: withViewAccess(open, "link"),
      })
    ).toBe(true);
    expect(
      requiresEditorCredentialForManagement({
        protected: false,
        links: withShareLink(open, "edit", fakeHash("a"), 1),
      })
    ).toBe(true);
  });
});
