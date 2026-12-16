import { z } from 'zod'

export const teamsSearchSchema = z.object({
  query: z.string().min(1).max(500),
  conversation_id: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(50).optional()
})
export type TeamsSearchInput = z.infer<typeof teamsSearchSchema>

export const teamsThreadReadSchema = z.object({
  conversation_id: z.string().min(1),
  around_message_id: z.number().int().positive().optional(),
  before_message_id: z.number().int().positive().optional(),
  after_message_id: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(100).optional()
})
export type TeamsThreadReadInput = z.infer<typeof teamsThreadReadSchema>

export const teamsAttachmentReadSchema = z.object({
  attachment_id: z
    .number()
    .int()
    .positive()
    .describe('Teams attachment ID from teams_thread_read message/reply attachments[].attachment_id.'),
  offset: z
    .number()
    .int()
    .min(0)
    .max(500_000)
    .optional()
    .describe('0-based character offset for paging long extracted text (pass previous next_offset).'),
  max_chars: z
    .number()
    .int()
    .min(200)
    .max(50_000)
    .optional()
    .describe('Maximum characters to return in this page (default 12000).'),
  include_image: z
    .boolean()
    .optional()
    .describe(
      'Default false (reads OCR/extracted text first and archives into Library). Set true ONLY when OCR text is insufficient and you need multimodal visual inspection of an image attachment (<= 5 MB PNG/JPEG/WebP/GIF).'
    )
})
export type TeamsAttachmentReadInput = z.infer<typeof teamsAttachmentReadSchema>

export const teamsDigestReadSchema = z.object({
  conversation_id: z.string().min(1),
  limit: z.number().int().min(1).max(20).optional()
})
export type TeamsDigestReadInput = z.infer<typeof teamsDigestReadSchema>

export const teamsMentionArgSchema = z.object({
  mri: z.string().min(1).max(256),
  display_name: z.string().min(1).max(256).optional(),
  mention_type: z.enum(['person', 'everyone', 'team', 'channel', 'tag', 'bot']).optional()
})
export type TeamsMentionArg = z.infer<typeof teamsMentionArgSchema>

export const teamsReplyProposeSchema = z.object({
  conversation_id: z.string().min(1),
  reply_root_id: z.number().int().positive().optional(),
  quoted_message_id: z.number().int().positive().optional(),
  body_markdown: z.string().min(1).max(20000),
  mentions: z.array(teamsMentionArgSchema).max(10).optional()
})
export type TeamsReplyProposeInput = z.infer<typeof teamsReplyProposeSchema>

/** High-risk blocking outbound send schema for Teams (`teams_prepare_send`).
 *  Targets (`conversation_id`, `reply_root_id`, `quoted_message_id`, `mentions`) are pinned;
 *  attachments and self-supplied `audience_confirmed` are omitted by design. */
export const teamsPrepareSendSchema = z.object({
  conversation_id: z.string().min(1),
  reply_root_id: z.number().int().positive().optional(),
  quoted_message_id: z.number().int().positive().optional(),
  body_markdown: z.string().min(1).max(20000),
  mentions: z.array(teamsMentionArgSchema).max(10).optional()
})
export type TeamsPrepareSendInput = z.infer<typeof teamsPrepareSendSchema>
