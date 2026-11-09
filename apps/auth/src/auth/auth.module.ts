import {Global, Module} from '@nestjs/common';
import {CONFIG} from '../messaging.js';
import type {Config} from '../config.js';
import {PrismaService} from '../prisma.js';
import {BETTER_AUTH, createAuth} from './better-auth.js';

/** Provides the Better Auth instance, sharing the application's PrismaClient (auth_app role). */
@Global()
@Module({
  providers: [
    {provide: BETTER_AUTH, inject: [PrismaService, CONFIG], useFactory: (prisma: PrismaService, config: Config) => createAuth(prisma, config)},
  ],
  exports: [BETTER_AUTH],
})
export class AuthModule {}
