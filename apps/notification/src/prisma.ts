import {Global, Injectable, Module, type OnModuleDestroy, type OnModuleInit} from '@nestjs/common';
import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient, type Prisma} from './generated/prisma/client.js';

export type Tx = Prisma.TransactionClient;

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

@Global()
@Module({providers: [PrismaService], exports: [PrismaService]})
export class PrismaModule {}
