import 'reflect-metadata';
import {NestFactory} from '@nestjs/core';
import {NestExpressApplication} from '@nestjs/platform-express';
import {grpcServerOptions} from '@rd/proto';
import {createServiceLogging} from '@rd/service-kit';
import {httpContextMiddleware} from '@rd/service-kit/nest';
import {AppModule} from './app.module.js';
import {loadConfig} from './config.js';
import {mountBetterAuth} from './auth/http.js';

async function bootstrap() {
  const config = loadConfig(); // fails fast with ONE error listing every bad variable
  const logging = createServiceLogging({service: config.SERVICE_NAME, level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV});

  // bodyParser: false -> Better Auth reads its own request body (capped by authBodyLimit); the rest of the HTTP surface is GET /health.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: logging.nest,
    bufferLogs: true,
    bodyParser: false,
  });
  app.useLogger(logging.nest);
  app.use(httpContextMiddleware);
  mountBetterAuth(app);
  app.enableShutdownHooks(); // SIGTERM: stop relay, close the broker and the DB pool

  app.connectMicroservice(grpcServerOptions('auth', `0.0.0.0:${config.GRPC_PORT}`), {inheritAppConfig: true});

  await app.startAllMicroservices();
  await app.listen(config.HTTP_PORT, '0.0.0.0');
  logging.pino.info({http: config.HTTP_PORT, grpc: config.GRPC_PORT}, 'service started');
}

bootstrap().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
