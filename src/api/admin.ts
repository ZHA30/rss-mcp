import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { Env } from '../env';
import { ensureSchema } from '../db/schema';
import {
  computePurgeAfter,
  DbError,
  getChannel,
  listChannels,
  listChannelsLite,
  setChannelStatus,
  unarchiveChannel,
  upsertChannel,
} from '../db/channels';
import { listItems } from '../db/items';
import { listRevisions, rollbackChannel } from '../db/revisions';
import {
  getGlobalInstructions,
  MAX_GLOBAL_INSTRUCTIONS_LENGTH,
  setGlobalInstructions,
} from '../db/settings';
import type { Channel, ChannelStatus, RevisionRecord } from '../db/types';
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
  sha256Hex,
  updateAdminCredentials,
  updateManagedFeedToken,
  verifyPassword,
} from '../auth/security';
import {
  listOAuthGrants,
  revokeAllOAuthGrants,
  revokeOAuthGrant,
} from '../auth/oauth';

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

async function computeInstructionsHash(instructions: string | null): Promise<string | null> {
  if (!instructions) return null;
  const full = await sha256Hex(instructions);
  return full.slice(0, 12);
}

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
    version_tag: ch.version_tag,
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
  if (rev.diff.items) {
    for (const item of rev.diff.items) {
      if (item.op === 'insert') deleted++;
      else if (item.op === 'delete' || item.op === 'prune') restored++;
      else if (item.op === 'update') reverted++;
    }
  }
  return {
    version: rev.version,
    version_tag: rev.version_tag,
    action: rev.action,
    summary: rev.summary,
    created_at: rev.created_at,
    ...(channelFields && channelFields.length > 0 ? { channel_fields: channelFields } : {}),
    ...(rev.diff.items && rev.diff.items.length > 0
      ? { items_delta: { restored, reverted, deleted } }
      : {}),
  };
}

function handleDbError(c: { json: (data: unknown, status?: number) => Response }, err: unknown) {
  if (err instanceof DbError) {
    const status =
      err.code === 'CHANNEL_NOT_FOUND' || err.code === 'REVISION_NOT_FOUND'
        ? 404
        : err.code === 'CONFLICT'
          ? 409
          : 400;
    return c.json({ error: err.message, code: err.code, ...(err.details ?? {}) }, status);
  }
  const msg = err instanceof Error ? err.message : 'Internal server error';
  return c.json({ error: msg, code: 'INTERNAL_ERROR' }, 500);
}

