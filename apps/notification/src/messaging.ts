import {Global, Module} from '@nestjs/common';
import {connectAmqp} from '@rd/service-kit';
import {loadConfig, type Config} from './config.js';
import {AMQP, CONFIG} from './tokens.js';

export {AMQP, CONFIG};
export const SCHEMA = 'notification';

/** Shared providers: config and the broker connection. This service publishes nothing, so there is no outbox. */
@Global()
@Module({
  providers: [
    {provide: CONFIG, useFactory: loadConfig},
    {provide: AMQP, inject: [CONFIG], useFactory: (config: Config) => connectAmqp(config.RABBITMQ_URL, {name: config.SERVICE_NAME})},
  ],
  exports: [CONFIG, AMQP],
})
export class MessagingModule {}
