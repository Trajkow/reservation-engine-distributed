import {Global, Inject, Injectable, Module, type OnApplicationBootstrap, type OnApplicationShutdown} from '@nestjs/common';
import {
  connectAmqp,
  Outbox,
  OutboxRelay,
  startConsumer,
  TenantTx,
  type Amqp,
  type RunningConsumer,
} from '@rd/service-kit';
import {nestKitLogger} from '@rd/service-kit/nest';
import {loadConfig, type Config} from './config.js';
import {PrismaService} from './prisma.js';
import type {Tx} from './types.js';
import {ReservationRepository} from './infrastructure/reservation.repository.js';
import {PaymentSaga} from './saga.js';

export const CONFIG = Symbol('CONFIG');
export const AMQP = Symbol('AMQP');
export const SCHEMA = 'reservation';

/** Starts the outbox relay and the payment-event consumer after boot, stops them on shutdown. */
@Injectable()
export class MessagingLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  private relay?: OutboxRelay;
  private consumer?: RunningConsumer;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(AMQP) private readonly amqp: Amqp,
    private readonly prisma: PrismaService,
    private readonly saga: PaymentSaga,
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
    // Queue `reservation.events` is bound to payment.succeeded and payment.failed only (README: events).
    this.consumer = startConsumer({
      amqp: this.amqp,
      service: this.config.SERVICE_NAME,
      schema: SCHEMA,
      prisma: this.prisma,
      logger: nestKitLogger('Consumer'),
      handlers: this.saga.handlers(),
    });
  }

  async onApplicationShutdown() {
    await this.relay?.stop();
    await this.consumer?.stop();
    await this.amqp.close();
  }
}

@Global()
@Module({
  providers: [
    {provide: CONFIG, useFactory: loadConfig},
    {provide: AMQP, inject: [CONFIG], useFactory: (config: Config) => connectAmqp(config.RABBITMQ_URL, {name: config.SERVICE_NAME})},
    {provide: TenantTx, inject: [PrismaService], useFactory: (prisma: PrismaService) => new TenantTx<Tx>(prisma)},
    {provide: Outbox, useValue: new Outbox(SCHEMA)},
    ReservationRepository,
    PaymentSaga,
    MessagingLifecycle,
  ],
  exports: [CONFIG, AMQP, TenantTx, Outbox, ReservationRepository],
})
export class MessagingModule {}
