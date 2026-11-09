import {
  isEventType,
  parseEnvelope,
  parseEvent,
  NO_TENANT,
  type DomainEvent,
  type EventType,
} from '@rd/contracts';
import type {ConsumeMessage, Options} from 'amqplib';
import {RETRY_EXCHANGE, type Amqp, type PublishOpts} from './amqp.js';
import {runWithContext} from './context.js';
import {noopLogger, quoteIdent, type KitLogger, type RawTx, type TxRunner} from './db.js';
import {TenantTx} from './tenant.js';

/** Retries after the first delivery: 1 s, 5 s, 25 s (README: events). The 4th failed delivery goes to the DLQ. */
export const RETRY_DELAYS_MS = [1000, 5000, 25_000] as const;
export const ATTEMPT_HEADER = 'x-attempt';
export const DEFAULT_PREFETCH = 10;
export const STATS_INTERVAL_MS = 60_000;

export type EventHandler<T extends EventType, Tx extends RawTx> = (event: DomainEvent<T>, tx: Tx) => Promise<void>;

/** One handler per event type the service reacts to. Types without a handler are acked and ignored. */
export type EventHandlers<Tx extends RawTx> = {[K in EventType]?: EventHandler<K, Tx>};

/** What the consumer needs from a broker channel (an amqp-connection-manager `ChannelWrapper` or `fakeChannel()`). */
export interface ConsumerChannel {
  ack(msg: ConsumeMessage): void;
  nack(msg: ConsumeMessage, allUpTo?: boolean, requeue?: boolean): void;
  /** Confirmed publish (used to send a failed message to the retry exchange). */
  publish(exchange: string, routingKey: string, content: Buffer, options?: PublishOpts): Promise<unknown>;
}

export type ConsumerOptions<Tx extends RawTx> = {
  /** Service name: retry key is `<service>.retry`, queue defaults to `<service>.events`. */
  service: string;
  queue?: string;
  /** Postgres schema holding `processed_message`. */
  schema: string;
  handlers: EventHandlers<Tx>;
  prisma: TxRunner<Tx>;
  /** Defaults to `new TenantTx(prisma)`. */
  tenantTx?: TenantTx<Tx>;
  logger?: KitLogger;
  retryDelaysMs?: readonly number[];
  /** Counts every outcome; `startConsumer` logs and resets it once a minute. */
  stats?: ConsumerStats;
};

export type ConsumerStatsSnapshot = {handled: number; duplicate: number; ignored: number; retried: number; dead: number};

/** Per-process outcome counters of one consumer. `handled` = processed by a handler, `dead` = sent to the DLQ. */
export class ConsumerStats {
  private current: ConsumerStatsSnapshot = {handled: 0, duplicate: 0, ignored: 0, retried: 0, dead: 0};
  private total: ConsumerStatsSnapshot = {handled: 0, duplicate: 0, ignored: 0, retried: 0, dead: 0};

  record(outcome: MessageOutcome | undefined): void {
    if (!outcome) return;
    const key = ({processed: 'handled', duplicate: 'duplicate', ignored: 'ignored', retried: 'retried', 'dead-lettered': 'dead'} as const)[outcome];
    this.current[key]++;
    this.total[key]++;
  }

  /** Counts since the last `drain()`. */
  drain(): ConsumerStatsSnapshot {
    const out = this.current;
    this.current = {handled: 0, duplicate: 0, ignored: 0, retried: 0, dead: 0};
    return out;
  }

  /** Counts since the process started. */
  totals(): ConsumerStatsSnapshot {
    return {...this.total};
  }
}

export type MessageOutcome = 'processed' | 'duplicate' | 'ignored' | 'retried' | 'dead-lettered';

