import { createContext, useContext } from "react";
import { AccountApiError, type AccountUser } from "./account-api";
import {
  DEFAULT_SIGN_IN_METHODS,
  type AccountStatus,
  type SignInMethods,
} from "./account-state";

export interface AccountContextValue {
  enabled: boolean;
  status: AccountStatus;
  user: AccountUser | null;
  signIn: SignInMethods;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  updateDisplayName: (displayName: string | null) => Promise<AccountUser>;
}

/**
 * Default used only when a component renders outside `AccountProvider`
 * (e.g. isolated previews/tests): accounts stay hidden and actions are inert.
 */
export const DEFAULT_ACCOUNT_CONTEXT: AccountContextValue = {
  enabled: false,
  status: "signed-out",
  user: null,
  signIn: DEFAULT_SIGN_IN_METHODS,
  refresh: async () => {},
  signOut: async () => {},
  updateDisplayName: async () => {
    throw new AccountApiError("Accounts aren't enabled on this server", {
      code: "ACCOUNTS_DISABLED",
      status: 501,
    });
  },
};

export const AccountContext = createContext<AccountContextValue>(
  DEFAULT_ACCOUNT_CONTEXT
);

export const useAccount = (): AccountContextValue => useContext(AccountContext);
