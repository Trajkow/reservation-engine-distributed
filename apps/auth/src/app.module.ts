import {Module} from '@nestjs/common';
import {brokerCheck, dbCheck, HealthModule} from '@rd/service-kit/nest';
import type {Amqp} from '@rd/service-kit';
import {AccountsModule} from './accounts/accounts.module.js';
import {AuthModule} from './auth/auth.module.js';
import {AMQP, MessagingModule} from './messaging.js';
import {PrismaModule, PrismaService} from './prisma.js';

@Module({
  imports: [
    PrismaModule,
    MessagingModule,
    AuthModule,
    AccountsModule,
    HealthModule.forRootAsync({
      imports: [PrismaModule, MessagingModule],
      inject: [PrismaService, AMQP],
      useFactory: (prisma: PrismaService, amqp: Amqp) => ({
        service: process.env.SERVICE_NAME ?? 'auth',
        checks: [dbCheck(prisma), brokerCheck(amqp)],
      }),
    }),
  ],
})
export class AppModule {}
