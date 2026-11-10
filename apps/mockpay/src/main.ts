import 'reflect-metadata';
import {Logger} from '@nestjs/common';
import {createApp} from './bootstrap.js';
import {loadConfig} from './config.js';

async function bootstrap() {
  const config = loadConfig(); // fails fast with ONE error listing every bad variable
  const app = await createApp(config);
  await app.listen(config.HTTP_PORT, '0.0.0.0');
  new Logger('mockpay').log(`started on :${config.HTTP_PORT}, webhooks -> ${config.MOCKPAY_WEBHOOK_URL}`);
}

bootstrap().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
