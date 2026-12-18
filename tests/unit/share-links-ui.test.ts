import { describe, expect, test } from "bun:test";
import {
  ACTIVE_LINK_WITHOUT_TOKEN_LABEL,
  LINK_ONLY_CONFIRM_TEXT,
  RESET_LINK_CONFIRM_TEXT,
  VIEW_ACCESS_OPTIONS,
  canManageLinks,
  describeLinkRole,
  describeRoomAccessNote,
  describeShareAccessLine,
  getLinkRole,
  getLinkRowState,
  getShareDialogMode,
  isRoomFullyOpen,
  mapShareLinksError,
  reconcileCreatedLinkTokens,
  shouldDropStoredLinkToken,
} from "../../src/react-app/share-links-ui";
import type { RoomLinksState } from "../../src/types/event.schema";

const TOKEN_VIEW = "V".repeat(43);
const TOKEN_EDIT = "E".repeat(43);

const makeState = (
  overrides: Partial<RoomLinksState> = {}
): RoomLinksState => ({
  viewAccess: "public",
  links: {
    view: { active: false, createdAt: null },
    edit: { active: false, createdAt: null },
  },
  ...overrides,
});

describe("stored link token staleness", () => {
  const activeLinks = (viewCreatedAt: number | null, editCreatedAt: number | null) =>
    makeState({
      links: {
        view: {
          active: viewCreatedAt !== null,
          createdAt: viewCreatedAt,
        },
        edit: {
          active: editCreatedAt !== null,
          createdAt: editCreatedAt,
        },
      },
    });

  test("drops known-kind tokens when that link is revoked or rotated", () => {
    const previous = activeLinks(1000, 2000);
    expect(
      shouldDropStoredLinkToken({
        kind: "view",
        previous,
        next: makeState(),
      })
    ).toBe(true);
    expect(
      shouldDropStoredLinkToken({
        kind: "view",
        previous,
        next: activeLinks(1001, 2000),
      })
    ).toBe(true);
    expect(
      shouldDropStoredLinkToken({
        kind: "view",
        previous,
        next: activeLinks(1000, 3000),
      })
    ).toBe(false);
    expect(
      shouldDropStoredLinkToken({
        kind: "edit",
        previous,
        next: activeLinks(1000, 2001),
      })
    ).toBe(true);
    expect(
      shouldDropStoredLinkToken({
        kind: "edit",
        previous,
        next: activeLinks(1500, 2000),
      })
    ).toBe(false);
    // First observed state: keep an active token, drop when kind inactive.
    expect(
      shouldDropStoredLinkToken({
        kind: "view",
        previous: null,
        next: activeLinks(1000, null),
      })
    ).toBe(false);
    expect(
      shouldDropStoredLinkToken({
        kind: "view",
        previous: null,
        next: activeLinks(null, 2000),
      })
    ).toBe(true);
  });

  test("drops unknown-kind tokens on any links change or when none are active", () => {
    const previous = activeLinks(1000, 2000);
    expect(
      shouldDropStoredLinkToken({
        kind: null,
        previous,
        next: activeLinks(1000, 2000),
      })
    ).toBe(false);
    expect(
      shouldDropStoredLinkToken({
        kind: null,
        previous,
        next: activeLinks(1001, 2000),
      })
    ).toBe(true);
    expect(
      shouldDropStoredLinkToken({
        kind: null,
        previous: null,
        next: activeLinks(1000, 2000),
      })
    ).toBe(false);
    expect(
      shouldDropStoredLinkToken({
        kind: null,
        previous: null,
        next: makeState(),
      })
    ).toBe(true);
  });
});

describe("share dialog copy constants", () => {
  test("exposes required labels and confirmations", () => {
    expect(VIEW_ACCESS_OPTIONS.map((option) => option.value)).toEqual([
      "public",
      "link",
    ]);
    expect(VIEW_ACCESS_OPTIONS[0].label).toBe(
      "Anyone with the room URL can view"
    );
    expect(VIEW_ACCESS_OPTIONS[1].label).toBe(
      "Only people with a link can open"
    );
    expect(LINK_ONLY_CONFIRM_TEXT).toBe(
      "People without a link will be disconnected."
    );
    expect(RESET_LINK_CONFIRM_TEXT).toBe("The old link will stop working.");
  });
});

