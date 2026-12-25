import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  kind: 'postgres' | 'pglite';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function toUint8Array(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (Buffer.isBuffer(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (typeof value === 'string') {
    if (value.startsWith('\\x')) {
      return new Uint8Array(Buffer.from(value.slice(2), 'hex'));
    }
    return new Uint8Array(Buffer.from(value, 'base64'));
  }
  return new Uint8Array(0);
}

class PgClientAdapter implements DbClient {
  kind: 'postgres' = 'postgres';
  private pool: pg.Pool;

  constructor(connectionString: string) {
    const isRemote =
      !connectionString.includes('localhost') &&
      !connectionString.includes('127.0.0.1') &&
      !connectionString.includes('@postgres:');
    this.pool = new pg.Pool({
      connectionString,
      max: 20,
      ssl:
        process.env.PGSSLMODE === 'disable'
          ? false
          : isRemote && !connectionString.includes('sslmode=disable')
            ? { rejectUnauthorized: false }
            : undefined,
    });
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<T>> {
    const res = await this.pool.query(sql, params);
    return {
      rows: res.rows as T[],
      rowCount: res.rowCount ?? res.rows.length,
    };
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const txClient: DbClient = {
        kind: 'postgres',
        query: async <R = Record<string, unknown>>(sql: string, params?: unknown[]) => {
          const res = await client.query(sql, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
        transaction: (inner) => inner(txClient),
        close: async () => {},
      };
      const result = await fn(txClient);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class PGliteAdapter implements DbClient {
  kind: 'pglite' = 'pglite';
  private db: PGlite;
  private lock: Promise<void> = Promise.resolve();

  constructor(dataDir?: string) {
    if (dataDir && dataDir !== 'memory://') {
      const fullPath = resolve(dataDir);
      mkdirSync(dirname(fullPath), { recursive: true });
      this.db = new PGlite(fullPath);
    } else {
      this.db = new PGlite();
    }
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lock.then(fn, fn);
    this.lock = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<T>> {
    return this.withLock(async () => {
      const normalized = params?.map((p) =>
        Buffer.isBuffer(p) ? new Uint8Array(p.buffer, p.byteOffset, p.byteLength) : p,
      );
      const res = await this.db.query<T>(sql, normalized);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    });
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    return this.withLock(async () => {
      return this.db.transaction(async (pgTx) => {
        const txClient: DbClient = {
          kind: 'pglite',
          query: async <R = Record<string, unknown>>(sql: string, params?: unknown[]) => {
            const normalized = params?.map((p) =>
              Buffer.isBuffer(p) ? new Uint8Array(p.buffer, p.byteOffset, p.byteLength) : p,
            );
            const res = await pgTx.query<R>(sql, normalized);
            return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
          },
          transaction: (inner) => inner(txClient),
          close: async () => {},
        };
        return fn(txClient);
      });
    });
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}

export async function createDatabase(databaseUrl: string): Promise<DbClient> {
  if (databaseUrl && (databaseUrl.startsWith('postgres://') || databaseUrl.startsWith('postgresql://'))) {
    const adapter = new PgClientAdapter(databaseUrl);
    // Quick sanity check
    await adapter.query('SELECT 1');
    return adapter;
  }
  if (databaseUrl === 'memory://' || databaseUrl === 'pglite://memory') {
    const adapter = new PGliteAdapter('memory://');
    await adapter.query('SELECT 1');
    return adapter;
  }
  const path = databaseUrl.startsWith('pglite://')
    ? databaseUrl.slice('pglite://'.length)
    : '.data/pglite';
  const adapter = new PGliteAdapter(path);
  await adapter.query('SELECT 1');
  return adapter;
}
