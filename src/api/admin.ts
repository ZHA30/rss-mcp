import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { createMiddleware } from 'hono/factory';
import type { Env } from '../env';
import { ensureSchema } from '../db/schema';
import {
  computePurgeAfter,
  DbError,
  deleteArchivedChannel,
  getChannel,
  listChannels,
  listChannelsLite,
  renameChannel,
  setChannelStatus,
  unarchiveChannel,
  upsertChannel,
} from '../db/channels';
import { countItems, listItems } from '../db/items';
import { listRevisions, rollbackChannel } from '../db/revisions';
import {
  getGlobalInstructions,
  MAX_GLOBAL_INSTRUCTIONS_LENGTH,
  setGlobalInstructions,
} from '../db/settings';
import type { Channel, RevisionRecord } from '../db/types';
import { buildFeedUrl } from '../feed/rss';
import { renderOpml } from '../feed/opml';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createSessionToken,
  getAdminRecord,
  getAuthenticatedSession,
  getOrCreateSessionSecret,
  getSecurityState,
  initAdminAccount,
  resolveEffectiveFeedToken,
  rotateManagedToken,
  setManagedMcpTokenEnabled,
  isSameOriginRequest,
  updateAdminCredentials,
  updateManagedFeedToken,
  verifyPassword,
} from '../auth/security';
import {
  listOAuthGrants,
  revokeAllOAuthGrants,
  revokeOAuthGrant,
} from '../auth/oauth';
import { computeInstructionsHash } from '../auth/crypto';

const adminAuthMiddleware = createMiddleware<{
  Bindings: Env;
  Variables: { adminUsername: string };
}>(async (c, next) => {
  await ensureSchema(c.env.DB);
  const session = await getAuthenticatedSession(c.env.DB, c.req.header('Cookie'));
  if (!session) {
    return c.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
  }
  c.set('adminUsername', session.username);
  await next();
});

async function serializeChannel(
  ch: Channel & { item_count?: number },
  origin: string,
  feedToken: string | undefined,
  itemCount: number,
) {
  const instructionsHash = await computeInstructionsHash(ch.instructions);
  return {
    slug: ch.slug,
    title: ch.title,
    description: ch.description,
    tags: ch.tags,
    site_url: ch.site_url,
    image_url: ch.image_url,
    ttl: ch.ttl,
    instructions: ch.instructions,
    instructions_hash: instructionsHash,
    language: ch.language,
    max_items: ch.max_items,
    status: ch.status,
    previous_status: ch.previous_status ?? undefined,
    archived_at: ch.archived_at,
    purge_after: computePurgeAfter(ch.archived_at),
    version: ch.version,
    last_published_at: ch.last_published_at,
    created_at: ch.created_at,
    updated_at: ch.updated_at,
    item_count: itemCount,
    feed_url: buildFeedUrl(origin, ch.slug, 'xml', feedToken),
    json_feed_url: buildFeedUrl(origin, ch.slug, 'json', feedToken),
  };
}

