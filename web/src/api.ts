import type {
  ChannelModel,
  ChannelStatus,
  CreateChannelPayload,
  GlobalInstructionsModel,
  ItemPreview,
  OAuthClientGrant,
  RevisionItem,
  SecuritySettingsModel,
  UpdateChannelPayload,
} from './types';

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let code: string | undefined;
    try {
      const data = (await res.json()) as { error?: string; code?: string };
      if (data.error) message = data.error;
      if (data.code) code = data.code;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(res.status, message, code);
  }

  return (await res.json()) as T;
}

export interface AuthStatusResponse {
  initialized: boolean;
  authenticated: boolean;
  username?: string;
}

export interface ChannelDetailResponse {
  channel: ChannelModel;
  revisions: RevisionItem[];
  items: ItemPreview[];
}

export interface RollbackApiResponse {
  channel: ChannelModel;
  version: string;
  rolled_back_to: string;
  dry_run: boolean;
  items_restored: number;
  items_reverted: number;
  items_deleted: number;
  channel_fields_reverted: string[];
}

export const api = {
  getAuthStatus: () => request<AuthStatusResponse>('/api/admin/auth/status'),

  setup: (username: string, password: string) =>
    request<{ ok: boolean; username: string }>('/api/admin/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  login: (username: string, password: string) =>
    request<{ ok: boolean; username: string }>('/api/admin/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  logout: () =>
    request<{ ok: boolean }>('/api/admin/auth/logout', {
      method: 'POST',
    }),

  listChannels: () => request<{ channels: ChannelModel[] }>('/api/admin/channels'),

  createChannel: (payload: CreateChannelPayload) =>
    request<{ channel: ChannelModel; created: boolean }>('/api/admin/channels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getChannelDetail: (slug: string) =>
    request<ChannelDetailResponse>(`/api/admin/channels/${encodeURIComponent(slug)}`),

  updateChannel: (slug: string, payload: UpdateChannelPayload) =>
    request<{ channel: ChannelModel; pruned: number }>(
      `/api/admin/channels/${encodeURIComponent(slug)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  renameChannel: (slug: string, newSlug: string) =>
    request<{
      channel: ChannelModel;
      old_slug: string;
      new_slug: string;
      renamed: boolean;
      version: string;
    }>(`/api/admin/channels/${encodeURIComponent(slug)}/rename`, {
      method: 'POST',
      body: JSON.stringify({ new_slug: newSlug }),
    }),

  setChannelStatus: (slug: string, status: ChannelStatus) =>
    request<{ channel: ChannelModel }>(
      `/api/admin/channels/${encodeURIComponent(slug)}/status`,
      {
        method: 'POST',
        body: JSON.stringify({ status }),
      },
    ),

  unarchiveChannel: (slug: string) =>
    request<{ channel: ChannelModel }>(
      `/api/admin/channels/${encodeURIComponent(slug)}/unarchive`,
      {
        method: 'POST',
      },
    ),

  deleteArchivedChannel: (slug: string) =>
    request<{ ok: boolean; slug: string }>(
      `/api/admin/channels/${encodeURIComponent(slug)}`,
      {
        method: 'DELETE',
      },
    ),

  rollbackChannel: (slug: string, targetVersion: string, dryRun = false) =>
    request<RollbackApiResponse>(
      `/api/admin/channels/${encodeURIComponent(slug)}/rollback`,
      {
        method: 'POST',
        body: JSON.stringify({ target_version: targetVersion, dry_run: dryRun }),
      },
    ),

  getGlobalInstructions: () =>
    request<GlobalInstructionsModel>('/api/admin/global-instructions'),

  setGlobalInstructions: (instructions: string | null) =>
    request<GlobalInstructionsModel & { changed: boolean }>('/api/admin/global-instructions', {
      method: 'PUT',
      body: JSON.stringify({ instructions }),
    }),

  getSecurity: () =>
    request<{ security: SecuritySettingsModel; grants: OAuthClientGrant[] }>(
      '/api/admin/security',
    ),

  rotateToken: (target: 'feed' | 'mcp') =>
    request<{ target: 'feed' | 'mcp'; token: string; updated_at: string }>(
      '/api/admin/security/rotate-token',
      {
        method: 'POST',
        body: JSON.stringify({ target }),
      },
    ),

  updateFeedToken: (token: string) =>
    request<{ token: string; updated_at: string }>('/api/admin/security/feed-token', {
      method: 'PUT',
      body: JSON.stringify({ token }),
    }),

  setMcpTokenEnabled: (enabled: boolean) =>
    request<{ enabled: boolean; token: string }>('/api/admin/security/mcp-token-enabled', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),

  updateAccount: (payload: {
    username: string;
    currentPassword: string;
    newPassword?: string;
  }) =>
    request<{ ok: boolean; username: string }>('/api/admin/security/account', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  revokeOAuthGrant: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/oauth/grants/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  revokeAllOAuthGrants: () =>
    request<{ ok: boolean; revoked: number }>('/api/admin/oauth/grants', {
      method: 'DELETE',
    }),

  submitOAuthDecision: (payload: {
    decision: 'approve' | 'deny';
    client_id: string;
    redirect_uri: string;
    scope: string;
    state?: string;
    code_challenge?: string;
    code_challenge_method?: string;
  }) =>
    request<{ redirect_to: string }>('/api/oauth/authorize/decision', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
