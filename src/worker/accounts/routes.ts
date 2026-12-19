import type { Context, Hono } from "hono";
import { discardRequestBody, errorResponse } from "../http";
import {
  accountsDisabledResponse,
  getAccountDb,
  handleCreateMyRoom,
  handleDeleteMyRoom,
  handleGetMe,
  handleGetMyRooms,
  handleGoogleCallback,
  handleGoogleStart,
  handleLogout,
  handlePatchMe,
  handlePatchMyRoom,
  handleRequestMagicLink,
  handleVerifyMagicLink,
  handleVisitMyRoom,
} from "./handlers";

type AccountContext = Context<{ Bindings: Env }>;

const disabledIfUnconfigured = async (
  c: AccountContext
): Promise<Response | null> => {
  if (getAccountDb(c.env)) {
    return null;
  }
  await discardRequestBody(c.req.raw);
  return accountsDisabledResponse();
};

const methodNotAllowed = async (
  c: AccountContext,
  allow: string
): Promise<Response> => {
  await discardRequestBody(c.req.raw);
  return errorResponse("METHOD_NOT_ALLOWED", "Method not allowed", 405, {
    headers: { Allow: allow },
  });
};

export const mountAccountRoutes = (app: Hono<{ Bindings: Env }>): void => {
  app.all("/api/auth/magic-link", async (c) => {
    const disabled = await disabledIfUnconfigured(c);
    if (disabled) return disabled;
    if (c.req.method.toUpperCase() !== "POST") {
      return methodNotAllowed(c, "POST");
    }
    return handleRequestMagicLink(c);
  });

  app.all("/api/auth/verify", async (c) => {
    const disabled = await disabledIfUnconfigured(c);
    if (disabled) return disabled;
    if (c.req.method.toUpperCase() !== "GET") {
      return methodNotAllowed(c, "GET");
    }
    return handleVerifyMagicLink(c);
  });

  app.all("/api/auth/google/start", async (c) => {
    const disabled = await disabledIfUnconfigured(c);
    if (disabled) return disabled;
    if (c.req.method.toUpperCase() !== "GET") {
      return methodNotAllowed(c, "GET");
    }
    return handleGoogleStart(c);
  });

  app.all("/api/auth/google/callback", async (c) => {
    const disabled = await disabledIfUnconfigured(c);
    if (disabled) return disabled;
    if (c.req.method.toUpperCase() !== "GET") {
      return methodNotAllowed(c, "GET");
    }
    return handleGoogleCallback(c);
  });

  app.all("/api/auth/logout", async (c) => {
    const disabled = await disabledIfUnconfigured(c);
    if (disabled) return disabled;
    if (c.req.method.toUpperCase() !== "POST") {
      return methodNotAllowed(c, "POST");
    }
    return handleLogout(c);
  });

  app.all("/api/me", async (c) => {
    const disabled = await disabledIfUnconfigured(c);
    if (disabled) return disabled;
    const method = c.req.method.toUpperCase();
    if (method === "GET") {
      return handleGetMe(c);
    }
    if (method === "PATCH") {
      return handlePatchMe(c);
    }
    return methodNotAllowed(c, "GET, PATCH");
  });

  app.all("/api/me/rooms", async (c) => {
    const disabled = await disabledIfUnconfigured(c);
    if (disabled) return disabled;
    const method = c.req.method.toUpperCase();
    if (method === "GET") {
      return handleGetMyRooms(c);
    }
    if (method === "POST") {
      return handleCreateMyRoom(c);
    }
    return methodNotAllowed(c, "GET, POST");
  });

  app.all("/api/me/rooms/:roomId/visit", async (c) => {
    const disabled = await disabledIfUnconfigured(c);
    if (disabled) return disabled;
    if (c.req.method.toUpperCase() !== "PUT") {
      return methodNotAllowed(c, "PUT");
    }
    return handleVisitMyRoom(c);
  });

  app.all("/api/me/rooms/:roomId", async (c) => {
    const disabled = await disabledIfUnconfigured(c);
    if (disabled) return disabled;
    const method = c.req.method.toUpperCase();
    if (method === "PATCH") {
      return handlePatchMyRoom(c);
    }
    if (method === "DELETE") {
      return handleDeleteMyRoom(c);
    }
    return methodNotAllowed(c, "PATCH, DELETE");
  });
};