function serializeRevision(rev: RevisionRecord) {
  const channelFields = rev.diff.channel?.after
    ? Object.keys(rev.diff.channel.after)
    : undefined;
  let restored = 0;
  let reverted = 0;
  let deleted = 0;
  let fwdInserted = 0;
  let fwdUpdated = 0;
  let fwdDeleted = 0;
  let fwdPruned = 0;
  const primaryTitles: string[] = [];
  const prunedTitles: string[] = [];

  if (rev.diff.items) {
    for (const item of rev.diff.items) {
      if (item.op === 'insert') {
        deleted++;
        fwdInserted++;
      } else if (item.op === 'delete') {
        restored++;
        fwdDeleted++;
      } else if (item.op === 'prune') {
        restored++;
        fwdPruned++;
      } else if (item.op === 'update') {
        reverted++;
        fwdUpdated++;
      }

      const title = (item.after?.title ?? item.before?.title ?? '').trim();
      if (title) {
        if (item.op === 'prune') {
          if (prunedTitles.length < 2) prunedTitles.push(title);
        } else if (primaryTitles.length < 2) {
          primaryTitles.push(title);
        }
      }
    }
  }

  const itemTitles = [...primaryTitles, ...prunedTitles].slice(0, 2);
  const beforeStatus = rev.diff.channel?.before?.status;
  const afterStatus = rev.diff.channel?.after?.status;
  const statusChange =
    rev.action === 'set_status' && beforeStatus && afterStatus
      ? { from: beforeStatus, to: afterStatus }
      : undefined;

  return {
    version: rev.version,
    action: rev.action,
    summary: rev.summary,
    created_at: rev.created_at,
    ...(channelFields && channelFields.length > 0 ? { channel_fields: channelFields } : {}),
    ...(rev.diff.items && rev.diff.items.length > 0
      ? {
          items_delta: { restored, reverted, deleted },
          item_counts: {
            inserted: fwdInserted,
            updated: fwdUpdated,
            deleted: fwdDeleted,
            pruned: fwdPruned,
          },
          ...(itemTitles.length > 0 ? { item_titles: itemTitles } : {}),
        }
      : {}),
    ...(statusChange ? { status_change: statusChange } : {}),
    ...(rev.diff.rolled_back_to !== undefined
      ? { rolled_back_to: rev.diff.rolled_back_to }
      : {}),
    ...(rev.diff.renamed_from !== undefined
      ? { renamed_from: rev.diff.renamed_from, renamed_to: rev.diff.renamed_to }
      : {}),
  };
}

const KNOWN_ADMIN_ERROR_STATUS: Record<string, 400 | 401 | 403> = {
  ALREADY_INITIALIZED: 403,
  INVALID_CURRENT_PASSWORD: 401,
  INVALID_USERNAME: 400,
  INVALID_PASSWORD: 400,
  INVALID_TOKEN: 400,
  NOT_INITIALIZED: 400,
};

