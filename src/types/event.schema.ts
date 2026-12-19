import { z } from "zod";
import { CommentsMessageSchema } from "./comment.schema";

export const PROTOCOL_LIMITS = {
  /** Maximum UTF-8 byte length of a single WebSocket text message. */
  maxMessageBytes: 512 * 1024,
  maxElementsPerMessage: 5000,
  maxFilesPerMessage: 100,
  /** Maximum dataURL string length for a single embedded image file. */
  maxFileDataUrlChars: 380 * 1024,
  maxIdLength: 256,
  maxTypeLength: 64,
} as const;

export const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024;
/** Maximum UTF-8 byte length of the persisted scene JSON (headroom under the 8 MB DO entry limit). */
export const MAX_SCENE_BYTES = 6 * 1024 * 1024;
export const MAX_FILE_REFS_PER_MESSAGE = 100;
export const PASSPHRASE_MIN_LENGTH = 8;
export const PASSPHRASE_MAX_LENGTH = 128;
export const MAX_CONNECTIONS_PER_ROOM = 50;
export const MAX_ROOM_NAME_LENGTH = 80;
export const SHARE_LINK_TOKEN_BYTES = 32;
export const MAX_AUTO_SNAPSHOTS = 50;
export const MAX_MANUAL_SNAPSHOTS = 50;
export const AUTO_SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;
/** Edits must be quiet this long before an auto snapshot captures a scene. */
export const AUTO_SNAPSHOT_QUIET_MS = 3_000;
export const MAX_SNAPSHOT_NAME_LENGTH = 80;
export const WS_ERROR_CODES = [
  "INVALID_JSON",
  "INVALID_MESSAGE",
  "UNKNOWN_MESSAGE_TYPE",
  "INVALID_PAYLOAD",
  "MESSAGE_TOO_LARGE",
  "BINARY_NOT_SUPPORTED",
  "PERSISTENCE_FAILED",
  "READ_ONLY",
  "INVALID_TOKEN",
  "INVALID_PASSPHRASE",
  "INVALID_LINK",
  "LINK_REQUIRED",
  "RATE_LIMITED",
  "INVALID_FILE_REF",
  "SCENE_TOO_LARGE",
  "SNAPSHOT_NOT_FOUND",
  "SNAPSHOT_LIMIT",
  "INVALID_SNAPSHOT_ID",
  "COMMENT_NOT_FOUND",
  "THREAD_NOT_FOUND",
  "COMMENT_LIMIT",
  "INVALID_COMMENT",
  "NOT_COMMENT_AUTHOR",
  "INVALID_BODY",
] as const;
export type WsErrorCode = (typeof WS_ERROR_CODES)[number];
export const WS_RATE_LIMIT = {
  // Sustained Scene sync throttle is 50ms (~20 elementChange/s = 100 tokens/s)
  // plus pointer throttling (~30/s = 30 tokens/s); 200/s refill leaves
  // headroom for normal collaboration while bursts still hit the cap.
  messageCapacity: 300,
  messageRefillPerSec: 200,
  byteCapacity: 4 * 1024 * 1024,
  byteRefillPerSec: 1024 * 1024,
  elementChangeMessageCost: 5,
  authMessageCost: 5,
} as const;
export const AUTH_SOCKET_RATE_LIMIT = {
  maxFailures: 5,
  windowMs: 60_000,
} as const;
export const AUTH_IP_RATE_LIMIT = {
  maxFailures: 10,
  windowMs: 5 * 60_000,
} as const;
export const UPLOAD_IP_RATE_LIMIT = {
  maxUploads: 30,
  windowMs: 60_000,
} as const;
export const MAX_STORED_FILES_PER_ROOM = 200;
export const MAX_STORED_BYTES_PER_ROOM = 100 * 1024 * 1024;
export const ROOM_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/avif",
  "image/jfif",
] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

const ALLOWED_IMAGE_MIME_TYPE_SET = new Set<string>(ALLOWED_IMAGE_MIME_TYPES);

export const normalizeMimeType = (value: string): string =>
  value.split(";")[0].trim().toLowerCase();

export const isAllowedImageMimeType = (value: string): boolean =>
  ALLOWED_IMAGE_MIME_TYPE_SET.has(normalizeMimeType(value));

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

/** Reference to a large image stored in R2 instead of an inline dataURL. */
export const StoredFileRefSchema = z
  .looseObject({
    id: z.string().min(1).max(PROTOCOL_LIMITS.maxIdLength),
    mimeType: z.string().min(1).max(PROTOCOL_LIMITS.maxTypeLength),
    created: z.number().finite(),
    version: z.number().finite().optional(),
    size: z.number().int().min(0).max(MAX_UPLOAD_FILE_BYTES),
    storage: z.literal("r2"),
  })
  .refine((value) => !("dataURL" in value), {
    message: "fileRef must not include dataURL",
  })
  .refine(
    (value) => ALLOWED_IMAGE_MIME_TYPE_SET.has(value.mimeType),
    {
      message: "fileRef mimeType is not an allowed image type",
    }
  );