describe("link role matrix explanations", () => {
  test("edit links always grant editor", () => {
    for (const protectedRoom of [true, false]) {
      for (const viewAccess of ["public", "link"] as const) {
        expect(getLinkRole("edit", protectedRoom)).toBe("editor");
        expect(
          describeLinkRole({ kind: "edit", protectedRoom, viewAccess })
        ).toContain("edit");
      }
    }
  });

  test("view links grant viewer only on protected rooms and note unprotected editing", () => {
    expect(getLinkRole("view", true)).toBe("viewer");
    expect(getLinkRole("view", false)).toBe("editor");
    expect(
      describeLinkRole({
        kind: "view",
        protectedRoom: true,
        viewAccess: "public",
      })
    ).toBe("Anyone with this link can view the room, but can't edit.");
    expect(
      describeLinkRole({
        kind: "view",
        protectedRoom: true,
        viewAccess: "link",
      })
    ).toContain("open the room and view it");
    for (const viewAccess of ["public", "link"] as const) {
      const copy = describeLinkRole({
        kind: "view",
        protectedRoom: false,
        viewAccess,
      });
      expect(copy).toContain("can edit");
      expect(copy).toContain("Set a passphrase");
    }
    expect(describeRoomAccessNote(false)).toContain("Set a passphrase");
    expect(describeRoomAccessNote(true)).toContain("View link holders can only view");
  });
});

describe("member share line", () => {
  test("describes who can open the copied link across room states", () => {
    expect(
      describeShareAccessLine({
        protectedRoom: false,
        viewAccess: "public",
        role: "editor",
        joinedWithLink: false,
      })
    ).toBe("Anyone with the room URL can open and edit this room.");
    expect(
      describeShareAccessLine({
        protectedRoom: true,
        viewAccess: "public",
        role: "viewer",
        joinedWithLink: false,
      })
    ).toContain("Anyone with the room URL can view it");
    expect(
      describeShareAccessLine({
        protectedRoom: true,
        viewAccess: "public",
        role: "viewer",
        joinedWithLink: true,
      })
    ).toBe("Anyone with this link can view the room, but can't edit.");
    expect(
      describeShareAccessLine({
        protectedRoom: true,
        viewAccess: "link",
        role: "viewer",
        joinedWithLink: true,
      })
    ).toBe(
      "Only people with this link can open the room. They can view it, not edit."
    );
    expect(
      describeShareAccessLine({
        protectedRoom: true,
        viewAccess: "link",
        role: "editor",
        joinedWithLink: true,
      })
    ).toContain("They can edit it");
    expect(
      describeShareAccessLine({
        protectedRoom: false,
        viewAccess: null,
        role: "viewer",
        joinedWithLink: false,
      })
    ).toContain("Checking");
  });
});

describe("share dialog mode and management permissions", () => {
  const links = makeState().links;

  test("viewers and non-credentialed editors in locked-down rooms are members", () => {
    expect(
      getShareDialogMode({
        accessReady: true,
        role: "viewer",
        protectedRoom: true,
        viewAccess: "public",
        links,
        hasCredential: true,
      })
    ).toBe("member");
    // Unprotected public + active edit link requires a credential to manage.
    expect(
      getShareDialogMode({
        accessReady: true,
        role: "editor",
        protectedRoom: false,
        viewAccess: "public",
        links: {
          view: { active: false, createdAt: null },
          edit: { active: true, createdAt: 5 },
        },
        hasCredential: false,
      })
    ).toBe("member");
    expect(
      getShareDialogMode({
        accessReady: true,
        role: "editor",
        protectedRoom: false,
        viewAccess: "public",
        links: {
          view: { active: false, createdAt: null },
          edit: { active: true, createdAt: 5 },
        },
        hasCredential: true,
      })
    ).toBe("manager");
  });

  test("editors who can manage in fully open or credentialed rooms see manager mode", () => {
    expect(
      getShareDialogMode({
        accessReady: true,
        role: "editor",
        protectedRoom: false,
        viewAccess: "public",
        links,
        hasCredential: false,
      })
    ).toBe("manager");
    expect(
      getShareDialogMode({
        accessReady: true,
        role: "editor",
        protectedRoom: true,
        viewAccess: "link",
        links,
        hasCredential: true,
      })
    ).toBe("manager");
    expect(
      getShareDialogMode({
        accessReady: false,
        role: "editor",
        protectedRoom: true,
        viewAccess: "link",
        links,
        hasCredential: true,
      })
    ).toBe("loading");
    expect(
      getShareDialogMode({
        accessReady: true,
        role: "editor",
        protectedRoom: true,
        viewAccess: null,
        links: null,
        hasCredential: true,
      })
    ).toBe("loading");
  });

  test("canManageLinks and isRoomFullyOpen follow the server management rule", () => {
    expect(
      isRoomFullyOpen({
        protectedRoom: false,
        viewAccess: "public",
        editLinkActive: false,
      })
    ).toBe(true);
    expect(
      isRoomFullyOpen({
        protectedRoom: false,
        viewAccess: "link",
        editLinkActive: false,
      })
    ).toBe(false);
    expect(
      isRoomFullyOpen({
        protectedRoom: false,
        viewAccess: "public",
        editLinkActive: true,
      })
    ).toBe(false);
    expect(
      canManageLinks({
        role: "viewer",
        protectedRoom: false,
        viewAccess: "public",
        editLinkActive: false,
        hasCredential: true,
      })
    ).toBe(false);
    expect(
      canManageLinks({
        role: "editor",
        protectedRoom: false,
        viewAccess: "public",
        editLinkActive: false,
        hasCredential: false,
      })
    ).toBe(true);
  });
});

