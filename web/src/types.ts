export type ChannelStatus = 'active' | 'paused' | 'archived';

export interface ChannelModel {
  slug: string;
  title: string;
  description: string;
  tags: string[];
  site_url: string | null;
  image_url: string | null;
  ttl: number | null;
  instructions: string | null;
  instructions_hash: string | null;
  language: string;
  max_items: number;
  status: ChannelStatus;
  previous_status?: 'active' | 'paused' | null;
  archived_at: string | null;
  purge_after: string | null;
  version: string;
  last_published_at: string | null;
  created_at: string;
  updated_at: string;
  item_count: number;
  feed_url: string;
  json_feed_url: string;
}

export interface GlobalInstructionsModel {
  configured: boolean;
  version: string | null;
  updated_at: string | null;
  instructions: string | null;
  max_length: number;
}

export type RevisionAction =
  | 'create_channel'
  | 'update_channel'
  | 'set_status'
  | 'publish_items'
  | 'delete_item'
  | 'rollback';

export interface RevisionItem {
  version: string;
  action: RevisionAction;
  summary: string;
  created_at: string;
  channel_fields?: string[];
  items_delta?: {
    restored: number;
    reverted: number;
    deleted: number;
  };
  item_counts?: {
    inserted: number;
    updated: number;
    deleted: number;
    pruned: number;
  };
  item_titles?: string[];
  status_change?: {
    from: ChannelStatus;
    to: ChannelStatus;
  };
  rolled_back_to?: string;
  renamed_from?: string;
  renamed_to?: string;
}

export interface ItemEnclosure {
  url: string;
  length?: number;
  type: string;
  duration?: number;
}

export interface ItemPreview {
  guid: string;
  title: string;
  summary: string;
  link: string | null;
  author: string | null;
  content_format: 'md' | 'html';
  categories: string[];
  enclosure: ItemEnclosure | null;
  published_at: string;
}

export interface OAuthClientGrant {
  id: string;
  client_id: string;
  client_name: string;
  redirect_host: string;
  scopes: string[];
  authorized_at: string;
  last_used_at: string;
  expires_at: string;
}

export interface SecuritySettingsModel {
  username: string;
  feed_token: string;
  feed_token_updated_at: string | null;
  mcp_token: string;
  mcp_token_enabled: boolean;
  mcp_token_updated_at: string | null;
}

export interface CreateChannelPayload {
  slug: string;
  title: string;
  description: string;
  max_items: number;
  language: string;
  tags: string[];
  site_url: string | null;
  image_url: string | null;
  ttl: number | null;
  instructions: string | null;
}

export interface UpdateChannelPayload {
  title: string;
  description: string;
  max_items: number;
  language: string;
  tags: string[];
  site_url: string | null;
  image_url: string | null;
  ttl: number | null;
  instructions: string | null;
}
