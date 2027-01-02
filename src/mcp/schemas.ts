import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const channelStatusSchema = z.enum(['active', 'paused', 'archived']);
const channelStatusFilterSchema = z.enum(['active', 'paused', 'archived', 'all']);

// 1) list_channels
export const listChannelsShape = {
  status: channelStatusFilterSchema
    .optional()
    .describe("Filter by channel status ('active', 'paused', 'archived', or 'all'). Defaults to non-archived channels."),
  tag: z.string().trim().min(1).optional().describe('Filter channels that contain this exact tag.'),
};

// 2) get_channel
export const getChannelShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier.'),
  known_global_version: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Previously loaded global instructions version (YYYY.MM.DD.<seq>, from list_channels, get_global_instructions, or a prior get_channel) to skip repeating unchanged global instructions.',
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
  include_stats: z
    .boolean()
    .optional()
    .describe(
      'Whether to include channel item statistics (last 7 days count and top source domains, default false).',
    ),
};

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
    .describe(
      'Optional refresh/maintenance interval in minutes (integer 1-10080, pass null to clear). Renders RSS <ttl> and serves as the suggested refresh/maintenance cadence for agents.',
    ),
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

// 4) set_channel_status
export const setChannelStatusShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier.'),
  status: channelStatusSchema.describe("Target channel status: 'active', 'paused', or 'archived'."),
};

// 5) list_items
export const listItemsShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Maximum number of items to return (1..100, default 10).'),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Number of items to skip for pagination (>= 0, default 0).'),
  guids: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(100)
    .optional()
    .describe('Optional list of specific item GUIDs to fetch (1..100).'),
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

// 6) publish_items
const publishItemEnclosureSchema = z.object({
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

const publishItemSourceSchema = z.object({
  title: z.string().min(1).max(200).describe('Title of the original RSS channel source.'),
  url: z.url({ protocol: /^https?$/ }).describe('http(s) URL of the original RSS feed source.'),
});

const publishItemSchema = z
  .object({
    title: z.string().trim().min(1).max(300).describe('Item title.'),
    content_md: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Item body in RSS-safe Markdown (converted to sanitized HTML). Supported: headings, paragraphs, bold/italic/strikethrough, links, images, lists, blockquotes, code blocks/inline code, tables (with alignment), and horizontal rules. Avoid task lists, in-page anchors, footnotes, math, and raw HTML (degraded if present). Provide exactly one of content_md or content_html.',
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

export const publishItemsShape = {
  channel: z.string().trim().min(1).describe('Target channel slug identifier (must be active).'),
  items: z
    .array(publishItemSchema)
    .min(1)
    .max(50)
    .describe('Batch of 1..50 items to publish or update by GUID (5-15 recommended for long HTML articles to stay within revision diff size limits).'),
};

// 7) delete_items
export const deleteItemsShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier (must be active).'),
  guids: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(20)
    .describe('Batch of 1..20 item GUIDs to delete atomically.'),
};

// 8) rollback_channel
export const rollbackChannelShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier (must be active or paused).'),
  target_version: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Target date-based version to roll back to (e.g. "2026.12.29.1"). Defaults to the immediately preceding revision.',
    ),
  dry_run: z
    .boolean()
    .optional()
    .describe(
      'When true, preview rollback impact without mutating the database (default false).',
    ),
};

// 9) get_global_instructions
export const getGlobalInstructionsShape = {};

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

// 11) get_started
export const getStartedShape = {};

// 12) acquire_lease
export const acquireLeaseShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier.'),
  holder: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .describe('Identifier for the agent/run acquiring the lease (1-128 chars).'),
  ttl_seconds: z
    .number()
    .int()
    .min(30)
    .max(3600)
    .optional()
    .describe('Optional lease duration in seconds (integer 30-3600, default 300).'),
};

// 13) release_lease
export const releaseLeaseShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier.'),
  lease_token: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Lease token returned by acquire_lease (provide lease_token or holder).'),
  holder: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe('Holder identifier used when acquiring the lease (provide lease_token or holder).'),
};

// 14) rename_channel
export const renameChannelShape = {
  channel: z.string().trim().min(1).describe('Current channel slug identifier (must not be archived).'),
  new_slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .describe('Target channel slug (2-64 chars, lowercase alphanumeric and hyphens, no leading/trailing hyphen). Must not already exist. Old slug and feed URL stop working immediately; items, revisions, and active lease move atomically.'),
};

// 15) search_items
export const searchItemsShape = {
  query: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe('Case-insensitive keyword matching item title, summary, link, or body content (1-200 chars).'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Maximum number of items to return (1..100, default 20).'),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Number of items to skip for pagination (>= 0, default 0).'),
  status: channelStatusFilterSchema
    .optional()
    .describe("Filter channels by status ('active', 'paused', 'archived', or 'all'). Defaults to non-archived channels."),
  tag: z.string().trim().min(1).optional().describe('Optional exact channel tag filter.'),
  since: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Optional ISO 8601 timestamp lower bound (returns items with published_at >= since).'),
  include_content: z
    .boolean()
    .optional()
    .describe('Whether to include item body content (default false).'),
};

// 16) get_revision
export const getRevisionShape = {
  channel: z.string().trim().min(1).describe('Channel slug identifier.'),
  version: z
    .string()
    .trim()
    .min(1)
    .describe('Revision version tag to inspect (e.g. "2026.12.29.1").'),
};

/**
 * Wrap a successful MCP tool payload as JSON text CallToolResult.
 */
export function mcpOk(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data),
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
        text: JSON.stringify(payload),
      },
    ],
  };
}
