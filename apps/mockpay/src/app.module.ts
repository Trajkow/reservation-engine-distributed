import {Module, type DynamicModule} from '@nestjs/common';
import {CONFIG, type Config} from './config.js';
import {DemoController, PagesController, ProviderController} from './controllers.js';
import {DeliveryService} from './delivery.service.js';
import {ApiKeyGuard} from './errors.js';
import {ProviderService} from './provider.service.js';

@Module({})
export class AppModule {
  static forConfig(config: Config): DynamicModule {
    return {
      module: AppModule,
      controllers: [ProviderController, DemoController, PagesController],
      providers: [{provide: CONFIG, useValue: config}, DeliveryService, ProviderService, ApiKeyGuard],
    };
  }
}
