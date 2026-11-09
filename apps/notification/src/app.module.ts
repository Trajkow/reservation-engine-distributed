import {Module} from '@nestjs/common';
import {brokerCheck, dbCheck, HealthModule} from '@rd/service-kit/nest';
import type {Amqp} from '@rd/service-kit';
import {AMQP, MessagingModule} from './messaging.js';
import {NotificationsModule} from './notifications/notifications.module.js';
import {PrismaModule, PrismaService} from './prisma.js';

@Module({
  imports: [
    PrismaModule,
    MessagingModule,
    NotificationsModule,
    HealthModule.forRootAsync({
      imports: [PrismaModule, MessagingModule],
      inject: [PrismaService, AMQP],
      useFactory: (prisma: PrismaService, amqp: Amqp) => ({
        service: process.env.SERVICE_NAME ?? 'notification',
        checks: [dbCheck(prisma), brokerCheck(amqp)],
      }),
    }),
  ],
})
export class AppModule {}
