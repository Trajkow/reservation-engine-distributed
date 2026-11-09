import 'reflect-metadata';
import {NestFactory} from '@nestjs/core';
import type {NestExpressApplication} from '@nestjs/platform-express';
import {createServiceLogging} from '@rd/service-kit';
import {AppModule} from './app.module.js';
import {CONFIG, type Config, loadConfig} from './config.js';
import {configureApp} from './configure-app.js';

async function bootstrap() {
  const config = loadConfig(); // fails fast with ONE error listing every bad variable
  const logging = createServiceLogging({service: config.SERVICE_NAME, level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV});
  // bodyParser: false, the auth proxy streams raw requests; configureApp adds the JSON parser after it.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    logger: logging.nest,
    bufferLogs: true,
  });
  app.useLogger(logging.nest);
  app.enableShutdownHooks();
  configureApp(app, app.get<Config>(CONFIG));
  await app.listen(config.HTTP_PORT, '0.0.0.0');
  logging.pino.info({http: config.HTTP_PORT}, 'gateway started');
}

bootstrap().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