export type StoredFileRef = z.infer<typeof StoredFileRefSchema>;

const BinaryFilesRecordSchema = z
  .record(z.string(), BinaryFileSchema)
  .refine(
    (files) => Object.keys(files).length <= PROTOCOL_LIMITS.maxFilesPerMessage,
    {
      message: `Too many files (max ${PROTOCOL_LIMITS.maxFilesPerMessage})`,
    }
  );

const FileRefsRecordSchema = z
  .record(z.string(), StoredFileRefSchema)
  .refine(
    (fileRefs) => Object.keys(fileRefs).length <= MAX_FILE_REFS_PER_MESSAGE,
    {
      message: `Too many file refs (max ${MAX_FILE_REFS_PER_MESSAGE})`,
    }
  );

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;
const MAX_USERNAME_LENGTH = 64;

export const UsernameSchema = z
  .string()
  .refine((value) => !CONTROL_CHARACTER_PATTERN.test(value), {
    message: "username must not contain control characters",
  })
  .trim()
  .min(1)
  .max(MAX_USERNAME_LENGTH);

export const PointerEventSchema = z.object({
  type: z.literal("pointer"),
  data: z.object({
    userId: z.string().min(1).max(PROTOCOL_LIMITS.maxIdLength),
    x: z.number().finite(),
    y: z.number().finite(),
    tool: z.enum(["pointer", "laser"]).optional(),
    button: z.enum(["up", "down"]).optional(),
    username: UsernameSchema.optional(),
  }),
});

export const FollowEventSchema = z.object({
  type: z.literal("follow"),
  data: z.object({
    userId: z.string().min(1).max(PROTOCOL_LIMITS.maxIdLength),
    targetUserId: z.string().min(1).max(PROTOCOL_LIMITS.maxIdLength),
    action: z.enum(["follow", "unfollow"]),
  }),
});

export const ViewportEventSchema = z.object({
  type: z.literal("viewport"),
  data: z.object({
    userId: z.string().min(1).max(PROTOCOL_LIMITS.maxIdLength),
    bounds: z
      .tuple([
        z.number().finite(),
        z.number().finite(),
        z.number().finite(),
        z.number().finite(),
      ])
      .refine((bounds) => bounds[0] <= bounds[2] && bounds[1] <= bounds[3], {
        message: "bounds must satisfy x1 <= x2 and y1 <= y2",
      }),
  }),
});

export const PresentationEventSchema = z.object({
  type: z.literal("presentation"),
  data: z.object({
    userId: z.string().min(1).max(PROTOCOL_LIMITS.maxIdLength),
    action: z.enum(["start", "slide", "stop"]),
    slideId: z
      .string()
      .min(1)
      .max(PROTOCOL_LIMITS.maxIdLength)
      .nullable(),
    slideIndex: z.number().int().nonnegative(),
    slideCount: z.number().int().nonnegative(),
    username: UsernameSchema.optional(),
  }),
});

export const AuthMessageSchema = z.union([
  z.strictObject({
    type: z.literal("auth"),
    token: z.string(),
  }),
  z.strictObject({
    type: z.literal("auth"),
    linkToken: z.string(),
  }),
]);

export type AuthMessage = z.infer<typeof AuthMessageSchema>;

export const SocketGrantSchema = z.enum([
  "owner",
  "passphrase",
  "edit-link",
  "view-link",
  "public",
]);
export type SocketGrantName = z.infer<typeof SocketGrantSchema>;

export const ExcalidrawElementChangeSchema = z
  .object({
    type: z.literal("elementChange"),
    data: z
      .array(ExcalidrawElementSchema)
      .max(PROTOCOL_LIMITS.maxElementsPerMessage),
    files: BinaryFilesRecordSchema.optional(),
    fileRefs: FileRefsRecordSchema.optional(),
    revision: z.number().int().nonnegative().optional(),
    auth: z
      .object({
        protected: z.boolean(),
        role: z.enum(["editor", "viewer"]),
        /** Present when the recipient's socket uses the owner grant. */
        grant: SocketGrantSchema.optional(),
      })
      .optional(),
  })
  .refine(
    (message) => {
      if (!message.files || !message.fileRefs) {
        return true;
      }
      const fileIds = new Set<string>();
      for (const [key, file] of Object.entries(message.files)) {
        fileIds.add(key);
        fileIds.add(file.id);
      }
      for (const [key, ref] of Object.entries(message.fileRefs)) {
        if (fileIds.has(key) || fileIds.has(ref.id)) {
          return false;
        }
      }
      return true;
    },
    {
      message: "fileRef id must not also be present in inline files",
      path: ["fileRefs"],
    }
  );

/** Error codes sent by the room Durable Object in `{ type: "error" }` frames. */
export const SOCKET_ERROR_CODES = WS_ERROR_CODES;

export type SocketErrorCode = WsErrorCode;

export const ErrorMessageSchema = z.object({
  type: z.literal("error"),
  code: z.string().min(1),
  message: z.string(),
  retryAfterMs: z.number().finite().nonnegative().optional(),
});

