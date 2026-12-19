import { describe, expect, test } from "bun:test";
import { AccountApiError, type AccountUser } from "../../src/react-app/account-api";
import {
  INITIAL_ACCOUNT_STATE,
  accountReducer,
  isSignOutNetworkFailure,
  resolveAccountBootstrap,
  resolvePresenceDisplayName,
  type AccountState,
} from "../../src/react-app/account-state";

const USER: AccountUser = {
  id: "user-1",
  email: "ada@example.com",
  displayName: "Ada",
  createdAt: 1_700_000_000_000,
};

describe("accountReducer", () => {
  test("starts in loading with accounts hidden", () => {
    expect(INITIAL_ACCOUNT_STATE).toEqual({
      enabled: false,
      status: "loading",
      user: null,
    });
  });

  test("resolves enabled + user into signed-in and enabled + null into signed-out", () => {
    expect(
      accountReducer(INITIAL_ACCOUNT_STATE, {
        type: "resolved",
        enabled: true,
        user: USER,
      })
    ).toEqual({ enabled: true, status: "signed-in", user: USER });
    expect(
      accountReducer(INITIAL_ACCOUNT_STATE, {
        type: "resolved",
        enabled: true,
        user: null,
      })
    ).toEqual({ enabled: true, status: "signed-out", user: null });
  });

  test("disabled accounts discard any user and stay signed-out", () => {
    expect(
      accountReducer(
        { enabled: true, status: "signed-in", user: USER },
        { type: "resolved", enabled: false, user: USER }
      )
    ).toEqual({ enabled: false, status: "signed-out", user: null });
  });

  test("signs out while keeping the enabled flag", () => {
    const signedIn: AccountState = {
      enabled: true,
      status: "signed-in",
      user: USER,
    };
    expect(accountReducer(signedIn, { type: "signed-out" })).toEqual({
      enabled: true,
      status: "signed-out",
      user: null,
    });
  });

  test("signing in re-enables accounts and updates only signed-in users", () => {
    const disabled: AccountState = {
      enabled: false,
      status: "signed-out",
      user: null,
    };
    const signedIn = accountReducer(disabled, { type: "signed-in", user: USER });
    expect(signedIn).toEqual({ enabled: true, status: "signed-in", user: USER });
    expect(
      accountReducer(signedIn, {
        type: "user-updated",
        user: { ...USER, displayName: null },
      })
    ).toEqual({
      enabled: true,
      status: "signed-in",
      user: { ...USER, displayName: null },
    });
    expect(
      accountReducer(disabled, {
        type: "user-updated",
        user: { ...USER, displayName: "Ignored" },
      })
    ).toBe(disabled);
  });
});

describe("resolveAccountBootstrap", () => {
  test("skips /api/me when accounts are disabled", async () => {
    let meCalls = 0;
    const result = await resolveAccountBootstrap({
      fetchHealth: async () => ({ accounts: false }),
      fetchMe: async () => {
        meCalls += 1;
        return USER;
      },
    });
    expect(result).toEqual({ enabled: false, user: null });
    expect(meCalls).toBe(0);
  });

  test("returns the signed-in user when health and me succeed", async () => {
    const result = await resolveAccountBootstrap({
      fetchHealth: async () => ({ accounts: true }),
      fetchMe: async () => USER,
    });
    expect(result).toEqual({ enabled: true, user: USER });
  });

  test("treats a 401 from /api/me as signed-out with accounts enabled", async () => {
    const result = await resolveAccountBootstrap({
      fetchHealth: async () => ({ accounts: true }),
      fetchMe: async () => {
        throw new AccountApiError("Sign in required", {
          code: "UNAUTHENTICATED",
          status: 401,
        });
      },
    });
    expect(result).toEqual({ enabled: true, user: null });
  });

  test("falls back to accounts disabled when health fails or reports ACCOUNTS_DISABLED", async () => {
    expect(
      await resolveAccountBootstrap({
        fetchHealth: async () => {
          throw new Error("offline");
        },
        fetchMe: async () => USER,
      })
    ).toEqual({ enabled: false, user: null });

    expect(
      await resolveAccountBootstrap({
        fetchHealth: async () => ({ accounts: true }),
        fetchMe: async () => {
          throw new AccountApiError("Disabled", {
            code: "ACCOUNTS_DISABLED",
            status: 501,
          });
        },
      })
    ).toEqual({ enabled: false, user: null });
  });
});

describe("sign-out failure policy", () => {
  test("only network failures keep the user signed in and surface an error", () => {
    expect(
      isSignOutNetworkFailure(
        new AccountApiError("offline", { code: "NETWORK_ERROR", network: true })
      )
    ).toBe(true);
    expect(
      isSignOutNetworkFailure(
        new AccountApiError("cancelled", {
          code: "ABORTED",
          network: true,
          aborted: true,
        })
      )
    ).toBe(true);
    expect(
      isSignOutNetworkFailure(
        new AccountApiError("server error", {
          code: "PERSISTENCE_FAILED",
          status: 500,
        })
      )
    ).toBe(false);
    expect(isSignOutNetworkFailure(new Error("boom"))).toBe(false);
  });
});

describe("resolvePresenceDisplayName", () => {
  const signedInState = (displayName: string | null): AccountState => ({
    enabled: true,
    status: "signed-in",
    user: { ...USER, displayName },
  });

  test("uses the account display name when signed in, ignoring the local fallback", () => {
    expect(resolvePresenceDisplayName(signedInState("Ada"), "Local")).toBe("Ada");
    expect(resolvePresenceDisplayName(signedInState(null), "Local")).toBeNull();
  });

  test("keeps the local display name for signed-out and disabled accounts", () => {
    expect(
      resolvePresenceDisplayName(
        { enabled: true, status: "signed-out", user: null },
        "Local"
      )
    ).toBe("Local");
    expect(
      resolvePresenceDisplayName(
        { enabled: false, status: "signed-out", user: null },
        "Local"
      )
    ).toBe("Local");
    expect(
      resolvePresenceDisplayName(
        { enabled: false, status: "loading", user: null },
        "Local"
      )
    ).toBe("Local");
  });
});
