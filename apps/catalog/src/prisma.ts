import {Global, Injectable, Module, type OnModuleDestroy, type OnModuleInit} from '@nestjs/common';
import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from './generated/prisma/client.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    super({adapter: new PrismaPg({connectionString: process.env.DATABASE_URL})});
  }
  async onModuleInit() {
    await this.$connect();
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
}

/** The interactive-transaction client handed to `TenantTx.run` callbacks. */
export type Tx = Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>;

@Global()
@Module({providers: [PrismaService], exports: [PrismaService]})
export class PrismaModule {}