export function registerAdminRoutes(app: Hono<{ Bindings: Env }>): void {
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
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const username = typeof body.username === 'string' ? body.username : '';
    const password = typeof body.password === 'string' ? body.password : '';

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
      const code = err instanceof Error ? err.message : 'SETUP_FAILED';
      if (code === 'ALREADY_INITIALIZED') {
        return c.json({ error: 'Already initialized', code }, 403);
      }
      return c.json({ error: code, code }, 400);
    }
  });

  app.post('/api/admin/auth/login', async (c) => {
    await ensureSchema(c.env.DB);
    const admin = await getAdminRecord(c.env.DB);
    if (!admin) {
      return c.json({ error: 'Not initialized', code: 'NOT_INITIALIZED' }, 403);
    }

    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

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
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    try {
      const result = await upsertChannel(
        c.env.DB,
        {
          slug: String(body.slug ?? '').trim().toLowerCase(),
          title: typeof body.title === 'string' ? body.title : undefined,
          description: typeof body.description === 'string' ? body.description : undefined,
          max_items: typeof body.max_items === 'number' ? body.max_items : undefined,
          language: typeof body.language === 'string' ? body.language : undefined,
          tags: Array.isArray(body.tags) ? (body.tags as string[]) : [],
          site_url:
            body.site_url === null || typeof body.site_url === 'string'
              ? (body.site_url as string | null)
              : null,
          image_url:
            body.image_url === null || typeof body.image_url === 'string'
              ? (body.image_url as string | null)
              : null,
          ttl: body.ttl === null || typeof body.ttl === 'number' ? (body.ttl as number | null) : null,
          instructions:
            body.instructions === null || typeof body.instructions === 'string'
              ? (body.instructions as string | null)
              : null,
        },
        c.env.TIMEZONE,
      );

      const origin = new URL(c.req.url).origin;
      const feedToken = await resolveEffectiveFeedToken(c.env.DB);
      const serialized = await serializeChannel(result.channel, origin, feedToken, 0);
      return c.json({ channel: serialized, created: result.created }, 201);
    } catch (err) {
      return handleDbError(c as never, err);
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
    const [feedToken, revisions, items] = await Promise.all([
      resolveEffectiveFeedToken(c.env.DB),
      listRevisions(c.env.DB, slug, 20),
      listItems(c.env.DB, slug, { limit: channel.max_items, includeContent: false }),
    ]);

    const serializedChannel = await serializeChannel(channel, origin, feedToken, items.length);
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
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    try {
      const result = await upsertChannel(
        c.env.DB,
        {
          slug,
          ...(typeof body.title === 'string' ? { title: body.title } : {}),
          ...(typeof body.description === 'string' ? { description: body.description } : {}),
          ...(typeof body.max_items === 'number' ? { max_items: body.max_items } : {}),
          ...(typeof body.language === 'string' ? { language: body.language } : {}),
          ...(Array.isArray(body.tags) ? { tags: body.tags as string[] } : {}),
          ...(body.site_url !== undefined ? { site_url: body.site_url as string | null } : {}),
          ...(body.image_url !== undefined ? { image_url: body.image_url as string | null } : {}),
          ...(body.ttl !== undefined ? { ttl: body.ttl as number | null } : {}),
          ...(body.instructions !== undefined
            ? { instructions: body.instructions as string | null }
            : {}),
        },
        c.env.TIMEZONE,
      );

      const origin = new URL(c.req.url).origin;
      const [feedToken, items] = await Promise.all([
        resolveEffectiveFeedToken(c.env.DB),
        listItems(c.env.DB, slug, { limit: result.channel.max_items, includeContent: false }),
      ]);
      const serialized = await serializeChannel(result.channel, origin, feedToken, items.length);
      return c.json({
        channel: serialized,
        pruned: result.pruned ?? 0,
      });
    } catch (err) {
      return handleDbError(c as never, err);
    }
  });

  // Set channel status
  admin.post('/channels/:slug/status', async (c) => {
    const slug = c.req.param('slug');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const status = body.status as ChannelStatus;
    try {
      const result = await setChannelStatus(c.env.DB, slug, status, c.env.TIMEZONE);
      const origin = new URL(c.req.url).origin;
      const [feedToken, items] = await Promise.all([
        resolveEffectiveFeedToken(c.env.DB),
        listItems(c.env.DB, slug, { limit: result.channel.max_items, includeContent: false }),
      ]);
      const serialized = await serializeChannel(result.channel, origin, feedToken, items.length);
      return c.json({ channel: serialized });
    } catch (err) {
      return handleDbError(c as never, err);
    }
  });

  // Unarchive channel (restores previous_status)
  admin.post('/channels/:slug/unarchive', async (c) => {
    const slug = c.req.param('slug');
    try {
      const result = await unarchiveChannel(c.env.DB, slug, c.env.TIMEZONE);
      const origin = new URL(c.req.url).origin;
      const [feedToken, items] = await Promise.all([
        resolveEffectiveFeedToken(c.env.DB),
        listItems(c.env.DB, slug, { limit: result.channel.max_items, includeContent: false }),
      ]);
      const serialized = await serializeChannel(result.channel, origin, feedToken, items.length);
      return c.json({ channel: serialized });
    } catch (err) {
      return handleDbError(c as never, err);
    }
  });

  // Rollback channel (dry_run preview or execute)
  admin.post('/channels/:slug/rollback', async (c) => {
    const slug = c.req.param('slug');
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const targetVersion =
      typeof body.target_version === 'number' || typeof body.target_version === 'string'
        ? body.target_version
        : undefined;
    const dryRun = body.dry_run === true;

    try {
      const result = await rollbackChannel(
        c.env.DB,
        slug,
        targetVersion,
        c.env.TIMEZONE,
        dryRun,
      );
      const origin = new URL(c.req.url).origin;
      const [feedToken, items] = await Promise.all([
        resolveEffectiveFeedToken(c.env.DB),
        listItems(c.env.DB, slug, { limit: result.channel.max_items, includeContent: false }),
      ]);
      const serialized = await serializeChannel(result.channel, origin, feedToken, items.length);
      return c.json({
        channel: serialized,
        version: result.version,
        version_tag: result.version_tag,
        rolled_back_to: result.rolled_back_to,
        dry_run: result.dry_run,
        items_restored: result.items_restored,
        items_reverted: result.items_reverted,
        items_deleted: result.items_deleted,
        channel_fields_reverted: result.channel_fields_reverted,
      });
    } catch (err) {
      return handleDbError(c as never, err);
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
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const instructions =
      body.instructions === null || typeof body.instructions === 'string'
        ? (body.instructions as string | null)
        : null;

    try {
      const result = await setGlobalInstructions(c.env.DB, instructions);
      return c.json({
        ...result,
        max_length: MAX_GLOBAL_INSTRUCTIONS_LENGTH,
      });
    } catch (err) {
      return handleDbError(c as never, err);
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
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const target = body.target === 'feed' || body.target === 'mcp' ? body.target : null;
    if (!target) {
      return c.json({ error: 'Invalid target' }, 400);
    }
    const res = await rotateManagedToken(c.env.DB, target);
    return c.json({ target, ...res });
  });

  admin.put('/security/feed-token', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const token = typeof body.token === 'string' ? body.token : '';
    try {
      const res = await updateManagedFeedToken(c.env.DB, token);
      return c.json(res);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'INVALID_TOKEN' }, 400);
    }
  });

  admin.put('/security/mcp-token-enabled', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const enabled = body.enabled === true;
    const res = await setManagedMcpTokenEnabled(c.env.DB, enabled);
    return c.json(res);
  });

  admin.put('/security/account', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const username = typeof body.username === 'string' ? body.username : '';
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword =
      typeof body.newPassword === 'string' && body.newPassword.length > 0
        ? body.newPassword
        : undefined;

    try {
      const updated = await updateAdminCredentials(
        c.env.DB,
        currentPassword,
        username,
        newPassword,
      );
      const sessionSecret = await getOrCreateSessionSecret(c.env.DB);
      const token = await createSessionToken(updated.username, sessionSecret);
      return c.json(
        { ok: true, username: updated.username },
        200,
        { 'Set-Cookie': buildSessionCookieHeader(token, c.req.url) },
      );
    } catch (err) {
      const code = err instanceof Error ? err.message : 'UPDATE_FAILED';
      const status = code === 'INVALID_CURRENT_PASSWORD' ? 401 : 400;
      return c.json({ error: code, code }, status);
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
