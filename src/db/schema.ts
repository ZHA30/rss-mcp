import initialSchema from '../../migrations/0001_init.sql';

// The initial migration is fixed DDL, with no semicolons inside literals.
const statements = initialSchema
  .replace(/^\s*--[^\n]*/gm, '')
  .split(';')
  .map((statement) => statement.trim())
  .filter(Boolean);

// Cache both in-flight and successful initialization for this D1 binding.
const schemaReady = new WeakMap<D1Database, Promise<void>>();

async function initSchema(db: D1Database): Promise<void> {
  await db.batch(statements.map((sql) => db.prepare(sql)));
}

export function resetSchemaCache(db: D1Database): void {
  schemaReady.delete(db);
}

export function ensureSchema(db: D1Database): Promise<void> {
  const ready = schemaReady.get(db);
  if (ready) return ready;

  const pending = initSchema(db).catch((error: unknown) => {
    schemaReady.delete(db);
    throw error;
  });
  schemaReady.set(db, pending);
  return pending;
}
