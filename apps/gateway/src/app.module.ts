import {Module} from '@nestjs/common';
import {APP_FILTER, APP_GUARD} from '@nestjs/core';
import {ThrottlerModule} from '@nestjs/throttler';
import {AccountsController} from './accounts.controller.js';
import {SessionGuard} from './auth/session.guard.js';
import {SessionService} from './auth/session.service.js';
import {Clients} from './clients.js';
import {CONFIG, type Config, loadConfig} from './config.js';
import {GatewayExceptionFilter} from './errors.js';
import {HealthController} from './health.controller.js';
import {ProviderLookup} from './provider-lookup.js';
import {ProviderManagementController} from './provider-management.controller.js';
import {ProvidersController} from './providers.controller.js';
import {AppThrottlerGuard, configureRateLimits, throttlerOptions} from './rate-limit.js';
import {ReservationsController} from './reservations.controller.js';

@Module({
  imports: [ThrottlerModule.forRoot(throttlerOptions)],
  controllers: [
    HealthController,
    AccountsController,
    ProviderManagementController,
    ProvidersController,
    ReservationsController,
  ],
  providers: [
    {
      provide: CONFIG,
      useFactory: (): Config => {
        const config = loadConfig();
        configureRateLimits(config);
        return config;
      },
    },
    Clients,
    SessionService,
    ProviderLookup,
    // Order matters: the session guard resolves the actor that the throttler tracks.
    {provide: APP_GUARD, useClass: SessionGuard},
    {provide: APP_GUARD, useClass: AppThrottlerGuard},
    {provide: APP_FILTER, useClass: GatewayExceptionFilter},
  ],
})
export class AppModule {}
