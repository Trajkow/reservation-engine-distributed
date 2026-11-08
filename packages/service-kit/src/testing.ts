/**
 * Test helpers (import from '@rd/service-kit/testing'): fake broker channel, fake DB, pg-backed client, schema reset,
 * throwaway RabbitMQ vhost. `startFakeGrpcServer` lives in the main entry ('@rd/service-kit').
 */
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {promisify} from 'node:util';
import type {ConsumeMessage, Options} from 'amqplib';
import pg from 'pg';
import {mgmt} from './amqp.js';
import type {ConsumerChannel} from './consumer.js';
import type {RawTx, TxRunner} from './db.js';
import {quoteIdent} from './db.js';

const execFileAsync = promisify(execFile);

// ---- fake broker channel

export type FakeChannel = ConsumerChannel & {
  acked: ConsumeMessage[];
  nacked: {msg: ConsumeMessage; requeue: boolean}[];
  published: {exchange: string; routingKey: string; content: Buffer; options: Options.Publish}[];
  /** Make the next `publish` reject (to test the "retry publish failed" path). */
  failNextPublish(err?: Error): void;
  /** Parsed JSON of the published message at `index`. */
  publishedJson(index: number): any;
};

/**
 * In-memory stand-in for the broker channel of `createMessageHandler`. Records acks/nacks/publishes.
 * ```ts
 * const channel = fakeChannel();
 * const handle = createMessageHandler({service: 'payment', schema: 'payment', handlers, prisma: fakeDb()}, channel);
 * await handle(fakeMessage(event));
 * expect(channel.acked).toHaveLength(1);
 * ```
 */
export function fakeChannel(): FakeChannel {
  let failNext: Error | undefined;
  const ch: FakeChannel = {
    acked: [],
    nacked: [],
    published: [],
    ack(msg) {
      ch.acked.push(msg);
    },
    nack(msg, _allUpTo, requeue = true) {
      ch.nacked.push({msg, requeue});
    },
    async publish(exchange, routingKey, content, options = {}) {
      if (failNext) {
        const err = failNext;
        failNext = undefined;
        throw err;
      }
      ch.published.push({exchange, routingKey, content, options});
      return true;
    },
    failNextPublish(err = new Error('publish failed')) {
      failNext = err;
    },
    publishedJson(index) {
      return JSON.parse(ch.published[index].content.toString('utf8'));
    },
  };
  return ch;
}

/** Build a delivered message from an event object (or raw string/Buffer for invalid-body tests). */
export function fakeMessage(
  body: unknown,
  opts: {headers?: Record<string, unknown>; messageId?: string; redelivered?: boolean; routingKey?: string} = {},
): ConsumeMessage {
  const content = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const id = opts.messageId ?? (typeof body === 'object' && body && 'id' in body ? String((body as {id: unknown}).id) : randomUUID());
  return {
    content,
    fields: {
      consumerTag: 'fake',
      deliveryTag: Math.floor(Math.random() * 1e9),
      redelivered: opts.redelivered ?? false,
      exchange: 'reservation.events',
      routingKey: opts.routingKey ?? (typeof body === 'object' && body && 'type' in body ? String((body as {type: unknown}).type) : ''),
    },
    properties: {
      headers: opts.headers ?? {},
      messageId: id,
      contentType: 'application/json',
    } as ConsumeMessage['properties'],
  };
}

// ---- fake database (unit tests of the consumer)

export type FakeDb = TxRunner<RawTx> &
  RawTx & {
    /** Committed `processed_message` ids. */
    processed: Set<string>;
    /** Every statement executed through a transaction (for assertions), including rolled back ones. */
    statements: {sql: string; values: unknown[]}[];
    transactions: number;
  };

/**
 * In-memory `TxRunner`: understands only the consumer's `INSERT INTO … processed_message … ON CONFLICT DO NOTHING`
 * (0 rows when the id is already committed or pending) and rolls the dedupe row back when the callback throws.
 * Every other statement just returns 1 / [].
 */
export function fakeDb(): FakeDb {
  const db: FakeDb = {
    processed: new Set(),
    statements: [],
    transactions: 0,
    async $transaction(fn) {
      db.transactions++;
      const pending = new Set<string>();
      const tx: RawTx = {
        async $executeRawUnsafe(sql: string, ...values: any[]) {
          db.statements.push({sql, values});
          if (/INSERT INTO\s+\S*processed_message/i.test(sql)) {
            const id = String(values[0]);
            if (db.processed.has(id) || pending.has(id)) return 0;
            pending.add(id);
            return 1;
          }
          return 1;
        },
        async $queryRawUnsafe(sql: string, ...values: any[]) {
          db.statements.push({sql, values});
          return [] as any;
        },
      };
      const result = await fn(tx);
      for (const id of pending) db.processed.add(id);
      return result;
    },
    $executeRawUnsafe: async () => 1,
    $queryRawUnsafe: async () => [] as any,
  };
  return db;
}

// ---- pg-backed client (integration tests without Prisma)

export type PgClient = TxRunner<RawTx> &
  RawTx & {
    end(): Promise<void>;
    pool: pg.Pool;
  };

