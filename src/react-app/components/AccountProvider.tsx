import { useCallback, useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import { AccountContext, type AccountContextValue } from "../account-context";
import {
  AccountApiError,
  fetchHealth,
  fetchMe,
  logout,
  updateMe,
  type AccountUser,
} from "../account-api";
import {
  INITIAL_ACCOUNT_STATE,
  accountReducer,
  resolveAccountBootstrap,
} from "../account-state";

export interface AccountProviderProps {
  children: ReactNode;
}

/**
 * Loads account status once on app start (health → me) and exposes account
 * actions through `useAccount()`. Kept dependency-free (React context only).
 */
const AccountProvider = ({ children }: AccountProviderProps) => {
  const [state, dispatch] = useReducer(accountReducer, INITIAL_ACCOUNT_STATE);
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    const result = await resolveAccountBootstrap({ fetchHealth, fetchMe });
    if (requestRef.current !== requestId) {
      return;
    }
    dispatch({ type: "resolved", enabled: result.enabled, user: result.user });
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      // Ignore a bootstrap that resolves after unmount or a newer refresh.
      requestRef.current += 1;
    };
  }, [refresh]);

  const signOut = useCallback(async () => {
    try {
      await logout();
    } catch {
      // Clearing local state still signs the UI out immediately; the session
      // cookie is HttpOnly and expires server-side if the request failed.
    }
    dispatch({ type: "signed-out" });
  }, []);

  const updateDisplayName = useCallback(
    async (displayName: string | null): Promise<AccountUser> => {
      try {
        const user = await updateMe({ displayName });
        dispatch({ type: "user-updated", user });
        return user;
      } catch (error) {
        if (
          error instanceof AccountApiError &&
          error.code === "UNAUTHENTICATED"
        ) {
          dispatch({ type: "signed-out" });
        }
        throw error;
      }
    },
    []
  );

  const value = useMemo<AccountContextValue>(
    () => ({
      enabled: state.enabled,
      status: state.status,
      user: state.user,
      refresh,
      signOut,
      updateDisplayName,
    }),
    [state, refresh, signOut, updateDisplayName]
  );

  return (
    <AccountContext.Provider value={value}>{children}</AccountContext.Provider>
  );
};

export default AccountProvider;