describe("link row state and cached token reconciliation", () => {
  test("derives inactive, active-with-token, and active-without-token rows", () => {
    const inactive = getLinkRowState("view", makeState(), {});
    expect(inactive).toEqual({
      kind: "view",
      active: false,
      createdAt: null,
      token: null,
      canCopy: false,
      statusLabel: "Not created",
    });

    const activeState = makeState({
      links: {
        view: { active: true, createdAt: 10 },
        edit: { active: true, createdAt: 20 },
      },
    });
    expect(
      getLinkRowState("view", activeState, { view: TOKEN_VIEW })
    ).toMatchObject({
      active: true,
      createdAt: 10,
      token: TOKEN_VIEW,
      canCopy: true,
      statusLabel: "Active",
    });
    expect(getLinkRowState("edit", activeState, {})).toMatchObject({
      active: true,
      token: null,
      canCopy: false,
      statusLabel: ACTIVE_LINK_WITHOUT_TOKEN_LABEL,
    });
    expect(getLinkRowState("view", null, { view: TOKEN_VIEW })).toMatchObject({
      active: false,
      token: null,
      statusLabel: "Not created",
    });
  });

  test("clears cached tokens on revoke, rotation, or inactive previous state", () => {
    const created = { view: TOKEN_VIEW, edit: TOKEN_EDIT };
    const previous = makeState({
      links: {
        view: { active: true, createdAt: 10 },
        edit: { active: true, createdAt: 20 },
      },
    });
    const unchanged = makeState({
      links: {
        view: { active: true, createdAt: 10 },
        edit: { active: true, createdAt: 21 },
      },
    });
    expect(reconcileCreatedLinkTokens(created, previous, unchanged)).toEqual({
      view: TOKEN_VIEW,
    });

    const revoked = makeState({
      links: {
        view: { active: false, createdAt: null },
        edit: { active: true, createdAt: 20 },
      },
    });
    expect(reconcileCreatedLinkTokens(created, previous, revoked)).toEqual({
      edit: TOKEN_EDIT,
    });

    const recreated = makeState({
      links: {
        view: { active: true, createdAt: 11 },
        edit: { active: true, createdAt: 20 },
      },
    });
    expect(
      reconcileCreatedLinkTokens(
        { view: TOKEN_VIEW, edit: TOKEN_EDIT },
        {
          viewAccess: "public",
          links: {
            view: { active: false, createdAt: null },
            edit: { active: true, createdAt: 20 },
          },
        },
        recreated
      )
    ).toEqual({ edit: TOKEN_EDIT });

    // Initial load (no previous state) keeps locally cached tokens.
    expect(reconcileCreatedLinkTokens(created, null, recreated)).toEqual(
      created
    );
  });
});

describe("share dialog error mapping", () => {
  test("maps auth, rate limit, network, and generic failures", () => {
    expect(mapShareLinksError({ code: "INVALID_TOKEN" }, "create")).toBe(
      "Unlock editing to manage links."
    );
    expect(mapShareLinksError({ status: 401 }, "access")).toBe(
      "Unlock editing to manage links."
    );
    expect(
      mapShareLinksError(
        { code: "RATE_LIMITED", retryAfterMs: 2500 },
        "revoke"
      )
    ).toBe("Too many attempts. Try again in 3 seconds.");
    expect(mapShareLinksError({ status: 429 }, "access")).toBe(
      "Too many attempts. Try again in a minute."
    );
    expect(mapShareLinksError({ network: true }, "load")).toContain(
      "Couldn't reach the room"
    );
    expect(mapShareLinksError({ code: "HTTP_500" }, "load")).toBe(
      "Couldn't load sharing settings. Try again."
    );
    expect(mapShareLinksError({ code: "HTTP_500" }, "rotate")).toBe(
      "Couldn't update sharing settings. Try again."
    );
    const message = mapShareLinksError(
      { code: "INVALID_TOKEN", message: "secret-token-leak" },
      "access"
    );
    expect(message).not.toContain("secret-token-leak");
  });
});
