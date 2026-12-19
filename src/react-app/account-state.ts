import { AccountApiError, type AccountUser } from "./account-api";

export type AccountStatus = "loading" | "signed-out" | "signed-in";

export interface SignInMethods {
  google: boolean;
  magicLink: boolean;
}

export const DEFAULT_SIGN_IN_METHODS: SignInMethods = {
  google: false,
  magicLink: false,
};

export interface AccountState {
  enabled: boolean;
  status: AccountStatus;
  user: AccountUser | null;
  signIn: SignInMethods;
}

export const INITIAL_ACCOUNT_STATE: AccountState = {
  enabled: false,
  status: "loading",
  user: null,
  signIn: DEFAULT_SIGN_IN_METHODS,
};

export type AccountAction =
  | {
      type: "resolved";
      enabled: boolean;
      user: AccountUser | null;
      signIn?: SignInMethods;
    }
  | { type: "signed-out" }
  | { type: "signed-in"; user: AccountUser }
  | { type: "user-updated"; user: AccountUser };

export const accountReducer = (
  state: AccountState,
  action: AccountAction
): AccountState => {
  switch (action.type) {
    case "resolved": {
      const user = action.enabled ? action.user : null;
      return {
        enabled: action.enabled,
        status: user ? "signed-in" : "signed-out",
        user,
        signIn: action.enabled
          ? (action.signIn ?? DEFAULT_SIGN_IN_METHODS)
          : DEFAULT_SIGN_IN_METHODS,
      };
    }
    case "signed-out":
      return { ...state, status: "signed-out", user: null };
    case "signed-in":
      return { ...state, enabled: true, status: "signed-in", user: action.user };
    case "user-updated":
      if (state.status !== "signed-in") {
        return state;
      }
      return { ...state, user: action.user };
    default:
      return state;
  }
};

export interface AccountBootstrapResult {
  enabled: boolean;
  user: AccountUser | null;
  signIn: SignInMethods;
}

export interface AccountBootstrapDeps {
  fetchHealth: () => Promise<{
    accounts: boolean;
    google?: boolean;
    magicLink?: boolean;
  }>;
  fetchMe: () => Promise<AccountUser>;
}

/**
 * Health check first, then `/api/me` only when accounts are enabled. Any
 * failure falls back to a signed-out anonymous session so the app keeps
 * working without accounts.
 */
export const resolveAccountBootstrap = async (
  deps: AccountBootstrapDeps
): Promise<AccountBootstrapResult> => {
  const disabled = (): AccountBootstrapResult => ({
    enabled: false,
    user: null,
    signIn: DEFAULT_SIGN_IN_METHODS,
  });
  let enabled = false;
  let signIn: SignInMethods = DEFAULT_SIGN_IN_METHODS;
  try {
    const health = await deps.fetchHealth();
    enabled = health.accounts === true;
    if (enabled) {
      signIn = {
        google: health.google === true,
        magicLink: health.magicLink === true,
      };
    }
  } catch {
    return disabled();
  }
  if (!enabled) {
    return disabled();
  }
  try {
    const user = await deps.fetchMe();
    return { enabled: true, user, signIn };
  } catch (error) {
    if (error instanceof AccountApiError && error.code === "ACCOUNTS_DISABLED") {
      return disabled();
    }
    return { enabled: true, user: null, signIn };
  }
};

/**
 * Sign-out failures only keep the user signed in when the request could not
 * reach the server; otherwise the local session is cleared (the server is
 * idempotent and any non-network error means the session is unusable).
 */
export const isSignOutNetworkFailure = (error: unknown): boolean =>
  error instanceof AccountApiError && error.network === true;

/**
 * Presence name resolution: signed-in accounts use the saved account display
 * name (falling back to the derived Guest name when unset); signed-out and
 * accounts-disabled users keep using the local device display name.
 */
export const resolvePresenceDisplayName = (
  account: Pick<AccountState, "enabled" | "status" | "user">,
  localDisplayName: string | null
): string | null => {
  if (account.enabled && account.status === "signed-in") {
    return account.user?.displayName ?? null;
  }
  return localDisplayName;
};
