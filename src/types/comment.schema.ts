import { z } from "zod";

export const MAX_COMMENT_THREADS = 500;
export const MAX_COMMENTS_PER_THREAD = 100;
export const MAX_COMMENT_BODY_LENGTH = 2000;
export const MAX_COMMENT_AUTHOR_NAME_LENGTH = 64;
export const MAX_COMMENT_ELEMENT_ID_LENGTH = 256;
export const MAX_COMMENT_ANCHOR_COORDINATE = 10_000_000;
export const MAX_COMMENT_USER_ID_LENGTH = 256;
export const COMMENT_KEY_LENGTH = 43;
export const COMMENT_ID_MAX_LENGTH = 64;
export const COMMENT_ID_PATTERN = /^[0-9a-z]+-[0-9a-z]{8}$/;

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u;

export const countCommentCodePoints = (value: string): number =>
  Array.from(value).length;

export const hasCommentControlCharacter = (value: string): boolean => {
  for (const char of value) {
    if (CONTROL_CHARACTER_PATTERN.test(char)) {
      return true;
    }
  }
  return false;
};

export const hasDisallowedCommentBodyControlCharacter = (
  value: string
): boolean => {
  for (const char of value) {
    if (char === "\n" || char === "\t") {
      continue;
    }
    if (CONTROL_CHARACTER_PATTERN.test(char)) {
      return true;
    }
  }
  return false;
};

export const CommentBodySchema = z.string().superRefine((value, context) => {
  if (value.trim() !== value) {
    context.addIssue({
      code: "custom",
      message: "Comment body must be trimmed",
    });
    return;
  }
  if (value.trim().length === 0) {
    context.addIssue({
      code: "custom",
      message: "Comment body must not be empty",
    });
    return;
  }
  if (countCommentCodePoints(value) > MAX_COMMENT_BODY_LENGTH) {
    context.addIssue({
      code: "custom",
      message: `Comment body must be at most ${MAX_COMMENT_BODY_LENGTH} characters`,
    });
    return;
  }
  if (hasDisallowedCommentBodyControlCharacter(value)) {
    context.addIssue({
      code: "custom",
      message: "Comment body must not contain control characters",
    });
  }
});

export const CommentAuthorNameSchema = z
  .string()
  .min(1)
  .max(MAX_COMMENT_AUTHOR_NAME_LENGTH)
  .refine(
    (value) => value.trim() === value && !hasCommentControlCharacter(value),
    { message: "Author name must be trimmed without control characters" }
  );

export const CommentAnchorSchema = z.object({
  x: z
    .number()
    .finite()
    .min(-MAX_COMMENT_ANCHOR_COORDINATE)
    .max(MAX_COMMENT_ANCHOR_COORDINATE),
  y: z
    .number()
    .finite()
    .min(-MAX_COMMENT_ANCHOR_COORDINATE)
    .max(MAX_COMMENT_ANCHOR_COORDINATE),
  elementId: z
    .string()
    .min(1)
    .max(MAX_COMMENT_ELEMENT_ID_LENGTH)
    .nullable(),
});

export const CommentAuthorSchema = z.object({
  name: CommentAuthorNameSchema,
  userId: z
    .string()
    .min(1)
    .max(MAX_COMMENT_USER_ID_LENGTH)
    .nullable(),
});

export const CommentSchema = z.object({
  id: z.string().min(1).max(COMMENT_ID_MAX_LENGTH).regex(COMMENT_ID_PATTERN),
  body: CommentBodySchema,
  author: CommentAuthorSchema,
  createdAt: z.number().finite().nonnegative(),
  editedAt: z.number().finite().nonnegative().nullable(),
});

export const CommentThreadSchema = z.object({
  id: z.string().min(1).max(COMMENT_ID_MAX_LENGTH).regex(COMMENT_ID_PATTERN),
  anchor: CommentAnchorSchema,
  comments: z.array(CommentSchema).min(1).max(MAX_COMMENTS_PER_THREAD),
  resolved: z.boolean(),
  resolvedAt: z.number().finite().nonnegative().nullable(),
  resolvedBy: CommentAuthorNameSchema.nullable(),
  createdAt: z.number().finite().nonnegative(),
  updatedAt: z.number().finite().nonnegative(),
});

export const CommentMessageReasonSchema = z.enum([
  "created",
  "replied",
  "edited",
  "deleted",
  "resolved",
  "reopened",
  "moved",
]);

export const CommentsMessageSchema = z.object({
  type: z.literal("comments"),
  reason: CommentMessageReasonSchema,
  threadId: z
    .string()
    .min(1)
    .max(COMMENT_ID_MAX_LENGTH)
    .regex(COMMENT_ID_PATTERN),
  thread: CommentThreadSchema.nullable(),
});

export type CommentMessageReason = z.infer<
  typeof CommentMessageReasonSchema
>;
export type CommentAnchor = z.infer<typeof CommentAnchorSchema>;
export type CommentAuthor = z.infer<typeof CommentAuthorSchema>;
export type Comment = z.infer<typeof CommentSchema>;
export type CommentThread = z.infer<typeof CommentThreadSchema>;
export type CommentsMessage = z.infer<typeof CommentsMessageSchema>;