function attemptOf(msg: ConsumeMessage): number {
  const raw = msg.properties.headers?.[ATTEMPT_HEADER];
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/**
 * The message handler behind `startConsumer`, separated from the broker so it can be driven with `fakeChannel()`.
 *
 * Per message:
 *  1. invalid envelope / payload  -> `nack(requeue=false)` -> DLX -> `<svc>.events.dlq` (poison, never retried);
 *  2. type with no handler (known or unknown) -> ack, ignore;
 *  3. ONE transaction (`TenantTx` with `envelope.tenantId`, a plain transaction when it is `""`) that first does
 *     `INSERT INTO processed_message … ON CONFLICT DO NOTHING`: 0 rows = duplicate -> ack, skip; otherwise runs the
 *     handler, so the dedupe row and the handler's writes commit (or roll back) together;
 *  4. handler error: `x-attempt` = retries already done (missing = 0). If < 3, publish a copy to
 *     `reservation.events.retry` with key `<service>.retry`, `expiration` 1 s / 5 s / 25 s and `x-attempt + 1`, then
 *     ack the original; else `nack(requeue=false)` -> DLQ.
 */
export function createMessageHandler<Tx extends RawTx>(
  opts: ConsumerOptions<Tx>,
  channel: ConsumerChannel,
): (msg: ConsumeMessage | null) => Promise<MessageOutcome | undefined> {
  const logger = opts.logger ?? noopLogger;
  const delays = opts.retryDelaysMs ?? RETRY_DELAYS_MS;
  const tenantTx = opts.tenantTx ?? new TenantTx<Tx>(opts.prisma);
  const processed = `${quoteIdent(opts.schema)}.processed_message`;

  const deadLetter = (msg: ConsumeMessage, why: string, err?: unknown, correlationId?: string): MessageOutcome => {
    logger.error(
      {err: err ? String((err as Error).message ?? err) : undefined, messageId: msg.properties.messageId, correlationId, queue: opts.queue ?? `${opts.service}.events`},
      why,
    );
    channel.nack(msg, false, false);
    return 'dead-lettered';
  };

  const stats = opts.stats;
  return async (msg) => {
    const outcome = await handleMessage(msg);
    stats?.record(outcome);
    return outcome;
  };

  async function handleMessage(msg: ConsumeMessage | null): Promise<MessageOutcome | undefined> {
    if (!msg) return undefined; // consumer cancelled by the broker
    let envelope;
    try {
      envelope = parseEnvelope(msg.content);
    } catch (err) {
      return deadLetter(msg, 'invalid event envelope, dead-lettering', err);
    }

    const type = envelope.type;
    const handler = isEventType(type) ? (opts.handlers[type] as EventHandler<EventType, Tx> | undefined) : undefined;
    if (!handler) {
      logger.debug({type, id: envelope.id}, 'no handler for event type, ignoring');
      channel.ack(msg);
      return 'ignored';
    }

    let event: DomainEvent;
    try {
      event = parseEvent(envelope);
    } catch (err) {
      return deadLetter(msg, `invalid ${type} payload, dead-lettering`, err, envelope.correlationId);
    }

    return runWithContext(
      {correlationId: event.correlationId, requestId: event.id, tenantId: event.tenantId || undefined},
      async () => {
        const work = async (tx: Tx): Promise<'processed' | 'duplicate'> => {
          const inserted = await tx.$executeRawUnsafe(
            `INSERT INTO ${processed} (message_id, type) VALUES ($1::uuid, $2) ON CONFLICT DO NOTHING`,
            event.id,
            event.type,
          );
          if (inserted === 0) return 'duplicate';
          await handler(event, tx);
          return 'processed';
        };
        try {
          const outcome =
            event.tenantId === NO_TENANT ? await opts.prisma.$transaction(work) : await tenantTx.run(event.tenantId, work);
          if (outcome === 'duplicate') logger.info({type, id: event.id, correlationId: event.correlationId}, 'duplicate message, skipping');
          channel.ack(msg);
          return outcome;
        } catch (err) {
          const attempt = attemptOf(msg);
          if (attempt >= delays.length) {
            return deadLetter(msg, `handler for ${type} failed after ${attempt} retries, dead-lettering`, err, event.correlationId);
          }
          logger.warn({type, id: event.id, correlationId: event.correlationId, attempt: attempt + 1, err: String((err as Error)?.message ?? err)}, 'handler failed, retrying');
          try {
            const props = msg.properties;
            const options: Options.Publish = {
              persistent: true,
              contentType: props.contentType ?? 'application/json',
              messageId: props.messageId ?? event.id,
              type: props.type ?? event.type,
              timestamp: props.timestamp,
              expiration: String(delays[attempt]),
              headers: {...props.headers, [ATTEMPT_HEADER]: attempt + 1},
            };
            await channel.publish(RETRY_EXCHANGE, `${opts.service}.retry`, msg.content, options);
            channel.ack(msg);
            return 'retried';
          } catch (publishErr) {
            // Could not hand the message to the retry queue: put it back rather than lose it.
            logger.error({err: String(publishErr)}, 'retry publish failed, requeueing');
            channel.nack(msg, false, true);
            return undefined;
          }
        }
      },
    );
  }
}

export type RunningConsumer = {stop(): Promise<void>; stats(): ConsumerStatsSnapshot};

/** Consume `<service>.events` with manual ack, prefetch 10, on an auto-reconnecting channel. */
export function startConsumer<Tx extends RawTx>(opts: ConsumerOptions<Tx> & {amqp: Amqp; prefetch?: number}): RunningConsumer {
  const queue = opts.queue ?? `${opts.service}.events`;
  const logger = opts.logger ?? noopLogger;
  const stats = opts.stats ?? new ConsumerStats();
  if (Object.keys(opts.handlers).length === 0) {
    // e.g. auth/catalog today: no consumer queue (or nothing to do), so do not consume at all.
    logger.info({queue}, 'no event handlers registered, not consuming');
    return {stop: async () => undefined, stats: () => stats.totals()};
  }
  let handle: ReturnType<typeof createMessageHandler<Tx>>;
  const channel = opts.amqp.connection.createChannel({
    json: false,
    setup: async (ch: import('amqplib').ConfirmChannel) => {
      await ch.prefetch(opts.prefetch ?? DEFAULT_PREFETCH);
      await ch.consume(queue, (msg) => {
        void handle(msg).catch((err) => logger.error({err: String(err)}, 'unexpected consumer error'));
      });
    },
  });
  channel.on('error', (err: unknown) => logger.error({queue, err: String((err as Error)?.message ?? err)}, 'consumer channel error'));
  handle = createMessageHandler({...opts, stats}, channel);
  // handled / duplicate / retried / dead counts per minute (silent while idle)
  const statsTimer = setInterval(() => {
    const s = stats.drain();
    if (s.handled || s.duplicate || s.ignored || s.retried || s.dead) logger.info({queue, ...s, perMinute: true}, 'consumer stats');
  }, STATS_INTERVAL_MS);
  statsTimer.unref();
  return {
    stop: async () => {
      clearInterval(statsTimer);
      await channel.close();
    },
    stats: () => stats.totals(),
  };
}