function handleKnownAdminError(c: Context, err: unknown, contextLabel: string) {
  const code = err instanceof Error ? err.message : '';
  const status = KNOWN_ADMIN_ERROR_STATUS[code];
  if (status) {
    const message = code === 'ALREADY_INITIALIZED' ? 'Already initialized' : code;
    return c.json({ error: message, code }, status);
  }
  console.error(`Unhandled admin ${contextLabel} error`, err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

function handleDbError(c: Context, err: unknown) {
  if (err instanceof DbError) {
    const status =
      err.code === 'CHANNEL_NOT_FOUND' || err.code === 'REVISION_NOT_FOUND'
        ? 404
        : err.code === 'CONFLICT'
          ? 409
          : 400;
    return c.json({ error: err.message, code: err.code, ...(err.details ?? {}) }, status);
  }
  console.error('Unhandled admin API error', err);
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR' }, 500);
}

/** Parse the request body as a JSON object; returns null on invalid JSON or non-object. */
async function readJsonObject(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await c.req.json();
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

type ParsedBody<T> = { ok: true; data: T } | { ok: false; res: Response };

/** Read + validate a JSON body with Zod; failure carries a ready 400 response. */
async function parseBody<S extends z.ZodType>(
  c: Context,
  schema: S,
): Promise<ParsedBody<z.infer<S>>> {
  const raw = await readJsonObject(c);
  if (!raw) return { ok: false, res: c.json({ error: 'Invalid JSON body' }, 400) };
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join('.') ?? '';
    return {
      ok: false,
      res: c.json(
        {
          error: `Invalid request body${path ? `: ${path}` : ''}`,
          code: 'INVALID_BODY',
        },
        400,
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

const nullableString = z.string().nullable();

const channelFieldsSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  max_items: z.number().optional(),
  language: z.string().optional(),
  tags: z.array(z.string()).optional(),
  site_url: nullableString.optional(),
  image_url: nullableString.optional(),
  ttl: z.number().nullable().optional(),
  instructions: nullableString.optional(),
});

const credentialsSchema = z.object({
  username: z.string().default(''),
  password: z.string().default(''),
});
const createChannelSchema = channelFieldsSchema.extend({ slug: z.string().default('') });
const renameChannelSchema = z.object({ new_slug: z.string().default('') });
const statusSchema = z.object({ status: z.enum(['active', 'paused', 'archived']) });
const rollbackSchema = z.object({
  target_version: z.string().trim().min(1).optional(),
  dry_run: z.boolean().optional(),
});
const globalInstructionsSchema = z.object({ instructions: nullableString.default(null) });
const rotateTokenSchema = z.object({ target: z.enum(['feed', 'mcp']) });
const feedTokenSchema = z.object({ token: z.string().default('') });
const mcpEnabledSchema = z.object({ enabled: z.boolean().default(false) });
const accountSchema = z.object({
  username: z.string().default(''),
  currentPassword: z.string().default(''),
  newPassword: z.string().optional(),
});

const csrfMiddleware = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  const method = c.req.method;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    if (!isSameOriginRequest(c.req.raw)) {
      return c.json({ error: 'Cross-origin request rejected', code: 'CSRF_REJECTED' }, 403);
    }
  }
  await next();
});

export function registerAdminRoutes(app: Hono<{ Bindings: Env }>): void {
  // Same-origin CSRF protection for every state-changing admin API call.
  app.use('/api/admin/*', csrfMiddleware);

  // --- Auth endpoints (public) ---

  app.get('/api/admin/auth/status', async (c) => {
    await ensureSchema(c.env.DB);
    const admin = await getAdminRecord(c.env.DB);
    if (!admin) {
      return c.json({ initialized: false, authenticated: false });
    }
    const session = await getAuthenticatedSession(c.env.DB, c.req.header('Cookie'));
    return c.json({
      initialized: true,
      authenticated: Boolean(session),
      ...(session ? { username: session.username } : {}),
    });
  });

  app.post('/api/admin/auth/setup', async (c) => {
    await ensureSchema(c.env.DB);
    const parsed = await parseBody(c, credentialsSchema);
    if (!parsed.ok) return parsed.res;
    const { username, password } = parsed.data;

    try {
      const { admin, sessionSecret } = await initAdminAccount(
        c.env.DB,
        username,
        password,
      );
      const token = await createSessionToken(admin.username, sessionSecret);
      return c.json(
        { ok: true, username: admin.username },
        201,
        { 'Set-Cookie': buildSessionCookieHeader(token, c.req.url) },
      );
    } catch (err) {
      return handleKnownAdminError(c, err, 'setup');
    }
  });

  app.post('/api/admin/auth/login', async (c) => {
    await ensureSchema(c.env.DB);
    const admin = await getAdminRecord(c.env.DB);
    if (!admin) {
      return c.json({ error: 'Not initialized', code: 'NOT_INITIALIZED' }, 403);
    }

    const parsed = await parseBody(c, credentialsSchema);
    if (!parsed.ok) return parsed.res;
    const username = parsed.data.username.trim();
    const password = parsed.data.password;

    const validUser = username === admin.username;
    const validPass = await verifyPassword(password, admin);
    if (!validUser || !validPass) {
      return c.json({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' }, 401);
    }

    const sessionSecret = await getOrCreateSessionSecret(c.env.DB);
    const token = await createSessionToken(admin.username, sessionSecret);
    return c.json(
      { ok: true, username: admin.username },
      200,
      { 'Set-Cookie': buildSessionCookieHeader(token, c.req.url) },
    );
  });

  app.post('/api/admin/auth/logout', (c) => {
    return c.json(
      { ok: true },
      200,
      { 'Set-Cookie': buildClearSessionCookieHeader(c.req.url) },
    );
  });

  // --- Protected Admin API ---

  const admin = new Hono<{ Bindings: Env; Variables: { adminUsername: string } }>();
  admin.use('*', adminAuthMiddleware);

  // List all channels (all statuses)
  admin.get('/channels', async (c) => {
    const origin = new URL(c.req.url).origin;
    const [feedToken, allChannels] = await Promise.all([
      resolveEffectiveFeedToken(c.env.DB),
      listChannels(c.env.DB, { status: 'all' }),
    ]);

    const serialized = await Promise.all(
      allChannels.map((ch) => serializeChannel(ch, origin, feedToken, ch.item_count)),
    );
    return c.json({ channels: serialized });
  });

  // Create channel
  admin.post('/channels', async (c) => {
    const parsed = await parseBody(c, createChannelSchema);
    if (!parsed.ok) return parsed.res;
    const body = parsed.data;

    try {
      const result = await upsertChannel(
        c.env.DB,
        {
          slug: body.slug.trim().toLowerCase(),
          title: body.title,
          description: body.description,
          max_items: body.max_items,
          language: body.language,
          tags: body.tags ?? [],
          site_url: body.site_url ?? null,
          image_url: body.image_url ?? null,
          ttl: body.ttl ?? null,
          instructions: body.instructions ?? null,
        },
        c.env.TIMEZONE,
      );

      const origin = new URL(c.req.url).origin;
      const feedToken = await resolveEffectiveFeedToken(c.env.DB);
      const serialized = await serializeChannel(result.channel, origin, feedToken, 0);
      return c.json({ channel: serialized, created: result.created }, 201);
    } catch (err) {
      return handleDbError(c, err);
    }
  });

  // Channel detail (channel + revisions + read-only items)
  admin.get('/channels/:slug', async (c) => {
    const slug = c.req.param('slug');
    const channel = await getChannel(c.env.DB, slug);
    if (!channel) {
      return c.json({ error: `Channel "${slug}" not found`, code: 'CHANNEL_NOT_FOUND' }, 404);
    }

    const origin = new URL(c.req.url).origin;
    const [feedToken, revisions, items, itemCount] = await Promise.all([
      resolveEffectiveFeedToken(c.env.DB),
      listRevisions(c.env.DB, slug, 20),
      listItems(c.env.DB, slug, { limit: channel.max_items, includeContent: false }),
      countItems(c.env.DB, slug),
    ]);

    const serializedChannel = await serializeChannel(channel, origin, feedToken, itemCount);
    const serializedItems = items.map((it) => ({
      guid: it.guid,
      title: it.title,
      summary: it.summary ?? '',
      link: it.link,
      author: it.author,
      content_format: it.content_format,
      categories: it.categories,
      enclosure: it.enclosure
        ? {
            url: it.enclosure.url,
            type: it.enclosure.type,
            ...(it.enclosure.duration ? { duration: it.enclosure.duration } : {}),
          }
        : null,
      published_at: it.published_at,
    }));

    return c.json({
      channel: serializedChannel,
      revisions: revisions.map(serializeRevision),
      items: serializedItems,
    });
  });

  // Update channel config & instructions
  admin.patch('/channels/:slug', async (c) => {
    const slug = c.req.param('slug');
    const parsed = await parseBody(c, channelFieldsSchema);
    if (!parsed.ok) return parsed.res;
    const body = parsed.data;

    try {
      const result = await upsertChannel(
        c.env.DB,
        {
          slug,
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.max_items !== undefined ? { max_items: body.max_items } : {}),
          ...(body.language !== undefined ? { language: body.language } : {}),
          ...(body.tags !== undefined ? { tags: body.tags } : {}),
          ...(body.site_url !== undefined ? { site_url: body.site_url } : {}),
          ...(body.image_url !== undefined ? { image_url: body.image_url } : {}),
          ...(body.ttl !== undefined ? { ttl: body.ttl } : {}),
          ...(body.instructions !== undefined ? { instructions: body.instructions } : {}),
        },
        c.env.TIMEZONE,
      );

      const origin = new URL(c.req.url).origin;
      const [feedToken, itemCount] = await Promise.all([
        resolveEffectiveFeedToken(c.env.DB),
        countItems(c.env.DB, slug),
      ]);
      const serialized = await serializeChannel(result.channel, origin, feedToken, itemCount);
      return c.json({
        channel: serialized,
        pruned: result.pruned ?? 0,
      });
    } catch (err) {
      return handleDbError(c, err);
    }
  });

  // Rename channel slug (atomic hard cutover)
  admin.post('/channels/:slug/rename', async (c) => {
    const slug = c.req.param('slug');
    const parsed = await parseBody(c, renameChannelSchema);
    if (!parsed.ok) return parsed.res;
    const newSlug = parsed.data.new_slug.trim().toLowerCase();

    try {
      const result = await renameChannel(c.env.DB, slug, newSlug, c.env.TIMEZONE);
      const origin = new URL(c.req.url).origin;
      const [feedToken, itemCount] = await Promise.all([
        resolveEffectiveFeedToken(c.env.DB),
        countItems(c.env.DB, result.new_slug),
      ]);
      const serialized = await serializeChannel(result.channel, origin, feedToken, itemCount);
      return c.json({
        channel: serialized,
        old_slug: result.old_slug,
        new_slug: result.new_slug,
        renamed: result.renamed,
        version: result.version,
      });
    } catch (err) {
      return handleDbError(c, err);
    }
  });

  // Set channel status
  admin.post('/channels/:slug/status', async (c) => {
    const slug = c.req.param('slug');
    const parsed = await parseBody(c, statusSchema);
    if (!parsed.ok) return parsed.res;
    const status = parsed.data.status;
    try {
      const result = await setChannelStatus(c.env.DB, slug, status, c.env.TIMEZONE);
      const origin = new URL(c.req.url).origin;
      const [feedToken, itemCount] = await Promise.all([
        resolveEffectiveFeedToken(c.env.DB),
        countItems(c.env.DB, slug),
      ]);
      const serialized = await serializeChannel(result.channel, origin, feedToken, itemCount);
      return c.json({ channel: serialized });
    } catch (err) {
      return handleDbError(c, err);
    }
  });

  // Unarchive channel (restores previous_status)
  admin.post('/channels/:slug/unarchive', async (c) => {
    const slug = c.req.param('slug');
    try {
      const result = await unarchiveChannel(c.env.DB, slug, c.env.TIMEZONE);
      const origin = new URL(c.req.url).origin;
      const [feedToken, itemCount] = await Promise.all([
        resolveEffectiveFeedToken(c.env.DB),
        countItems(c.env.DB, slug),
      ]);
      const serialized = await serializeChannel(result.channel, origin, feedToken, itemCount);
      return c.json({ channel: serialized });
    } catch (err) {
      return handleDbError(c, err);
    }
  });

  // Permanently delete an archived channel (Web Admin Console only; never exposed via MCP)
  admin.delete('/channels/:slug', async (c) => {
    const slug = c.req.param('slug');
    try {
      await deleteArchivedChannel(c.env.DB, slug);
      return c.json({ ok: true, slug });
    } catch (err) {
      return handleDbError(c, err);
    }
  });

  // Rollback channel (dry_run preview or execute)
  admin.post('/channels/:slug/rollback', async (c) => {
    const slug = c.req.param('slug');
    const parsed = await parseBody(c, rollbackSchema);
    if (!parsed.ok) return parsed.res;
    const targetVersion = parsed.data.target_version;
    const dryRun = parsed.data.dry_run === true;

    try {
      const result = await rollbackChannel(
        c.env.DB,
        slug,
        targetVersion,
        c.env.TIMEZONE,
        dryRun,
      );
      const origin = new URL(c.req.url).origin;
      const [feedToken, itemCount] = await Promise.all([
        resolveEffectiveFeedToken(c.env.DB),
        countItems(c.env.DB, slug),
      ]);
      const serialized = await serializeChannel(result.channel, origin, feedToken, itemCount);
      return c.json({
        channel: serialized,
        version: result.version,
        rolled_back_to: result.rolled_back_to,
        dry_run: result.dry_run,
        items_restored: result.items_restored,
        items_reverted: result.items_reverted,
        items_deleted: result.items_deleted,
        channel_fields_reverted: result.channel_fields_reverted,
      });
    } catch (err) {
      return handleDbError(c, err);
    }
  });

  // Global instructions
  admin.get('/global-instructions', async (c) => {
    const model = await getGlobalInstructions(c.env.DB);
    return c.json({
      ...model,
      max_length: MAX_GLOBAL_INSTRUCTIONS_LENGTH,
    });
  });

  admin.put('/global-instructions', async (c) => {
    const parsed = await parseBody(c, globalInstructionsSchema);
    if (!parsed.ok) return parsed.res;
    const instructions = parsed.data.instructions;

    try {
      const result = await setGlobalInstructions(c.env.DB, instructions, c.env.TIMEZONE?.trim() || undefined);
      return c.json({
        ...result,
        max_length: MAX_GLOBAL_INSTRUCTIONS_LENGTH,
      });
    } catch (err) {
      return handleDbError(c, err);
    }
  });

  // Security & OAuth Grants
  admin.get('/security', async (c) => {
    const [security, grants] = await Promise.all([
      getSecurityState(c.env.DB),
      listOAuthGrants(c.env.DB),
    ]);
    return c.json({ security, grants });
  });

  admin.post('/security/rotate-token', async (c) => {
    const parsed = await parseBody(c, rotateTokenSchema);
    if (!parsed.ok) return parsed.res;
    const target = parsed.data.target;
    const res = await rotateManagedToken(c.env.DB, target);
    return c.json({ target, ...res });
  });

  admin.put('/security/feed-token', async (c) => {
    const parsed = await parseBody(c, feedTokenSchema);
    if (!parsed.ok) return parsed.res;
    const token = parsed.data.token;
    try {
      const res = await updateManagedFeedToken(c.env.DB, token);
      return c.json(res);
    } catch (err) {
      return handleKnownAdminError(c, err, 'feed-token');
    }
  });

  admin.put('/security/mcp-token-enabled', async (c) => {
    const parsed = await parseBody(c, mcpEnabledSchema);
    if (!parsed.ok) return parsed.res;
    const enabled = parsed.data.enabled;
    const res = await setManagedMcpTokenEnabled(c.env.DB, enabled);
    return c.json(res);
  });

  admin.put('/security/account', async (c) => {
    const parsed = await parseBody(c, accountSchema);
    if (!parsed.ok) return parsed.res;
    const { username, currentPassword } = parsed.data;
    const newPassword = parsed.data.newPassword ? parsed.data.newPassword : undefined;

    try {
      const { admin: updated, sessionSecret } = await updateAdminCredentials(
        c.env.DB,
        currentPassword,
        username,
        newPassword,
      );
      const token = await createSessionToken(updated.username, sessionSecret);
      return c.json(
        { ok: true, username: updated.username },
        200,
        { 'Set-Cookie': buildSessionCookieHeader(token, c.req.url) },
      );
    } catch (err) {
      return handleKnownAdminError(c, err, 'account');
    }
  });

  admin.delete('/oauth/grants/:id', async (c) => {
    const id = c.req.param('id');
    const deleted = await revokeOAuthGrant(c.env.DB, id);
    if (!deleted) {
      return c.json({ error: 'Grant not found' }, 404);
    }
    return c.json({ ok: true });
  });

  admin.delete('/oauth/grants', async (c) => {
    const count = await revokeAllOAuthGrants(c.env.DB);
    return c.json({ ok: true, revoked: count });
  });

  // Download OPML using effective FEED_TOKEN
  admin.get('/opml', async (c) => {
    const feedToken = await resolveEffectiveFeedToken(c.env.DB);
    if (!feedToken) {
      return c.json({ error: 'Feed token not configured' }, 400);
    }
    const channels = await listChannelsLite(c.env.DB);
    const origin = new URL(c.req.url).origin;
    const body = renderOpml(channels, origin, feedToken);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Disposition': 'attachment; filename="rss-mcp-subscriptions.opml"',
        'Cache-Control': 'private, no-store',
      },
    });
  });

  app.route('/api/admin', admin);
}
