import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export const channelStatusSchema = z.enum(['active', 'paused', 'archived']);
export const channelStatusFilterSchema = z.enum(['active', 'paused', 'archived', 'all']);

// 1) list_channels
export const listChannelsShape = {
  status: channelStatusFilterSchema
    .optional()
    .describe("Filter by channel status ('active', 'paused', 'archived', or 'all'). Defaults to non-archived channels."),
  tag: z.string().trim().min(1).optional().describe('Filter channels that contain this exact tag.'),
};
export const listChannelsSchema = z.object(listChannelsShape);
export type ListChannelsInput = z.infer<typeof listChannelsSchema>;

// 2) get_channel
export const getChannelShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier.'),
  known_global_version: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Previously loaded global instructions version (from list_channels, get_global_instructions, or a prior get_channel) to skip repeating unchanged global instructions.',
    ),
  known_instructions_hash: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Previously loaded channel instructions_hash (from list_channels, upsert_channel, or a prior get_channel) to skip repeating unchanged channel instructions.',
    ),
  revisions_limit: z
    .number()
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe('Maximum number of recent revisions to return (1..30, default 5).'),
  include_revision_diffs: z
    .boolean()
    .optional()
    .describe(
      'Whether to include full raw before/after revision diffs (default false; compact summaries are returned by default).',
    ),
};
export const getChannelSchema = z.object(getChannelShape);
export type GetChannelInput = z.infer<typeof getChannelSchema>;

// 3) upsert_channel
export const upsertChannelShape = {
  channel: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .describe('Channel slug (2-64 chars, lowercase alphanumeric and hyphens, no leading/trailing hyphen).'),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('Channel display title (non-empty string, 1-200 chars). Required when creating a new channel; optional on patch update.'),
  description: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .optional()
    .describe('Channel description (non-empty string, 1-1000 chars). Required when creating a new channel; optional on patch update.'),
  tags: z
    .array(z.string().trim().min(1).max(64))
    .max(20)
    .optional()
    .describe('List of tag strings for categorizing the channel (0-20 tags, each 1-64 chars, e.g. ["ai", "daily"] or []). Required when creating a new channel; optional on patch update.'),
  max_items: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe('Maximum number of items retained in the channel (integer 1-500; older items are pruned automatically). Required when creating a new channel; optional on patch update.'),
  site_url: z
    .url({ protocol: /^https?$/ })
    .nullable()
    .optional()
    .describe('Optional http(s) homepage URL associated with the channel (pass null to clear; may be omitted when the channel has no homepage).'),
  image_url: z
    .url({ protocol: /^https?$/ })
    .nullable()
    .optional()
    .describe('Optional http(s) channel icon/cover image URL (pass null to clear; renders RSS <image> and JSON Feed icon/favicon).'),
  ttl: z
    .number()
    .int()
    .min(1)
    .max(10080)
    .nullable()
    .optional()
    .describe('Optional feed cache TTL in minutes (integer 1-10080, pass null to clear; renders RSS <ttl>).'),
  instructions: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .nullable()
    .optional()
    .describe(
      'Optional per-channel editorial guide (like a channel-level AGENTS.md, 1-4000 chars) defining tone, structure, or curation rules for publishing; overrides global instructions where they conflict; pass null to clear.',
    ),
  language: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .optional()
    .describe('BCP-47 language tag (non-empty string, 2-32 chars, e.g. "zh-CN", "en-US"). Required when creating a new channel; optional on patch update.'),
};
export const upsertChannelSchema = z.object(upsertChannelShape);
export type UpsertChannelInput = z.infer<typeof upsertChannelSchema>;

// 4) set_channel_status
export const setChannelStatusShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier.'),
  status: channelStatusSchema.describe("Target channel status: 'active', 'paused', or 'archived'."),
};
export const setChannelStatusSchema = z.object(setChannelStatusShape);
export type SetChannelStatusInput = z.infer<typeof setChannelStatusSchema>;

// 5) list_items
export const listItemsShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe('Maximum number of items to return (1..50, default 10).'),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Number of items to skip for pagination (>= 0, default 0).'),
  guids: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(50)
    .optional()
    .describe('Optional list of specific item GUIDs to fetch.'),
  query: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe(
      'Optional case-insensitive keyword filter matching item title, summary, link, or body content (max 200 chars).',
    ),
  since: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Optional ISO 8601 timestamp lower bound (returns items with published_at >= since).'),
  include_content: z
    .boolean()
    .optional()
    .describe(
      'Whether to include item body content (default false; when true, returns content_md for Markdown items or content_html for HTML items).',
    ),
};
export const listItemsSchema = z.object(listItemsShape);
export type ListItemsInput = z.infer<typeof listItemsSchema>;

// 6) publish_items
export const publishItemEnclosureSchema = z.object({
  url: z.url({ protocol: /^https?$/ }).describe('http(s) URL of the media enclosure.'),
  length: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Optional byte size of the enclosure (non-negative integer; defaults to 0 in RSS XML).'),
  type: z.string().min(1).max(120).describe('MIME type of the enclosure (e.g. "audio/mpeg", "image/png").'),
  duration: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Optional duration in seconds for audio/video enclosures'),
});

