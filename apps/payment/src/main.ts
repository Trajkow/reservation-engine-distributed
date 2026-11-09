import 'reflect-metadata';
import {NestFactory} from '@nestjs/core';
import {NestExpressApplication} from '@nestjs/platform-express';
import {grpcServerOptions} from '@rd/proto';
import {createServiceLogging} from '@rd/service-kit';
import {httpContextMiddleware} from '@rd/service-kit/nest';
import {AppModule} from './app.module.js';
import {loadConfig} from './config.js';

async function bootstrap() {
  const config = loadConfig(); // fails fast with ONE error listing every bad variable
  const logging = createServiceLogging({service: config.SERVICE_NAME, level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV});

  // rawBody: the webhook signature is an HMAC over the exact bytes the provider sent.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: logging.nest,
    bufferLogs: true,
    rawBody: true,
  });
  app.useLogger(logging.nest);
  app.use(httpContextMiddleware);
  app.enableShutdownHooks(); // SIGTERM: stop relay + consumer, close the broker and the DB pool

  app.connectMicroservice(grpcServerOptions('payment', `0.0.0.0:${config.GRPC_PORT}`), {inheritAppConfig: true});

  await app.startAllMicroservices();
  await app.listen(config.HTTP_PORT, '0.0.0.0');
  logging.pino.info({http: config.HTTP_PORT, grpc: config.GRPC_PORT}, 'service started');
}

bootstrap().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
