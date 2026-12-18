import { describe, expect, test } from "bun:test";
import {
  TERMINAL_WS_CLOSE_CODES,
  TERMINAL_WS_CLOSE_REASON_DEFAULT,
  isTerminalCloseCode,
  resolveTerminalCloseReason,
} from "../../src/react-app/hooks/socket-terminal";

describe("socket terminal close handling", () => {
  test("treats 4403 as terminal and ordinary closes as reconnectable", () => {
    expect(TERMINAL_WS_CLOSE_CODES.has(4403)).toBe(true);
    expect(isTerminalCloseCode(4403)).toBe(true);
    for (const code of [1000, 1001, 1006, 1011, 1012, 1013, 4290]) {
      expect(isTerminalCloseCode(code)).toBe(false);
      expect(resolveTerminalCloseReason(code, "LINK_REQUIRED")).toBeNull();
    }
  });

  test("resolves the terminal reason from close reason or default", () => {
    expect(resolveTerminalCloseReason(4403, "LINK_REQUIRED")).toBe(
      "LINK_REQUIRED"
    );
    expect(resolveTerminalCloseReason(4403, "  INVALID_LINK  ")).toBe(
      "INVALID_LINK"
    );
    expect(resolveTerminalCloseReason(4403, "")).toBe(
      TERMINAL_WS_CLOSE_REASON_DEFAULT
    );
    expect(resolveTerminalCloseReason(4403)).toBe(
      TERMINAL_WS_CLOSE_REASON_DEFAULT
    );
  });
});
