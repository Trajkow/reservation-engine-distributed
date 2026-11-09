import {Module} from '@nestjs/common';
import {brokerCheck, dbCheck, HealthModule} from '@rd/service-kit/nest';
import type {Amqp} from '@rd/service-kit';
import {AMQP, MessagingModule} from './messaging.js';
import {PrismaModule, PrismaService} from './prisma.js';
import {DirectoryGrpcController, ProviderManagementGrpcController} from './providers/controllers.js';
import {DirectoryService} from './providers/directory.service.js';
import {ExceptionsService} from './providers/exceptions.service.js';
import {ProviderCatalogService} from './providers/provider-catalog.service.js';
import {ProviderServicesService} from './providers/provider-services.service.js';
import {ProviderSettingsService} from './providers/provider-settings.service.js';
import {ScheduleService} from './providers/schedule.service.js';

@Module({
  imports: [
    PrismaModule,
    MessagingModule,
    HealthModule.forRootAsync({
      imports: [PrismaModule, MessagingModule],
      inject: [PrismaService, AMQP],
      useFactory: (prisma: PrismaService, amqp: Amqp) => ({
        service: process.env.SERVICE_NAME ?? 'catalog',
        checks: [dbCheck(prisma), brokerCheck(amqp)],
      }),
    }),
  ],
  controllers: [DirectoryGrpcController, ProviderManagementGrpcController],
  providers: [
    DirectoryService,
    ExceptionsService,
    ProviderCatalogService,
    ProviderServicesService,
    ProviderSettingsService,
    ScheduleService,
  ],
})
export class AppModule {}
