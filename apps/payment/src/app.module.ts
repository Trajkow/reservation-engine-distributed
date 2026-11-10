import {Module} from '@nestjs/common';
import {brokerCheck, dbCheck, HealthModule, outboxDetail} from '@rd/service-kit/nest';
import type {Amqp} from '@rd/service-kit';
import {AMQP, MessagingModule} from './messaging.js';
import {PaymentsModule} from './payment/payments.module.js';
import {PrismaModule, PrismaService} from './prisma.js';
import {ProvidersModule} from './providers/providers.module.js';
import {workerDetails} from './workers/backlog.js';

@Module({
  imports: [
    PrismaModule,
    MessagingModule,
    ProvidersModule,
    PaymentsModule,
    HealthModule.forRootAsync({
      imports: [PrismaModule, MessagingModule],
      inject: [PrismaService, AMQP],
      useFactory: (prisma: PrismaService, amqp: Amqp) => ({
        service: process.env.SERVICE_NAME ?? 'payment',
        checks: [dbCheck(prisma), brokerCheck(amqp)],
        details: [outboxDetail(prisma, 'payment'), ...workerDetails(prisma)],
      }),
    }),
  ],
})
export class AppModule {}
