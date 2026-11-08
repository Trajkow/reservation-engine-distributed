import amqp, {type AmqpConnectionManager, type ChannelWrapper} from 'amqp-connection-manager';
import type {Options} from 'amqplib';

/** amqplib publish options plus amqp-connection-manager's `timeout` (ms to wait while disconnected). */
export type PublishOpts = Options.Publish & {timeout?: number};
import {noopLogger, type KitLogger} from './db.js';

export const EVENTS_EXCHANGE = 'reservation.events';
export const RETRY_EXCHANGE = 'reservation.events.retry';

/** The one thing the outbox relay needs from a broker channel: publish and wait for the broker's confirm. */
export interface ConfirmPublisher {
  publish(exchange: string, routingKey: string, content: Buffer, options?: PublishOpts): Promise<unknown>;
}

export type Amqp = {
  connection: AmqpConnectionManager;
  /** Confirm channel (publisher confirms): `publish` resolves only after the broker acked, rejects on nack/close. */
  publisher: ChannelWrapper;
  isConnected(): boolean;
  close(): Promise<void>;
};

/**
 * Reconnecting AMQP connection (amqp-connection-manager) plus a confirm channel for publishing.
 * Queues/exchanges are NOT declared here: the topology comes from `infra/rabbitmq/definitions.json`.
 */
export function connectAmqp(url: string, opts: {logger?: KitLogger; name?: string} = {}): Amqp {
  const logger = opts.logger ?? noopLogger;
  const connection = amqp.connect([url], {
    heartbeatIntervalInSeconds: 10,
    connectionOptions: {clientProperties: {connection_name: opts.name ?? 'service-kit'}},
  });
  connection.on('connect', () => logger.info({}, 'amqp connected'));
  connection.on('disconnect', ({err}) => logger.warn({err: err?.message}, 'amqp disconnected'));
  connection.on('connectFailed', ({err}) => logger.warn({err: err?.message}, 'amqp connect failed, retrying'));
  const publisher = connection.createChannel({json: false});
  publisher.on('error', (err: unknown) => logger.error({err: String((err as Error)?.message ?? err)}, 'amqp publisher channel error'));
  return {
    connection,
    publisher,
    isConnected: () => connection.isConnected(),
    async close() {
      await publisher.close().catch(() => undefined);
      await connection.close().catch(() => undefined);
    },
  };
}

/** Publish persistent + confirmed. Resolves when the broker has acknowledged the message. */
export function publishConfirm(
  publisher: ConfirmPublisher,
  exchange: string,
  routingKey: string,
  body: unknown,
  options: PublishOpts = {},
): Promise<unknown> {
  const content = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  return publisher.publish(exchange, routingKey, content, {
    persistent: true,
    contentType: 'application/json',
    ...options,
  });
}

const API_TIMEOUT_MS = 5000;

/** Management API helpers used by integration tests (throwaway vhosts). */
export async function mgmt(
  managementUrl: string,
  method: string,
  path: string,
  body?: unknown,
  auth = 'rd:rd',
): Promise<Response> {
  return fetch(`${managementUrl}/api${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(auth).toString('base64')}`,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
}
