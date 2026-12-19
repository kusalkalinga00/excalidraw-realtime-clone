import type {
  RoomLinksState,
  ShareLinkKind,
  ViewAccess,
} from "../types/event.schema";
import type { CreatedRoomLinks, StoredLinkKind } from "./link-tokens";
import { formatRetryDelay, type AccessRole } from "./room-access";

export const VIEW_ACCESS_OPTIONS: ReadonlyArray<{
  value: ViewAccess;
  label: string;
}> = [
  { value: "public", label: "Anyone with the room URL can view" },
  { value: "link", label: "Only people with a link can open" },
];

export const LINK_ONLY_CONFIRM_TEXT =
  "People without a link will be disconnected.";
export const RESET_LINK_CONFIRM_TEXT = "The old link will stop working.";
export const ACTIVE_LINK_WITHOUT_TOKEN_LABEL =
  "Active — reset to get a copyable link";

export interface LinkRoleInput {
  kind: ShareLinkKind;
  protectedRoom: boolean;
  viewAccess: ViewAccess;
}

/**
 * Role granted by a share link under the server role matrix: edit links are
 * always editor; view links are viewer only when the room has a passphrase
 * (unprotected rooms let anyone who can open the room edit).
 */
export const getLinkRole = (
  kind: ShareLinkKind,
  protectedRoom: boolean
): AccessRole => {
  if (kind === "edit") {
    return "editor";
  }
  return protectedRoom ? "viewer" : "editor";
};

export const describeLinkRole = ({
  kind,
  protectedRoom,
  viewAccess,
}: LinkRoleInput): string => {
  if (kind === "edit") {
    if (!protectedRoom) {
      return viewAccess === "link"
        ? "Anyone with this link can open the room and edit, manage links, and set a passphrase."
        : "Anyone with this link can edit. The room has no passphrase, so everyone who can open it can already edit.";
    }
    return viewAccess === "link"
      ? "Anyone with this link can open the room, edit, manage links, and change the passphrase."
      : "Anyone with this link can edit, manage links, and change the passphrase.";
  }
  if (!protectedRoom) {
    return "Anyone with this link can edit, because the room has no passphrase. Set a passphrase for a real view-only link.";
  }
  return viewAccess === "link"
    ? "Anyone with this link can open the room and view it, but can't edit."
    : "Anyone with this link can view the room, but can't edit.";
};

export const describeRoomAccessNote = (protectedRoom: boolean): string =>
  protectedRoom
    ? "Passphrase and edit link holders can edit. View link holders can only view."
    : "This room has no passphrase, so anyone who can open it can edit. Set a passphrase in Room access for a real view-only link.";

export interface ShareAccessLineInput {
  protectedRoom: boolean;
  viewAccess: ViewAccess | null;
  role: AccessRole;
  joinedWithLink: boolean;
}

/** Short explanation shown to members who can only copy their room link. */
export const describeShareAccessLine = ({
  protectedRoom,
  viewAccess,
  role,
  joinedWithLink,
}: ShareAccessLineInput): string => {
  if (viewAccess === null) {
    return "Checking who can open this room…";
  }
  if (viewAccess === "link") {
    if (joinedWithLink) {
      return role === "editor"
        ? "Only people with this link can open the room. They can edit it."
        : "Only people with this link can open the room. They can view it, not edit.";
    }
    return protectedRoom
      ? "Only people with a link can open this room. Ask an editor for a link."
      : "Only people with a link can open this room. Anyone who opens it can edit.";
  }
  if (protectedRoom) {
    if (joinedWithLink) {
      return role === "editor"
        ? "Anyone with this link can edit the room."
        : "Anyone with this link can view the room, but can't edit.";
    }
    return role === "editor"
      ? "Anyone with the room URL can view it. You can edit with your passphrase."
      : "Anyone with the room URL can view it. Editing requires the passphrase.";
  }
  return "Anyone with the room URL can open and edit this room.";
};

export interface RoomManagementState {
  protectedRoom: boolean;
  viewAccess: ViewAccess;
  editLinkActive: boolean;
}

export const isRoomFullyOpen = (state: RoomManagementState): boolean =>
  !state.protectedRoom &&
  state.viewAccess === "public" &&
  !state.editLinkActive;

export interface CanManageLinksInput extends RoomManagementState {
  role: AccessRole;
  hasCredential: boolean;
}

/**
 * Management is open to editors when the room is fully open (anonymous
 * management allowed) or when the editor holds a credential that resolves to
 * editor (passphrase or link token).
 */
export const canManageLinks = ({
  role,
  protectedRoom,
  viewAccess,
  editLinkActive,
  hasCredential,
}: CanManageLinksInput): boolean => {
  if (role !== "editor") {
    return false;
  }
  return (
    isRoomFullyOpen({ protectedRoom, viewAccess, editLinkActive }) ||
    hasCredential
  );
};

export type ShareDialogMode = "manager" | "member" | "loading";

