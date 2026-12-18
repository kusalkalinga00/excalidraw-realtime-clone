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
 * @excalidraw/excalidraw 0.18 `Collaborator`) for a remote user.
 */
export const getRemoteCollaboratorProfile = (
  userId: string
): RemoteCollaboratorProfile => ({
  id: userId,
  username: getGuestDisplayName(userId),
  color: getCursorColor(userId),
});
