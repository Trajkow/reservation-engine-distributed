import {Controller, Get, Res} from '@nestjs/common';
import {SkipThrottle} from '@nestjs/throttler';
import type {Response} from 'express';
import {Public} from './auth/actor.js';
import {Clients, type ServiceName} from './clients.js';

@Controller('health')
@Public()
@SkipThrottle()
export class HealthController {
  constructor(private readonly clients: Clients) {}

  /** Cheap: the gateway itself only. */
  @Get()
  health() {
    return {status: 'ok'};
  }

  /** gRPC `Health/Check` of all four services; 503 if any is down. */
  @Get('ready')
  async ready(@Res({passthrough: true}) res: Response) {
    const names: ServiceName[] = ['auth', 'catalog', 'reservation', 'payment'];
    const checks: Record<string, string> = {};
    await Promise.all(
      names.map(async (n) => {
        try {
          checks[n] = (await this.clients.healthOf(n)) ? 'up' : 'down: not serving';
        } catch (err) {
          checks[n] = `down: ${(err as Error).message}`;
        }
      }),
    );
    const ok = names.every((n) => checks[n] === 'up');
    if (!ok) res.status(503);
    return {status: ok ? 'ok' : 'error', checks};
  }
}
