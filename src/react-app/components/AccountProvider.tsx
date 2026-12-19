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
  isSignOutNetworkFailure,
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
    dispatch({
      type: "resolved",
      enabled: result.enabled,
      user: result.user,
      signIn: result.signIn,
    });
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
    } catch (error) {
      if (isSignOutNetworkFailure(error)) {
        // Stay signed in and let the menu surface the network error.
        throw error;
      }
      // Non-network failures (e.g. an already-gone session) still clear the
      // local account state; logout is idempotent server-side.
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
      signIn: state.signIn,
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
