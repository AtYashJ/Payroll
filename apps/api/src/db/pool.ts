import pg from 'pg';

// dates (no time) come back as 'YYYY-MM-DD' text, not as JavaScript Date objects
pg.types.setTypeParser(1082, (v: string) => v);

export type Pool = pg.Pool;
export type Client = pg.PoolClient;

export function createPool(connectionString: string, max = 10): Pool {
  return new pg.Pool({ connectionString, max });
}

/** Runs fn inside one transaction; rolls back if fn throws. */
export async function withTransaction<T>(pool: Pool, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs fn in a transaction scoped to the given stores. The database's row-level security
 * only shows rows of these stores (see app_store_ids() in 0001_init.sql). With an empty
 * list nothing is visible. Every store-level query in the API must go through this.
 */
export async function withStoreScope<T>(pool: Pool, storeIds: string[], fn: (c: Client) => Promise<T>): Promise<T> {
  for (const id of storeIds) {
    if (!UUID.test(id)) throw new Error(`not a store id: ${id}`);
  }
  return withTransaction(pool, async (c) => {
    await c.query("SELECT set_config('app.store_ids', $1, true)", [storeIds.join(',')]);
    return fn(c);
  });
}
