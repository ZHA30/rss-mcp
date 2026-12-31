import { DbError, withOptimisticRetry } from './channels.js';
import type { GlobalInstructions, SetGlobalInstructionsResult, SettingRow } from './types.js';
import { computeNextSettingVersion } from './version-tag.js';

export const GLOBAL_INSTRUCTIONS_KEY = 'global_instructions';
export const MAX_GLOBAL_INSTRUCTIONS_LENGTH = 8000;

export async function getGlobalInstructions(db: D1Database): Promise<GlobalInstructions> {
  const row = await db
    .prepare('SELECT key, value, version, updated_at FROM settings WHERE key = ?')
    .bind(GLOBAL_INSTRUCTIONS_KEY)
    .first<SettingRow>();

  if (!row) {
    return {
      configured: false,
      instructions: null,
      version: null,
      updated_at: null,
    };
  }

  const instructions = row.value ?? null;
  return {
    configured: instructions !== null && instructions.length > 0,
    instructions,
    version: row.version || null,
    updated_at: row.updated_at,
  };
}

export async function setGlobalInstructions(
  db: D1Database,
  instructions: string | null,
  timeZone?: string,
): Promise<SetGlobalInstructionsResult> {
  let nextValue: string | null;
  if (instructions === null) {
    nextValue = null;
  } else if (typeof instructions === 'string') {
    const trimmed = instructions.trim();
    if (trimmed.length < 1 || trimmed.length > MAX_GLOBAL_INSTRUCTIONS_LENGTH) {
      throw new DbError(
        'INVALID_INPUT',
        `Global instructions must be between 1 and ${MAX_GLOBAL_INSTRUCTIONS_LENGTH} characters (or null to clear).`,
      );
    }
    nextValue = trimmed;
  } else {
    throw new DbError(
      'INVALID_INPUT',
      `Global instructions must be a string (1-${MAX_GLOBAL_INSTRUCTIONS_LENGTH} characters) or null.`,
    );
  }

  return withOptimisticRetry(async () => {
    const existing = await db
      .prepare('SELECT key, value, version, updated_at FROM settings WHERE key = ?')
      .bind(GLOBAL_INSTRUCTIONS_KEY)
      .first<SettingRow>();

    if (!existing && nextValue === null) {
      return {
        configured: false,
        instructions: null,
        version: null,
        updated_at: null,
        changed: false,
      };
    }

    if (existing && existing.value === nextValue) {
      return {
        configured: existing.value !== null && existing.value.length > 0,
        instructions: existing.value,
        version: existing.version || null,
        updated_at: existing.updated_at,
        changed: false,
      };
    }

    const nowDate = new Date();
    const now = nowDate.toISOString();
    const nextVersion = computeNextSettingVersion(existing?.version, nowDate, timeZone);

    if (!existing && nextValue !== null) {
      try {
        await db
          .prepare('INSERT INTO settings (key, value, version, updated_at) VALUES (?, ?, ?, ?)')
          .bind(GLOBAL_INSTRUCTIONS_KEY, nextValue, nextVersion, now)
          .run();
      } catch (err) {
        if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
          throw new DbError(
            'CONFLICT',
            'Global instructions were modified concurrently. Please retry.',
          );
        }
        throw err;
      }

      return {
        configured: true,
        instructions: nextValue,
        version: nextVersion,
        updated_at: now,
        changed: true,
      };
    }

    // existing && existing.value !== nextValue (including clearing to null)
    const res = await db
      .prepare(
        'UPDATE settings SET value = ?, version = ?, updated_at = ? WHERE key = ? AND version = ?',
      )
      .bind(nextValue, nextVersion, now, GLOBAL_INSTRUCTIONS_KEY, existing!.version)
      .run();

    if ((res.meta.changes ?? 0) === 0) {
      throw new DbError(
        'CONFLICT',
        'Global instructions were modified concurrently. Please retry.',
      );
    }

    return {
      configured: nextValue !== null,
      instructions: nextValue,
      version: nextVersion,
      updated_at: now,
      changed: true,
    };
  });
}
