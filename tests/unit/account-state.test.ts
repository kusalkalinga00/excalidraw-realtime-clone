import { describe, expect, test } from "bun:test";
import { AccountApiError, type AccountUser } from "../../src/react-app/account-api";
import {
  DEFAULT_SIGN_IN_METHODS,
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

const BOTH_METHODS = { google: true, magicLink: true };

describe("accountReducer", () => {
  test("starts in loading with accounts hidden and no sign-in methods", () => {
    expect(INITIAL_ACCOUNT_STATE).toEqual({
      enabled: false,
      status: "loading",
      user: null,
      signIn: DEFAULT_SIGN_IN_METHODS,
    });
  });

  test("resolves enabled + user into signed-in and enabled + null into signed-out", () => {
    expect(
      accountReducer(INITIAL_ACCOUNT_STATE, {
        type: "resolved",
        enabled: true,
        user: USER,
        signIn: BOTH_METHODS,
      })
    ).toEqual({
      enabled: true,
      status: "signed-in",
      user: USER,
      signIn: BOTH_METHODS,
    });
    expect(
      accountReducer(INITIAL_ACCOUNT_STATE, {
        type: "resolved",
        enabled: true,
        user: null,
        signIn: { google: true, magicLink: false },
      })
    ).toEqual({
      enabled: true,
      status: "signed-out",
      user: null,
      signIn: { google: true, magicLink: false },
    });
  });

  test("disabled accounts discard any user and sign-in methods", () => {
    expect(
      accountReducer(
        {
          enabled: true,
          status: "signed-in",
          user: USER,
          signIn: BOTH_METHODS,
        },
        { type: "resolved", enabled: false, user: USER, signIn: BOTH_METHODS }
      )
    ).toEqual({
      enabled: false,
      status: "signed-out",
      user: null,
      signIn: DEFAULT_SIGN_IN_METHODS,
    });
  });

  test("signs out while keeping the enabled flag and sign-in methods", () => {
    const signedIn: AccountState = {
      enabled: true,
      status: "signed-in",
      user: USER,
      signIn: BOTH_METHODS,
    };
    expect(accountReducer(signedIn, { type: "signed-out" })).toEqual({
      enabled: true,
      status: "signed-out",
      user: null,
      signIn: BOTH_METHODS,
    });
  });

  test("signing in re-enables accounts and updates only signed-in users", () => {
    const disabled: AccountState = {
      enabled: false,
      status: "signed-out",
      user: null,
      signIn: DEFAULT_SIGN_IN_METHODS,
    };
    const signedIn = accountReducer(disabled, { type: "signed-in", user: USER });
    expect(signedIn).toEqual({
      enabled: true,
      status: "signed-in",
      user: USER,
      signIn: DEFAULT_SIGN_IN_METHODS,
    });
    expect(
      accountReducer(signedIn, {
        type: "user-updated",
        user: { ...USER, displayName: null },
      })
    ).toEqual({
      enabled: true,
      status: "signed-in",
      user: { ...USER, displayName: null },
      signIn: DEFAULT_SIGN_IN_METHODS,
    });
    const signedOut = accountReducer(disabled, {
      type: "resolved",
      enabled: true,
      user: null,
      signIn: BOTH_METHODS,
    });
    expect(
      accountReducer(signedOut, {
        type: "user-updated",
        user: { ...USER, displayName: "Ignored" },
      })
    ).toBe(signedOut);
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
    expect(result).toEqual({
      enabled: false,
      user: null,
      signIn: DEFAULT_SIGN_IN_METHODS,
    });
    expect(meCalls).toBe(0);
  });

  test("returns the signed-in user and sign-in method flags from health", async () => {
    const result = await resolveAccountBootstrap({
      fetchHealth: async () => ({
        accounts: true,
        google: true,
        magicLink: true,
      }),
      fetchMe: async () => USER,
    });
    expect(result).toEqual({
      enabled: true,
      user: USER,
      signIn: { google: true, magicLink: true },
    });

    const googleOnly = await resolveAccountBootstrap({
      fetchHealth: async () => ({
        accounts: true,
        google: true,
        magicLink: false,
      }),
      fetchMe: async () => USER,
    });
    expect(googleOnly.signIn).toEqual({ google: true, magicLink: false });

    const missingFlags = await resolveAccountBootstrap({
      fetchHealth: async () => ({ accounts: true }),
      fetchMe: async () => USER,
    });
    expect(missingFlags.signIn).toEqual(DEFAULT_SIGN_IN_METHODS);
  });

  test("treats a 401 from /api/me as signed-out with accounts enabled", async () => {
    const result = await resolveAccountBootstrap({
      fetchHealth: async () => ({
        accounts: true,
        google: true,
        magicLink: false,
      }),
      fetchMe: async () => {
        throw new AccountApiError("Sign in required", {
          code: "UNAUTHENTICATED",
          status: 401,
        });
      },
    });
    expect(result).toEqual({
      enabled: true,
      user: null,
      signIn: { google: true, magicLink: false },
    });
  });

  test("falls back to accounts disabled when health fails or reports ACCOUNTS_DISABLED", async () => {
    expect(
      await resolveAccountBootstrap({
        fetchHealth: async () => {
          throw new Error("offline");
        },
        fetchMe: async () => USER,
      })
    ).toEqual({
      enabled: false,
      user: null,
      signIn: DEFAULT_SIGN_IN_METHODS,
    });

    expect(
      await resolveAccountBootstrap({
        fetchHealth: async () => ({
          accounts: true,
          google: true,
          magicLink: true,
        }),
        fetchMe: async () => {
          throw new AccountApiError("Disabled", {
            code: "ACCOUNTS_DISABLED",
            status: 501,
          });
        },
      })
    ).toEqual({
      enabled: false,
      user: null,
      signIn: DEFAULT_SIGN_IN_METHODS,
    });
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
  const state = (
    overrides: Partial<AccountState>,
    displayName: string | null = null
  ): AccountState => ({
    enabled: true,
    status: "signed-in",
    user: { ...USER, displayName },
    signIn: BOTH_METHODS,
    ...overrides,
  });

  test("uses the account display name when signed in, ignoring the local fallback", () => {
    expect(resolvePresenceDisplayName(state({}, "Ada"), "Local")).toBe("Ada");
    expect(resolvePresenceDisplayName(state({}, null), "Local")).toBeNull();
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
