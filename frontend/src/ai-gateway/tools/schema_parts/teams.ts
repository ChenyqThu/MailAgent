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

export const teamsPeopleSearchSchema = z.object({
  query: z.string().min(1).max(200).describe('Person name or email address.'),
  limit: z.number().int().min(1).max(25).optional()
})
export type TeamsPeopleSearchInput = z.infer<typeof teamsPeopleSearchSchema>

export const teamsMentionArgSchema = z.object({
  mri: z.string().min(1).max(256),
  display_name: z.string().min(1).max(256).optional(),
  mention_type: z.enum(['person', 'everyone', 'team', 'channel', 'tag', 'bot']).optional()
})
export type TeamsMentionArg = z.infer<typeof teamsMentionArgSchema>

export const teamsAttachmentArgSchema = z.object({
  library_file_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('A library file (file_id from library_list / library_search).'),
  email_attachment_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('An email attachment (attachment_id of a mail-attachments row).')
})
const teamsAttachmentsArgSchema = z
  .array(teamsAttachmentArgSchema)
  .max(10)
  .optional()
  .describe(
    'Files to send, each with exactly one id. PNG/JPEG/GIF/WebP images show inline below the text; ' +
      'other types are attached as files (not supported in channels). Max 15 MB each.'
  )
export type TeamsAttachmentArg = z.infer<typeof teamsAttachmentArgSchema>

export const teamsReplyProposeSchema = z.object({
  conversation_id: z.string().min(1),
  reply_root_id: z.number().int().positive().optional(),
  quoted_message_id: z.number().int().positive().optional(),
  body_markdown: z.string().min(1).max(20000),
  mentions: z.array(teamsMentionArgSchema).max(10).optional(),
  attachments: teamsAttachmentsArgSchema
})
export type TeamsReplyProposeInput = z.infer<typeof teamsReplyProposeSchema>

/** High-risk blocking outbound send schema for Teams (`teams_prepare_send`).
 *  Everything except `body_markdown` is pinned; self-supplied `audience_confirmed` is omitted
 *  by design. */
export const teamsPrepareSendSchema = z.object({
  conversation_id: z.string().min(1),
  reply_root_id: z.number().int().positive().optional(),
  quoted_message_id: z.number().int().positive().optional(),
  body_markdown: z.string().min(1).max(20000),
  mentions: z.array(teamsMentionArgSchema).max(10).optional(),
  attachments: teamsAttachmentsArgSchema
})
export type TeamsPrepareSendInput = z.infer<typeof teamsPrepareSendSchema>