export const ShareLinkKindSchema = z.enum(["view", "edit"]);
export type ShareLinkKind = z.infer<typeof ShareLinkKindSchema>;

export const ViewAccessSchema = z.enum(["public", "link"]);
export type ViewAccess = z.infer<typeof ViewAccessSchema>;

export const ShareLinkInfoSchema = z.object({
  active: z.boolean(),
  createdAt: z.number().nullable(),
});
export type ShareLinkInfo = z.infer<typeof ShareLinkInfoSchema>;

export const RoomLinksStateSchema = z.object({
  viewAccess: ViewAccessSchema,
  links: z.object({
    view: ShareLinkInfoSchema,
    edit: ShareLinkInfoSchema,
  }),
});
export type RoomLinksState = z.infer<typeof RoomLinksStateSchema>;

/** Server -> client room links/access notification. */
export const RoomLinksMessageSchema = RoomLinksStateSchema.extend({
  type: z.literal("links"),
});
export type RoomLinksMessage = z.infer<typeof RoomLinksMessageSchema>;

/** Server -> client auth state notification. */
export const AuthStateMessageSchema = z.object({
  type: z.literal("auth"),
  protected: z.boolean(),
  role: z.enum(["editor", "viewer"]),
  viewAccess: ViewAccessSchema.optional(),
  /** How the socket's current access was granted (auth replies/broadcasts). */
  grant: SocketGrantSchema.optional(),
});

export type AuthStateMessage = z.infer<typeof AuthStateMessageSchema>;

export const RoomMetaSchema = z.object({
  name: z.string().nullable(),
  updatedAt: z.number().nullable(),
});

export type RoomMeta = z.infer<typeof RoomMetaSchema>;

/** Server -> client room metadata notification. */
export const RoomMetaMessageSchema = z.object({
  type: z.literal("meta"),
  name: z.string().nullable(),
  updatedAt: z.number().nullable(),
});

export const SnapshotKindSchema = z.enum(["auto", "manual", "pre-restore"]);
export type SnapshotKind = z.infer<typeof SnapshotKindSchema>;

export const SnapshotSummarySchema = z.object({
  id: z.string().min(1).max(64),
  createdAt: z.number(),
  kind: SnapshotKindSchema,
  name: z.string().max(MAX_SNAPSHOT_NAME_LENGTH).nullable(),
  createdBy: z.string().max(64).nullable(),
  revision: z.number().int().nonnegative(),
  elementCount: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});
export type SnapshotSummary = z.infer<typeof SnapshotSummarySchema>;

export const SnapshotsMessageSchema = z.object({
  type: z.literal("snapshots"),
  reason: z.enum(["created", "renamed", "deleted", "restored"]),
  snapshotId: z.string().min(1),
  by: z.string().max(64).nullable(),
});
export type SnapshotsMessage = z.infer<typeof SnapshotsMessageSchema>;

export type PointerEvent = z.infer<typeof PointerEventSchema>;
export type FollowEvent = z.infer<typeof FollowEventSchema>;
export type ViewportEvent = z.infer<typeof ViewportEventSchema>;
export type PresentationEvent = z.infer<typeof PresentationEventSchema>;
export type ExcalidrawElementChange = z.infer<
  typeof ExcalidrawElementChangeSchema
>;
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;

export const BufferEvent = z.union([
  PointerEventSchema,
  FollowEventSchema,
  ViewportEventSchema,
  PresentationEventSchema,
  ExcalidrawElementChangeSchema,
]);

export type BufferEventType = z.infer<typeof BufferEvent>;

export const ServerMessageSchema = z.union([
  PointerEventSchema,
  FollowEventSchema,
  ViewportEventSchema,
  PresentationEventSchema,
  ExcalidrawElementChangeSchema,
  ErrorMessageSchema,
  AuthStateMessageSchema,
  RoomMetaMessageSchema,
  RoomLinksMessageSchema,
  SnapshotsMessageSchema,
  CommentsMessageSchema,
]);

export type ServerMessage = z.infer<typeof ServerMessageSchema>;

export type ClientMessage =
  | { type: "setup" }
  | PointerEvent
  | FollowEvent
  | ViewportEvent
  | PresentationEvent
  | ExcalidrawElementChange
  | AuthMessage;

export type ClientMessageType = ClientMessage["type"];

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

  if (type === "follow") {
    const result = FollowEventSchema.safeParse(parsed);
    if (!result.success) {
      return {
        ok: false,
        code: "INVALID_PAYLOAD",
        error: formatZodError(result.error),
      };
    }
    return { ok: true, message: result.data };
  }

  if (type === "viewport") {
    const result = ViewportEventSchema.safeParse(parsed);
    if (!result.success) {
      return {
        ok: false,
        code: "INVALID_PAYLOAD",
        error: formatZodError(result.error),
      };
    }
    return { ok: true, message: result.data };
  }

  if (type === "presentation") {
    const result = PresentationEventSchema.safeParse(parsed);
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

  if (type === "auth") {
    const result = AuthMessageSchema.safeParse(parsed);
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
