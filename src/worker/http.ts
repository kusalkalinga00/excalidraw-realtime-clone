export const jsonResponse = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });

export const errorResponse = (
  code: string,
  message: string,
  status: number,
  extra: {
    headers?: Record<string, string>;
    retryAfterSeconds?: number;
    retryAfterMs?: number;
  } = {}
): Response => {
  const body: Record<string, unknown> = { code, message };
  const headers: Record<string, string> = { ...(extra.headers ?? {}) };
  if (extra.retryAfterSeconds !== undefined) {
    body.retryAfterSeconds = extra.retryAfterSeconds;
    if (headers["Retry-After"] === undefined) {
      headers["Retry-After"] = String(extra.retryAfterSeconds);
    }
  }
  if (extra.retryAfterMs !== undefined) {
    body.retryAfterMs = extra.retryAfterMs;
  }
  return jsonResponse(body, status, headers);
};

export const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
