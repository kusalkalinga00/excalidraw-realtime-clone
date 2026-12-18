import { z } from "zod";

export const PROTOCOL_LIMITS = {
  /** Maximum UTF-8 byte length of a single WebSocket text message. */
  maxMessageBytes: 4 * 1024 * 1024,
  maxElementsPerMessage: 5000,
  maxFilesPerMessage: 100,
  /** Maximum dataURL string length for a single embedded image file. */
  maxFileDataUrlChars: 3 * 1024 * 1024,
  maxIdLength: 256,
  maxTypeLength: 64,
} as const;

/**
 * Structural schema for an Excalidraw element.
 *
 * Only the fields required for conflict resolution are validated; all other
 * Excalidraw fields (x, y, points, seed, ...) are preserved as-is. Deleted
 * elements (tombstones) are regular elements with `isDeleted: true` and are
 * kept in the scene forever.
 */
export const ExcalidrawElementSchema = z.looseObject({
  id: z.string().min(1).max(PROTOCOL_LIMITS.maxIdLength),
  type: z.string().min(1).max(PROTOCOL_LIMITS.maxTypeLength),
  version: z.number().finite(),
  versionNonce: z.number().finite(),
  isDeleted: z.boolean(),
});

export type SyncElement = z.infer<typeof ExcalidrawElementSchema>;

/** Schema for an Excalidraw binary file (embedded image). */
export const BinaryFileSchema = z.looseObject({
  id: z.string().min(1).max(PROTOCOL_LIMITS.maxIdLength),
  mimeType: z.string().min(1).max(PROTOCOL_LIMITS.maxTypeLength),
  dataURL: z.string().min(1).max(PROTOCOL_LIMITS.maxFileDataUrlChars),
  created: z.number().finite(),
});

export type SyncFile = z.infer<typeof BinaryFileSchema>;

const BinaryFilesRecordSchema = z
  .record(z.string(), BinaryFileSchema)
  .refine(
    (files) => Object.keys(files).length <= PROTOCOL_LIMITS.maxFilesPerMessage,
    {
      message: `Too many files (max ${PROTOCOL_LIMITS.maxFilesPerMessage})`,
    }
  );

export const PointerEventSchema = z.object({
  type: z.literal("pointer"),
  data: z.object({
    userId: z.string().min(1).max(PROTOCOL_LIMITS.maxIdLength),
    x: z.number().finite(),
    y: z.number().finite(),
  }),
});

export const ExcalidrawElementChangeSchema = z.object({
  type: z.literal("elementChange"),
  data: z
    .array(ExcalidrawElementSchema)
    .max(PROTOCOL_LIMITS.maxElementsPerMessage),
  files: BinaryFilesRecordSchema.optional(),
  revision: z.number().int().nonnegative().optional(),
});

export const ErrorMessageSchema = z.object({
  type: z.literal("error"),
  code: z.string().min(1),
  message: z.string(),
});

export type PointerEvent = z.infer<typeof PointerEventSchema>;
export type ExcalidrawElementChange = z.infer<
  typeof ExcalidrawElementChangeSchema
>;
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;

export const BufferEvent = z.union([
  PointerEventSchema,
  ExcalidrawElementChangeSchema,
]);

export type BufferEventType = z.infer<typeof BufferEvent>;

export const ServerMessageSchema = z.union([
  PointerEventSchema,
  ExcalidrawElementChangeSchema,
  ErrorMessageSchema,
]);

export type ServerMessage = z.infer<typeof ServerMessageSchema>;

export type ClientMessage =
  | { type: "setup" }
  | PointerEvent
  | ExcalidrawElementChange;

export type ParseClientMessageResult =
  | { ok: true; message: ClientMessage }
  | {
      ok: false;
      code:
        | "MESSAGE_TOO_LARGE"
        | "INVALID_JSON"
        | "INVALID_MESSAGE"
        | "UNKNOWN_MESSAGE_TYPE"
        | "INVALID_PAYLOAD";
      error: string;
    };

const textEncoder = new TextEncoder();

export const getUtf8ByteLength = (value: string): number =>
  textEncoder.encode(value).byteLength;

const formatZodError = (error: z.ZodError): string =>
  error.issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.length ? issue.path.join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");

/**
 * Validate and parse a raw client frame before it touches any room state.
 *
 * - Raw "setup" (and JSON `{ type: "setup" }`) are accepted.
 * - Messages are bounded by PROTOCOL_LIMITS before JSON.parse is attempted.
 * - Unknown types, malformed JSON, and invalid payloads are rejected.
 */
export const parseClientMessage = (
  raw: string
): ParseClientMessageResult => {
  if (getUtf8ByteLength(raw) > PROTOCOL_LIMITS.maxMessageBytes) {
    return {
      ok: false,
      code: "MESSAGE_TOO_LARGE",
      error: `Message exceeds ${PROTOCOL_LIMITS.maxMessageBytes} bytes`,
    };
  }

  const trimmed = raw.trim();
  if (trimmed === "setup") {
    return { ok: true, message: { type: "setup" } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: "INVALID_JSON", error: "Message is not valid JSON" };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      code: "INVALID_MESSAGE",
      error: "Message must be a JSON object",
    };
  }

  const type = (parsed as { type?: unknown }).type;
  if (typeof type !== "string") {
    return {
      ok: false,
      code: "INVALID_MESSAGE",
      error: "Message is missing a string type",
    };
  }

  if (type === "setup") {
    return { ok: true, message: { type: "setup" } };
  }

  if (type === "pointer") {
    const result = PointerEventSchema.safeParse(parsed);
    if (!result.success) {
      return {
        ok: false,
        code: "INVALID_PAYLOAD",
        error: formatZodError(result.error),
      };
    }
    return { ok: true, message: result.data };
  }

  if (type === "elementChange") {
    const result = ExcalidrawElementChangeSchema.safeParse(parsed);
    if (!result.success) {
      return {
        ok: false,
        code: "INVALID_PAYLOAD",
        error: formatZodError(result.error),
      };
    }
    return { ok: true, message: result.data };
  }

  return {
    ok: false,
    code: "UNKNOWN_MESSAGE_TYPE",
    error: `Unknown message type: ${type}`,
  };
};
