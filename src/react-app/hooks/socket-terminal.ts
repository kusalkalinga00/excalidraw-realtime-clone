/** Close codes that end the session instead of triggering a reconnect. */
export const TERMINAL_WS_CLOSE_CODES: ReadonlySet<number> = new Set([4403]);

export const TERMINAL_WS_CLOSE_REASON_DEFAULT = "LINK_REQUIRED";

export const isTerminalCloseCode = (code: number): boolean =>
  TERMINAL_WS_CLOSE_CODES.has(code);

/**
 * Resolve a terminal reason for close codes that must not reconnect (4403 =
 * the room requires a link/passphrase credential). Returns null for ordinary
 * closes that should reconnect with backoff.
 */
export const resolveTerminalCloseReason = (
  code: number,
  reason?: string
): string | null => {
  if (!isTerminalCloseCode(code)) {
    return null;
  }
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  return trimmed.length > 0 ? trimmed : TERMINAL_WS_CLOSE_REASON_DEFAULT;
};
