import {Module} from '@nestjs/common';
import type {catalog} from '@rd/proto';
import {createGrpcClient} from '@rd/service-kit';
import type {Config} from '../config.js';
import {CONFIG} from '../messaging.js';
import {AccountsGrpcController} from './accounts.grpc.js';
import {AccountsService, CATALOG_CLIENT} from './accounts.service.js';

@Module({
  controllers: [AccountsGrpcController],
  providers: [
    AccountsService,
    {
      provide: CATALOG_CLIENT,
      inject: [CONFIG],
      useFactory: (config: Config) => createGrpcClient<catalog.CatalogServiceClient>('catalog', config.CATALOG_GRPC_URL),
    },
  ],
})
export class AccountsModule {}
