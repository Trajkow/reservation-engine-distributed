import {Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown} from '@nestjs/common';
import {startConsumer, type Amqp, type RunningConsumer} from '@rd/service-kit';
import type {Config} from '../config.js';
import {SCHEMA} from '../messaging.js';
import {PrismaService, type Tx} from '../prisma.js';
import {AMQP, CONFIG} from '../tokens.js';
import {NotificationsService} from './notifications.service.js';

/** Starts the consumer of `notification.events` (bound to `#`) after boot, stops it on shutdown. */
@Injectable()
export class MessagingLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  private consumer?: RunningConsumer;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(AMQP) private readonly amqp: Amqp,
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    this.consumer = startConsumer<Tx>({
      amqp: this.amqp,
      service: this.config.SERVICE_NAME,
      schema: SCHEMA,
      prisma: this.prisma,
      handlers: this.notifications.handlers(),
      logger: this.notifications.log,
    });
  }

  async onApplicationShutdown() {
    await this.consumer?.stop();
    await this.amqp.close();
  }
}
