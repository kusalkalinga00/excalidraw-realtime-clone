export interface CursorColor {
  background: string;
  stroke: string;
}

/**
 * Deterministic palette for remote collaborators. `background` is a light
 * fill used behind the cursor label; `stroke` is the stronger accent color.
 */
export const CURSOR_COLOR_PALETTE: readonly CursorColor[] = [
  { background: "#FFC9C9", stroke: "#E03131" },
  { background: "#FFD8A8", stroke: "#E8590C" },
  { background: "#FFEC99", stroke: "#F08C00" },
  { background: "#B2F2BB", stroke: "#2F9E44" },
  { background: "#96F2D7", stroke: "#0C8599" },
  { background: "#A5D8FF", stroke: "#1971C2" },
  { background: "#D0BFFF", stroke: "#6741D9" },
  { background: "#FCC2D7", stroke: "#C2255C" },
];

export interface RemoteCollaboratorProfile {
  id: string;
  username: string;
  color: CursorColor;
}

export const DISPLAY_NAME_STORAGE_KEY = "excalidraw-display-name";
export const DISPLAY_NAME_CHANGE_EVENT = "excalidraw-display-name-change";
export const DISPLAY_NAME_MAX_LENGTH = 64;

export interface DisplayNameChangeDetail {
  name: string | null;
}

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;

export type DisplayNameValidationResult =
  | { ok: true; name: string | null }
  | { ok: false; error: string };

/**
 * Validate and normalize a user-entered display name.
 *
 * Blank input is valid and means "clear the custom name" (`name: null`).
 * Control characters and names longer than 64 characters are rejected.
 */
export const validateDisplayName = (
  input: unknown
): DisplayNameValidationResult => {
  if (input === null || input === undefined) {
    return { ok: true, name: null };
  }
  if (typeof input !== "string") {
    return { ok: false, error: "Display name must be text." };
  }
  if (CONTROL_CHARACTER_PATTERN.test(input)) {
    return { ok: false, error: "Display name cannot contain control characters." };
  }
  const name = input.trim();
  if (name.length === 0) {
    return { ok: true, name: null };
  }
  if (name.length > DISPLAY_NAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `Display name must be ${DISPLAY_NAME_MAX_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, name };
};

/** Read the locally stored display name, or null when unset/unavailable. */
export const getDisplayName = (): string | null => {
  try {
    const storage = globalThis.localStorage;
    if (!storage) {
      return null;
    }
    const stored = storage.getItem(DISPLAY_NAME_STORAGE_KEY);
    if (stored === null) {
      return null;
    }
    const validation = validateDisplayName(stored);
    return validation.ok ? validation.name : null;
  } catch {
    return null;
  }
};

const notifyDisplayNameChange = (name: string | null): void => {
  if (
    typeof window === "undefined" ||
    typeof window.dispatchEvent !== "function" ||
    typeof CustomEvent === "undefined"
  ) {
    return;
  }
  try {
    window.dispatchEvent(
      new CustomEvent<DisplayNameChangeDetail>(DISPLAY_NAME_CHANGE_EVENT, {
        detail: { name },
      })
    );
  } catch {
    // Listener errors or unavailable event constructors are non-fatal.
  }
};

/**
 * Persist (or clear with null) the local display name and notify the mounted
 * room component through `DISPLAY_NAME_CHANGE_EVENT`. Invalid values are
 * ignored; callers that show inline errors should run `validateDisplayName`
 * first. Storage failures are swallowed so the room still works.
 */
export const setDisplayName = (name: string | null): void => {
  const validation = validateDisplayName(name);
  if (!validation.ok) {
    return;
  }
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      if (validation.name === null) {
        storage.removeItem(DISPLAY_NAME_STORAGE_KEY);
      } else {
        storage.setItem(DISPLAY_NAME_STORAGE_KEY, validation.name);
      }
    }
  } catch {
    // localStorage may be unavailable (private mode, quota, disabled storage).
  }
  notifyDisplayNameChange(validation.name);
};

const hashString = (value: string): number => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

/**
 * Friendly display name derived deterministically from a per-tab user id.
 * Example: `u-abc123` -> `Guest 4F2A`.
 */
export const getGuestDisplayName = (userId: string): string => {
  const seed = userId.trim() || "guest";
  const suffix = (hashString(seed) & 0xffff)
    .toString(16)
    .toUpperCase()
    .padStart(4, "0");
  return `Guest ${suffix}`;
};

export const getCursorColor = (userId: string): CursorColor => {
  const seed = userId.trim() || "guest";
  const index = hashString(seed) % CURSOR_COLOR_PALETTE.length;
  return CURSOR_COLOR_PALETTE[index];
};

/**
 * Build the Excalidraw collaborator identity fields (supported by
 * @excalidraw/excalidraw 0.18 `Collaborator`) for a remote user. Falls back
 * to the deterministic Guest name when no valid custom username was sent.
 */
export const getRemoteCollaboratorProfile = (
  userId: string,
  username?: string | null
): RemoteCollaboratorProfile => {
  const validation = validateDisplayName(username);
  return {
    id: userId,
    username:
      validation.ok && validation.name !== null
        ? validation.name
        : getGuestDisplayName(userId),
    color: getCursorColor(userId),
  };
};