export interface DeriveShareDialogModeInput {
  accessReady: boolean;
  role: AccessRole;
  protectedRoom: boolean;
  viewAccess: ViewAccess | null;
  links: RoomLinksState["links"] | null;
  hasCredential: boolean;
}

export const getShareDialogMode = ({
  accessReady,
  role,
  protectedRoom,
  viewAccess,
  links,
  hasCredential,
}: DeriveShareDialogModeInput): ShareDialogMode => {
  if (!accessReady) {
    return "loading";
  }
  if (role !== "editor") {
    return "member";
  }
  if (viewAccess === null || links === null) {
    return "loading";
  }
  return canManageLinks({
    role,
    protectedRoom,
    viewAccess,
    editLinkActive: links.edit.active,
    hasCredential,
  })
    ? "manager"
    : "member";
};

export interface LinkRowState {
  kind: ShareLinkKind;
  active: boolean;
  createdAt: number | null;
  token: string | null;
  canCopy: boolean;
  statusLabel: string;
}

export const getLinkRowState = (
  kind: ShareLinkKind,
  state: RoomLinksState | null,
  created: CreatedRoomLinks
): LinkRowState => {
  const info = state?.links[kind] ?? null;
  const active = Boolean(info?.active);
  const createdAt = info?.createdAt ?? null;
  const cached = created[kind] ?? null;
  const token = active && cached ? cached : null;
  const statusLabel = !active
    ? "Not created"
    : token
      ? "Active"
      : ACTIVE_LINK_WITHOUT_TOKEN_LABEL;
  return {
    kind,
    active,
    createdAt,
    token,
    canCopy: Boolean(token),
    statusLabel,
  };
};

/**
 * Drop cached created-link tokens when a link is revoked or rotated elsewhere
 * (`createdAt` changes) so the UI never offers a stale token as copyable.
 */
export const reconcileCreatedLinkTokens = (
  created: CreatedRoomLinks,
  previous: RoomLinksState | null,
  next: RoomLinksState
): CreatedRoomLinks => {
  const result: CreatedRoomLinks = { ...created };
  for (const kind of ["view", "edit"] as const) {
    if (!result[kind]) {
      continue;
    }
    const nextLink = next.links[kind];
    if (!nextLink.active) {
      delete result[kind];
      continue;
    }
    const previousLink = previous?.links[kind];
    if (
      previousLink &&
      (!previousLink.active || previousLink.createdAt !== nextLink.createdAt)
    ) {
      delete result[kind];
    }
  }
  return result;
};

export interface DropStoredLinkTokenInput {
  kind: StoredLinkKind | null;
  previous: RoomLinksState | null;
  next: RoomLinksState;
}

/**
 * Decide whether a stored link token is proven dead by a links state update
 * (a revoke or rotation). When the token kind is unknown, any observed change
 * is treated as potentially affecting it until the server auth reply identifies
 * the kind.
 */
export const shouldDropStoredLinkToken = ({
  kind,
  previous,
  next,
}: DropStoredLinkTokenInput): boolean => {
  if (kind) {
    const info = next.links[kind];
    if (!info.active) {
      return true;
    }
    const prev = previous?.links[kind];
    if (
      prev &&
      (prev.active !== info.active || prev.createdAt !== info.createdAt)
    ) {
      return true;
    }
    return false;
  }
  if (previous) {
    for (const linkKind of ["view", "edit"] as const) {
      const info = next.links[linkKind];
      const prev = previous.links[linkKind];
      if (
        prev.active !== info.active ||
        prev.createdAt !== info.createdAt
      ) {
        return true;
      }
    }
    return false;
  }
  return !next.links.view.active && !next.links.edit.active;
};

export interface ShareLinksFailureLike {
  code?: string;
  message?: string;
  status?: number;
  retryAfterMs?: number;
  network?: boolean;
  aborted?: boolean;
}

export type ShareLinkAction = "load" | "access" | "create" | "rotate" | "revoke";

/** Map links-management HTTP/WS failures to concise inline copy. */
export const mapShareLinksError = (
  failure: ShareLinksFailureLike,
  action: ShareLinkAction = "access"
): string => {
  if (failure.network) {
    return "Couldn't reach the room. Check your connection and try again.";
  }
  const code = failure.code?.trim().toUpperCase() ?? "";
  if (code === "INVALID_TOKEN" || failure.status === 401) {
    return "Unlock editing to manage links.";
  }
  if (code === "RATE_LIMITED" || failure.status === 429) {
    const retry = failure.retryAfterMs;
    return typeof retry === "number" && Number.isFinite(retry) && retry > 0
      ? `Too many attempts. Try again in ${formatRetryDelay(retry)}.`
      : "Too many attempts. Try again in a minute.";
  }
  if (action === "load") {
    return "Couldn't load sharing settings. Try again.";
  }
  return "Couldn't update sharing settings. Try again.";
};
