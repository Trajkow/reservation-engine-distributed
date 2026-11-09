import {Module} from '@nestjs/common';
import {ScheduleModule} from '@nestjs/schedule';
import {brokerCheck, dbCheck, HealthModule, outboxDetail} from '@rd/service-kit/nest';
import type {Amqp} from '@rd/service-kit';
import {CatalogGateway} from './catalog.js';
import {IdempotencyRepository} from './infrastructure/idempotency.repository.js';
import {AMQP, MessagingModule} from './messaging.js';
import {PrismaModule, PrismaService} from './prisma.js';
import {ReservationGrpcController} from './reservation.controller.js';
import {ReservationsService} from './reservations.service.js';
import {ReservationSweeper} from './sweeper.js';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    PrismaModule,
    MessagingModule,
    HealthModule.forRootAsync({
      imports: [PrismaModule, MessagingModule],
      inject: [PrismaService, AMQP],
      useFactory: (prisma: PrismaService, amqp: Amqp) => ({
        service: process.env.SERVICE_NAME ?? 'reservation',
        checks: [dbCheck(prisma), brokerCheck(amqp)],
        details: [outboxDetail(prisma, 'reservation')],
      }),
    }),
  ],
  controllers: [ReservationGrpcController],
  providers: [CatalogGateway, IdempotencyRepository, ReservationsService, ReservationSweeper],
})
export class AppModule {}
