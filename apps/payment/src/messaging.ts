import {Global, Module} from '@nestjs/common';
import {connectAmqp, Outbox, TenantTx} from '@rd/service-kit';
import {loadConfig, type Config} from './config.js';
import {PrismaService, type Tx} from './prisma.js';
import {AMQP, CONFIG} from './tokens.js';

export {AMQP, CONFIG};
export const SCHEMA = 'payment';

/** Shared providers: config, broker connection, `TenantTx`, `Outbox`. */
@Global()
@Module({
  providers: [
    {provide: CONFIG, useFactory: loadConfig},
    {provide: AMQP, inject: [CONFIG], useFactory: (config: Config) => connectAmqp(config.RABBITMQ_URL, {name: config.SERVICE_NAME})},
    {provide: TenantTx, inject: [PrismaService], useFactory: (prisma: PrismaService) => new TenantTx<Tx>(prisma)},
    {provide: Outbox, useValue: new Outbox(SCHEMA)},
  ],
  exports: [CONFIG, AMQP, TenantTx, Outbox],
})
export class MessagingModule {}