/** Same structural interface as Prisma's client, over a `pg.Pool`. Only for service-kit's own integration test. */
export function createPgClient(url: string): PgClient {
  const pool = new pg.Pool({connectionString: url, max: 5});
  const run = async (q: {query: (sql: string, values: unknown[]) => Promise<pg.QueryResult>}, sql: string, values: unknown[]) =>
    q.query(sql, values);
  const txFor = (client: pg.PoolClient): RawTx => ({
    $executeRawUnsafe: async (sql, ...values) => (await run(client, sql, values)).rowCount ?? 0,
    $queryRawUnsafe: async (sql, ...values) => (await run(client, sql, values)).rows as any,
  });
  return {
    pool,
    end: () => pool.end(),
    async $transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(txFor(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    $executeRawUnsafe: async (sql, ...values) => (await run(pool, sql, values)).rowCount ?? 0,
    $queryRawUnsafe: async (sql, ...values) => (await run(pool, sql, values)).rows as any,
  };
}

// ---- schema reset

/**
 * Drop and recreate Postgres schema(s) for an e2e setup, then (optionally) apply the service's migrations.
 * Connect as the OWNER role (`MIGRATE_DATABASE_URL` of `<svc>_test`).
 *
 * ```ts
 * await resetSchema(process.env.MIGRATE_DATABASE_URL!, 'catalog', {migrate: {cwd: appDir}});
 * ```
 * Without `migrate` the empty schema is recreated (use it when the test creates its own tables).
 * With `migrate` the schema is only dropped and the init migration creates it again; runs `prisma migrate deploy --config prisma.config.ts` in `cwd` (needs the app's `prisma` devDependency),
 * and first clears `public._prisma_migrations` — Prisma keeps its history there, so dropping the schema alone would make
 * `migrate deploy` think everything is already applied.
 */
export async function resetSchema(
  url: string,
  schema: string | string[],
  opts: {migrate?: {cwd: string; env?: Record<string, string>}} = {},
): Promise<void> {
  const schemas = Array.isArray(schema) ? schema : [schema];
  const client = new pg.Client({connectionString: url});
  await client.connect();
  try {
    for (const s of schemas) {
      await client.query(`DROP SCHEMA IF EXISTS ${quoteIdent(s)} CASCADE`);
      // With migrations, the init migration creates the schema itself (Prisma emits CREATE SCHEMA).
      if (!opts.migrate) await client.query(`CREATE SCHEMA ${quoteIdent(s)}`);
    }
    if (opts.migrate) await client.query('DROP TABLE IF EXISTS public._prisma_migrations');
  } finally {
    await client.end();
  }
  if (opts.migrate) {
    await execFileAsync('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--config', 'prisma.config.ts'], {
      cwd: opts.migrate.cwd,
      env: {...process.env, MIGRATE_DATABASE_URL: url, ...opts.migrate.env},
    });
  }
}

// ---- throwaway RabbitMQ vhost

export type TestVhost = {
  vhost: string;
  /** `amqp://rd:rd@127.0.0.1:5672/<vhost>` */
  amqpUrl: string;
  drop(): Promise<void>;
};

export type TestVhostOptions = {
  managementUrl?: string;
  amqpBase?: string;
  /** Path of `infra/rabbitmq/definitions.json`: exchanges, queues and bindings are copied into the vhost. */
  definitionsPath?: string;
  auth?: string;
};

/**
 * Create vhost `name` (e.g. `/test-kit`) with the project's topology, via the management API. Never touches `/`.
 * `await vhost.drop()` in teardown deletes it with every queue and message.
 */
export async function createTestVhost(name: string, opts: TestVhostOptions = {}): Promise<TestVhost> {
  if (name === '/' || !name.startsWith('/test-')) throw new Error('test vhosts must be named /test-<something>');
  const management = opts.managementUrl ?? 'http://127.0.0.1:15672';
  const auth = opts.auth ?? 'rd:rd';
  const enc = encodeURIComponent(name);
  await mgmt(management, 'DELETE', `/vhosts/${enc}`, undefined, auth); // clean leftovers of a crashed run
  const created = await mgmt(management, 'PUT', `/vhosts/${enc}`, {}, auth);
  if (!created.ok) throw new Error(`create vhost failed: ${created.status} ${await created.text()}`);
  const perms = await mgmt(management, 'PUT', `/permissions/${enc}/rd`, {configure: '.*', write: '.*', read: '.*'}, auth);
  if (!perms.ok) throw new Error(`set permissions failed: ${perms.status}`);
  if (opts.definitionsPath) {
    const defs = JSON.parse(readFileSync(opts.definitionsPath, 'utf8')) as Record<string, any[]>;
    const body = {
      exchanges: defs.exchanges.map((e) => ({...e, vhost: name})),
      queues: defs.queues.map((q) => ({...q, vhost: name})),
      bindings: defs.bindings.map((b) => ({...b, vhost: name})),
    };
    const imported = await mgmt(management, 'POST', `/definitions/${enc}`, body, auth);
    if (!imported.ok) throw new Error(`import definitions failed: ${imported.status} ${await imported.text()}`);
  }
  const base = opts.amqpBase ?? 'amqp://rd:rd@127.0.0.1:5672';
  return {
    vhost: name,
    amqpUrl: `${base}/${enc}`,
    drop: async () => void (await mgmt(management, 'DELETE', `/vhosts/${enc}`, undefined, auth)),
  };
}
