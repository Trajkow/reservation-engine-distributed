import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {DomainEvent} from '@rd/contracts';
import {EVENTS_EXCHANGE, publishConfirm, type ConfirmPublisher} from './amqp.js';
import {noopLogger, quoteIdent, type KitLogger, type RawTx, type TxRunner} from './db.js';
import {HEADER} from './context.js';

/** The SQL to paste into a service's init migration (`outbox` + `processed_message` + grants). */
export function outboxSql(opts: {schema: string; appRole: string}): string {
  quoteIdent(opts.schema);
  quoteIdent(opts.appRole);
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'outbox.sql');
  return readFileSync(file, 'utf8').replaceAll('__SCHEMA__', opts.schema).replaceAll('__APP_ROLE__', opts.appRole);
}

/**
 * Writes events to the service's `outbox` table. Always call it inside the transaction of the state change it
 * describes (publishers never publish to the broker directly).
 */
export class Outbox {
  private readonly table: string;

  constructor(readonly schema: string) {
    this.table = `${quoteIdent(schema)}.outbox`;
  }

  /** `await outbox.add(tx, makeEvent(RoutingKey.ReservationHeld, payload, {correlationId, tenantId}))` */
  async add(tx: RawTx, event: DomainEvent): Promise<void> {
    await tx.$executeRawUnsafe(
      `INSERT INTO ${this.table} (id, routing_key, payload) VALUES ($1::uuid, $2, $3::jsonb)`,
      event.id,
      event.type,
      JSON.stringify(event),
    );
  }
}

export type OutboxLag = {pending: number; oldestAgeSeconds: number};
/** Lag above this logs a warning (checked every `LAG_CHECK_MS`). */
export const OUTBOX_LAG_WARN_SECONDS = 30;
const LAG_CHECK_MS = 10_000;

/** Unpublished rows: how many and the age of the oldest (0 when none). Cheap: partial scan of `published_at IS NULL`. */
export async function outboxLag(db: Pick<RawTx, '$queryRawUnsafe'>, schema: string): Promise<OutboxLag> {
  const [r] = await db.$queryRawUnsafe<{pending: bigint | number; age: number | null}[]>(
    `SELECT count(*) AS pending, extract(epoch FROM now() - min(created_at))::float8 AS age
     FROM ${quoteIdent(schema)}.outbox WHERE published_at IS NULL`,
  );
  return {pending: Number(r?.pending ?? 0), oldestAgeSeconds: Math.round(Number(r?.age ?? 0) * 10) / 10};
}

type OutboxRow = {id: string; routing_key: string; payload: DomainEvent | string};

export type OutboxRelayOptions<Tx extends RawTx> = {
  prisma: TxRunner<Tx>;
  schema: string;
  publisher: ConfirmPublisher;
  pollMs?: number;
  batchSize?: number;
  exchange?: string;
  logger?: KitLogger;
  /** Published rows older than this are deleted once a day. Default 7. */
  retentionDays?: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Polls unpublished outbox rows and publishes them on a confirm channel; a row is marked published only after the
 * broker confirmed it. `SELECT … FOR UPDATE SKIP LOCKED` makes several replicas safe. At-least-once: a crash between
 * the confirm and the commit republishes, which consumers absorb through `processed_message`.
 */
export class OutboxRelay<Tx extends RawTx = RawTx> {
  private readonly table: string;
  private readonly logger: KitLogger;
  private timer?: NodeJS.Timeout;
  private cleanupTimer?: NodeJS.Timeout;
  private lagTimer?: NodeJS.Timeout;
  private stopped = true;
  private inFlight: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: OutboxRelayOptions<Tx>) {
    this.table = `${quoteIdent(opts.schema)}.outbox`;
    this.logger = opts.logger ?? noopLogger;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const loop = () => {
      if (this.stopped) return;
      this.inFlight = this.tick()
        .catch((err) => this.logger.error({err: String(err)}, 'outbox relay tick failed'))
        .finally(() => {
          if (!this.stopped) this.timer = setTimeout(loop, this.opts.pollMs ?? 1000);
        });
    };
    loop();
    void this.cleanup();
    this.cleanupTimer = setInterval(() => void this.cleanup(), DAY_MS);
    this.cleanupTimer.unref();
    this.lagTimer = setInterval(() => void this.checkLag(), LAG_CHECK_MS);
    this.lagTimer.unref();
  }

  /** Warn when the oldest unpublished row is older than 30 s (broker down or relay stuck). */
  async checkLag(): Promise<OutboxLag | undefined> {
    try {
      const lag = await outboxLag(this.opts.prisma as unknown as Pick<RawTx, '$queryRawUnsafe'>, this.opts.schema);
      if (lag.oldestAgeSeconds > OUTBOX_LAG_WARN_SECONDS) this.logger.warn({...lag, schema: this.opts.schema}, 'outbox lag above 30 s');
      return lag;
    } catch (err) {
      this.logger.warn({err: String(err)}, 'outbox lag check failed');
      return undefined;
    }
  }

  /** Stop polling and wait for the batch in flight. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    if (this.lagTimer) clearInterval(this.lagTimer);
    await this.inFlight.catch(() => undefined);
  }

  /** Publish one batch; returns how many rows were published. */
  async tick(): Promise<number> {
    const { exchange = EVENTS_EXCHANGE, batchSize = 50 } = this.opts;
    return this.opts.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRawUnsafe<OutboxRow[]>(
        `SELECT id::text AS id, routing_key, payload FROM ${this.table}
         WHERE published_at IS NULL ORDER BY created_at, id LIMIT ${Math.trunc(batchSize)} FOR UPDATE SKIP LOCKED`,
      );
      let published = 0;
      for (const row of rows) {
        const event = (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as DomainEvent;
        try {
          await publishConfirm(this.opts.publisher, exchange, row.routing_key, JSON.stringify(event), {
            messageId: row.id,
            timeout: 10_000,
            type: row.routing_key,
            timestamp: Math.floor(Date.parse(event.occurredAt) / 1000),
            headers: {[HEADER.correlationId]: event.correlationId},
          });
          await tx.$executeRawUnsafe(`UPDATE ${this.table} SET published_at = now() WHERE id = $1::uuid`, row.id);
          published++;
        } catch (err) {
          await tx.$executeRawUnsafe(
            `UPDATE ${this.table} SET attempts = attempts + 1, last_error = $2 WHERE id = $1::uuid`,
            row.id,
            String((err as Error)?.message ?? err).slice(0, 1000),
          );
          this.logger.warn({outboxId: row.id, err: String(err)}, 'outbox publish failed, will retry');
          break; // keep order: don't publish later rows before this one
        }
      }
      return published;
    });
  }

  /** Delete published rows past the retention window. */
  async cleanup(): Promise<number> {
    const days = Math.trunc(this.opts.retentionDays ?? 7);
    try {
      return await this.opts.prisma.$transaction((tx) =>
        tx.$executeRawUnsafe(`DELETE FROM ${this.table} WHERE published_at < now() - ($1::int * interval '1 day')`, days),
      );
    } catch (err) {
      this.logger.warn({err: String(err)}, 'outbox cleanup failed');
      return 0;
    }
  }
}
