import {Global, Inject, Injectable, Module, type OnApplicationBootstrap, type OnApplicationShutdown} from '@nestjs/common';
import {connectAmqp, Outbox, OutboxRelay, type Amqp} from '@rd/service-kit';
import {loadConfig, type Config} from './config.js';
import {PrismaService} from './prisma.js';

export const CONFIG = Symbol('CONFIG');
export const AMQP = Symbol('AMQP');
export const SCHEMA = 'auth';

/** Starts the outbox relay after boot (auth publishes `account.onboarded`, consumes nothing). */
@Injectable()
export class MessagingLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  private relay?: OutboxRelay;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(AMQP) private readonly amqp: Amqp,
    private readonly prisma: PrismaService,
  ) {}

  onApplicationBootstrap() {
    this.relay = new OutboxRelay({
      prisma: this.prisma,
      schema: SCHEMA,
      publisher: this.amqp.publisher,
      pollMs: this.config.OUTBOX_POLL_MS,
    });
    this.relay.start();
  }

  async onApplicationShutdown() {
    await this.relay?.stop();
    await this.amqp.close();
  }
}

@Global()
@Module({
  providers: [
    {provide: CONFIG, useFactory: loadConfig},
    {provide: AMQP, inject: [CONFIG], useFactory: (config: Config) => connectAmqp(config.RABBITMQ_URL, {name: config.SERVICE_NAME})},
    {provide: Outbox, useValue: new Outbox(SCHEMA)},
    MessagingLifecycle,
  ],
  exports: [CONFIG, AMQP, Outbox],
})
export class MessagingModule {}
