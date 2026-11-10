import {NestFactory} from '@nestjs/core';
import type {NestExpressApplication} from '@nestjs/platform-express';
import {AppModule} from './app.module.js';
import type {Config} from './config.js';
import {ApiErrorFilter} from './errors.js';

/** Shared by main.ts and the e2e tests. */
export async function createApp(config: Config): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forConfig(config), {
    abortOnError: false,
    logger: config.NODE_ENV === 'test' ? false : ['info', 'log', 'debug', 'verbose'].includes(config.LOG_LEVEL) ? ['log', 'warn', 'error'] : ['warn', 'error'],
  });
  app.useGlobalFilters(new ApiErrorFilter());
  app.enableShutdownHooks();
  return app;
}
