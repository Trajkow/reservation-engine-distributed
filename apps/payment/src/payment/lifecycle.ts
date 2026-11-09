import {Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown} from '@nestjs/common';
import {nestKitLogger} from '@rd/service-kit/nest';
import {OutboxRelay, startConsumer, type Amqp, type RunningConsumer} from '@rd/service-kit';
import type {Config} from '../config.js';
import {SCHEMA} from '../messaging.js';
import {PrismaService, type Tx} from '../prisma.js';
import {AMQP, CONFIG} from '../tokens.js';
import {PaymentService} from './payment.service.js';

/** Starts the outbox relay and the consumer after boot, stops them (waiting for the batch in flight) on shutdown. */
@Injectable()
export class MessagingLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  private relay?: OutboxRelay;
  private consumer?: RunningConsumer;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(AMQP) private readonly amqp: Amqp,
    private readonly prisma: PrismaService,
    private readonly payments: PaymentService,
  ) {}

  onApplicationBootstrap() {
    this.relay = new OutboxRelay({
      prisma: this.prisma,
      schema: SCHEMA,
      publisher: this.amqp.publisher,
      pollMs: this.config.OUTBOX_POLL_MS,
      logger: nestKitLogger('OutboxRelay'),
    });
    this.relay.start();
    // Queue `payment.events` is bound to reservation.held / expired / cancelled and payment.refund_requested only;
    // every handler runs in the idempotent-consumer transaction (TenantTx with the envelope's providerId).
    this.consumer = startConsumer<Tx>({
      amqp: this.amqp,
      service: this.config.SERVICE_NAME,
      schema: SCHEMA,
      prisma: this.prisma,
      logger: nestKitLogger('Consumer'),
      handlers: {
        'reservation.held': (event, tx) => this.payments.onHeld(event, tx),
        'reservation.expired': (event, tx) =>
          this.payments.onClosed(event.payload.reservationId, event.payload.providerId, 'EXPIRED', tx, ctxOf(event)),
        'reservation.cancelled': (event, tx) =>
          this.payments.onClosed(event.payload.reservationId, event.payload.providerId, 'CANCELLED', tx, ctxOf(event)),
        'payment.refund_requested': (event, tx) => this.payments.onRefundRequested(event, tx),
      },
    });
  }

  async onApplicationShutdown() {
    await this.relay?.stop();
    await this.consumer?.stop();
    await this.amqp.close();
  }
}

const ctxOf = (event: {correlationId: string; tenantId: string}) => ({correlationId: event.correlationId, tenantId: event.tenantId});