export const publishItemSourceSchema = z.object({
  title: z.string().min(1).max(200).describe('Title of the original RSS channel source.'),
  url: z.url({ protocol: /^https?$/ }).describe('http(s) URL of the original RSS feed source.'),
});

export const publishItemSchema = z
  .object({
    title: z.string().trim().min(1).max(300).describe('Item title.'),
    content_md: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Item body in Markdown (converted to sanitized HTML). Provide exactly one of content_md or content_html.',
      ),
    content_html: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Item body in raw HTML (sanitized directly without Markdown parsing, preserving translated/scraped HTML structure). Provide exactly one of content_md or content_html.',
      ),
    link: z
      .url({ protocol: /^https?$/ })
      .optional()
      .describe('Optional canonical http(s) URL for the item.'),
    guid: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .optional()
      .describe('Optional stable unique identifier for idempotent upserts.'),
    published_at: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Optional ISO 8601 or RFC 2822 publication timestamp.'),
    author: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe('Optional author name or email (emails render as RSS <author>, plain names as <dc:creator>).'),
    summary: z
      .string()
      .trim()
      .max(1000)
      .optional()
      .describe('Optional short plain-text summary (empty strings are treated as omitted and auto-extracted).'),
    categories: z
      .array(z.string().trim().min(1).max(64))
      .max(20)
      .optional()
      .describe('Optional list of category/tag strings for the item (RSS <category> / JSON Feed tags).'),
    comments: z
      .url({ protocol: /^https?$/ })
      .optional()
      .describe('Optional http(s) URL of a page for comments relating to the item (RSS <comments>).'),
    enclosure: publishItemEnclosureSchema
      .optional()
      .describe('Optional media enclosure attachment (RSS <enclosure> / JSON Feed attachments).'),
    source: publishItemSourceSchema
      .optional()
      .describe('Optional original RSS feed attribution (RSS <source url="...">title</source>).'),
    image: z
      .url({ protocol: /^https?$/ })
      .optional()
      .describe('Optional http(s) cover/thumbnail image URL (RSS <media:thumbnail> / JSON Feed image).'),
  })
  .refine(
    (item) => (item.content_md !== undefined) !== (item.content_html !== undefined),
    {
      message: 'Provide exactly one of content_md or content_html (not both and not neither).',
    },
  );
export type PublishItemInput = z.infer<typeof publishItemSchema>;

export const publishItemsShape = {
  channel: z.string().trim().min(1).describe('Target channel slug identifier (must be active).'),
  items: z
    .array(publishItemSchema)
    .min(1)
    .max(20)
    .describe('Batch of 1..20 items to publish or update by GUID (5-10 recommended for long HTML articles).'),
};
export const publishItemsSchema = z.object(publishItemsShape);
export type PublishItemsInput = z.infer<typeof publishItemsSchema>;

// 7) delete_items
export const deleteItemsShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier (must be active).'),
  guids: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(20)
    .describe('Batch of 1..20 item GUIDs to delete atomically.'),
};
export const deleteItemsSchema = z.object(deleteItemsShape);
export type DeleteItemsInput = z.infer<typeof deleteItemsSchema>;

// 8) rollback_channel
export const rollbackChannelShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier (must be active or paused).'),
  target_version: z
    .union([z.number().int().min(1), z.string().trim().min(1)])
    .optional()
    .describe(
      'Target version to roll back to: either an integer version (>= 1, e.g. 3) or a date-based version_tag (e.g. "2026.12.29.1"). Defaults to current version - 1.',
    ),
  dry_run: z
    .boolean()
    .optional()
    .describe(
      'When true, preview rollback impact without mutating the database (default false).',
    ),
};
export const rollbackChannelSchema = z.object(rollbackChannelShape);
export type RollbackChannelInput = z.infer<typeof rollbackChannelSchema>;

// 9) get_global_instructions
export const getGlobalInstructionsShape = {};
export const getGlobalInstructionsSchema = z.object(getGlobalInstructionsShape);
export type GetGlobalInstructionsInput = z.infer<typeof getGlobalInstructionsSchema>;

// 10) set_global_instructions
export const setGlobalInstructionsShape = {
  instructions: z
    .string()
    .trim()
    .min(1)
    .max(8000)
    .nullable()
    .describe(
      'Global editorial instructions in Markdown (1-8000 chars) applied across all channels, or null to clear. Channel-level instructions override global instructions where they conflict.',
    ),
};
export const setGlobalInstructionsSchema = z.object(setGlobalInstructionsShape);
export type SetGlobalInstructionsInput = z.infer<typeof setGlobalInstructionsSchema>;

/**
 * Wrap a successful MCP tool payload as JSON text CallToolResult.
 */
export function mcpOk(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

/**
 * Wrap a structured MCP tool error as CallToolResult with isError: true.
 */
export function mcpError(message: string, details?: Record<string, unknown>): CallToolResult {
  const payload = details ? { error: message, ...details } : { error: message };
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}
