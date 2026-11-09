import {Inject, Injectable} from '@nestjs/common';
import {createLogger, type EventHandlers, type KitLogger} from '@rd/service-kit';
import type {Config} from '../config.js';
import type {Tx} from '../prisma.js';
import {CONFIG} from '../tokens.js';
import {
  composeCancelled,
  composeConfirmed,
  composeExpired,
  composeHeld,
  composeOnboarded,
  composePaymentRefunded,
  composePaymentSucceeded,
  type NotificationDraft,
} from './compose.js';

@Injectable()
export class NotificationsService {
  readonly log: KitLogger;

  constructor(@Inject(CONFIG) config: Config) {
    this.log = createLogger({service: config.SERVICE_NAME, level: config.LOG_LEVEL});
  }

  /** "Sends" the notification: a row (inside the consumer's dedupe transaction) and a structured log line. */
  async send(draft: NotificationDraft, tx: Tx): Promise<void> {
    await tx.notification.create({
      data: {
        type: draft.type,
        reservationId: draft.reservationId ?? null,
        providerId: draft.providerId ?? null,
        recipientHint: draft.recipientHint,
        body: draft.body,
      },
    });
    // correlationId / requestId come from the context the consumer sets (pino mixin).
    this.log.info(
      {notification: draft.type, reservationId: draft.reservationId, recipient: draft.recipientHint},
      `notification sent: ${draft.body}`,
    );
  }

  /** Every other event type (payment.failed, payment.refund_requested, unknown) is acked and ignored by the consumer. */
  handlers(): EventHandlers<Tx> {
    return {
      'reservation.held': (e, tx) => this.send(composeHeld(e), tx),
      'reservation.confirmed': (e, tx) => this.send(composeConfirmed(e), tx),
      'reservation.expired': (e, tx) => this.send(composeExpired(e), tx),
      'reservation.cancelled': (e, tx) => this.send(composeCancelled(e), tx),
      'payment.succeeded': (e, tx) => this.send(composePaymentSucceeded(e), tx),
      'payment.refunded': (e, tx) => this.send(composePaymentRefunded(e), tx),
      'account.onboarded': (e, tx) => this.send(composeOnboarded(e), tx),
    };
  }
}
