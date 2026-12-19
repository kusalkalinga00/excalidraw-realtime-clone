import { z } from "zod";

export const ACCOUNT_ERROR_CODES = [
  "ACCOUNTS_DISABLED",
  "UNAUTHENTICATED",
  "INVALID_EMAIL",
  "INVALID_BODY",
  "INVALID_LOGIN_TOKEN",
  "RATE_LIMITED",
  "ROOM_ALREADY_OWNED",
  "ROOM_NOT_FOUND",
  "NOT_ROOM_OWNER",
  "INVALID_ROOM_ID",
  "EMAIL_SEND_FAILED",
  "GOOGLE_NOT_CONFIGURED",
  "ORIGIN_NOT_ALLOWED",
  "METHOD_NOT_ALLOWED",
  "PERSISTENCE_FAILED",
] as const;

export type AccountErrorCode = (typeof ACCOUNT_ERROR_CODES)[number];

export const ACCOUNT_ERROR_STATUS: Readonly<
  Record<AccountErrorCode, number>
> = {
  ACCOUNTS_DISABLED: 501,
  UNAUTHENTICATED: 401,
  INVALID_EMAIL: 400,
  INVALID_BODY: 400,
  INVALID_LOGIN_TOKEN: 400,
  RATE_LIMITED: 429,
  ROOM_ALREADY_OWNED: 409,
  ROOM_NOT_FOUND: 404,
  NOT_ROOM_OWNER: 403,
  INVALID_ROOM_ID: 400,
  EMAIL_SEND_FAILED: 502,
  GOOGLE_NOT_CONFIGURED: 501,
  ORIGIN_NOT_ALLOWED: 403,
  METHOD_NOT_ALLOWED: 405,
  PERSISTENCE_FAILED: 500,
};

export const ACCOUNT_ERROR_CODE_SCHEMA = z.enum(ACCOUNT_ERROR_CODES);

export const SESSION_COOKIE_NAME = "exr_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const LOGIN_TOKEN_TTL_MS = 15 * 60 * 1000;
export const MAGIC_LINK_TOKEN_TTL_MS = LOGIN_TOKEN_TTL_MS;
export const ACCOUNT_DISPLAY_NAME_MAX_LENGTH = 64;
export const DASHBOARD_ROOM_LIMIT = 200;
export const DEFAULT_LOGIN_NEXT_PATH = "/dashboard";
export const GENERATED_ROOM_ID_LENGTH = 12;

export const MAGIC_LINK_EMAIL_RATE_LIMIT = {
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
} as const;

export const MAGIC_LINK_IP_RATE_LIMIT = {
  maxRequests: 20,
  windowMs: 15 * 60 * 1000,
} as const;

export const AccountUserSchema = z.object({
  id: z.string().min(1),
  email: z.string().email(),
  displayName: z.string().max(ACCOUNT_DISPLAY_NAME_MAX_LENGTH).nullable(),
  createdAt: z.number().finite().nonnegative(),
});
export type AccountUser = z.infer<typeof AccountUserSchema>;

export const HealthResponseSchema = z.object({
  status: z.string().min(1),
  fileStorage: z.boolean().optional(),
  // Older servers omit the flag; treat missing as "accounts disabled".
  accounts: z.boolean().default(false),
  // Sign-in method availability (false when accounts are disabled).
  google: z.boolean().default(false),
  magicLink: z.boolean().default(false),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const DashboardRoomRoleSchema = z.enum(["owner", "member"]);
export type DashboardRoomRole = z.infer<typeof DashboardRoomRoleSchema>;

export const DashboardRoomSchema = z.object({
  roomId: z.string().min(1),
  name: z.string().nullable(),
  role: DashboardRoomRoleSchema,
  createdAt: z.number().finite().nonnegative().nullable(),
  lastOpenedAt: z.number().finite().nonnegative().nullable(),
  pinned: z.boolean(),
});
export type DashboardRoom = z.infer<typeof DashboardRoomSchema>;

export const MeResponseSchema = z.object({
  user: AccountUserSchema,
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const DashboardRoomsResponseSchema = z.object({
  rooms: z.array(DashboardRoomSchema),
});
export type DashboardRoomsResponse = z.infer<typeof DashboardRoomsResponseSchema>;

export const MagicLinkRequestBodySchema = z.object({
  email: z.string(),
  next: z.string().optional(),
});
export type MagicLinkRequestBody = z.infer<typeof MagicLinkRequestBodySchema>;

export const MagicLinkResponseSchema = z.object({
  ok: z.literal(true),
  devLink: z.string().min(1).optional(),
});
export type MagicLinkResponse = z.infer<typeof MagicLinkResponseSchema>;

export const UpdateMeBodySchema = z.object({
  displayName: z.string().nullable(),
});
export type UpdateMeBody = z.infer<typeof UpdateMeBodySchema>;

export const CreateDashboardRoomBodySchema = z.object({
  roomId: z.string().optional(),
  name: z.string().nullable().optional(),
});
export type CreateDashboardRoomBody = z.infer<
  typeof CreateDashboardRoomBodySchema
>;

export const PinDashboardRoomBodySchema = z.object({
  pinned: z.boolean(),
});
export type PinDashboardRoomBody = z.infer<typeof PinDashboardRoomBodySchema>;

export const DashboardRoomResponseSchema = z.object({
  room: DashboardRoomSchema,
});
export type DashboardRoomResponse = z.infer<typeof DashboardRoomResponseSchema>;

export const AccountErrorResponseSchema = z.object({
  code: ACCOUNT_ERROR_CODE_SCHEMA,
  message: z.string(),
  retryAfterSeconds: z.number().finite().nonnegative().optional(),
});
export type AccountErrorResponse = z.infer<typeof AccountErrorResponseSchema>;
