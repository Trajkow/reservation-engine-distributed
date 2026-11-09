import {Inject, Injectable, Logger} from '@nestjs/common';
import {Cron, CronExpression} from '@nestjs/schedule';
import {Outbox} from '@rd/service-kit';
import {CONFIG} from './messaging.js';
import type {Config} from './config.js';
import {expiredEvent} from './events.js';
import {PrismaService} from './prisma.js';
import {randomUUID} from 'node:crypto';

/**
 * Expires stale PENDING holds (one `reservation.expired` outbox event per row, in the same transaction) and completes
 * finished bookings. Each step is one atomic UPDATE inside a SECURITY DEFINER function, so running on several
 * instances is safe; the state triggers still validate rows. (Replicas + advisory lock: D7a.)
 */
@Injectable()
export class ReservationSweeper {
  private readonly logger = new Logger(ReservationSweeper.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: Outbox,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async scheduledSweep(): Promise<void> {
    if (!this.config.SWEEPER_ENABLED) return;
    try {
      const {expired, completed} = await this.sweep();
      if (expired || completed) this.logger.log(`expired ${expired} holds, completed ${completed} reservations`);
    } catch (err) {
      this.logger.error(`sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Daily purge of old idempotency keys (the app role cannot DELETE; the SECURITY DEFINER function can). */
  @Cron('0 3 * * *')
  async scheduledPurge(): Promise<void> {
    if (!this.config.SWEEPER_ENABLED) return;
    try {
      const purged = await this.purgeIdempotencyKeys();
      if (purged) this.logger.log(`purged ${purged} idempotency keys`);
    } catch (err) {
      this.logger.error(`idempotency purge failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async purgeIdempotencyKeys(days = this.config.IDEMPOTENCY_RETENTION_DAYS): Promise<number> {
    const [r] = await this.prisma.$queryRaw<{n: number}[]>`
      SELECT reservation.purge_idempotency_keys(make_interval(days => ${days}::int)) AS n`;
    return Number(r.n);
  }

  async sweep(): Promise<{expired: number; completed: number}> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{id: string; provider_id: string}[]>`
        SELECT id, provider_id FROM reservation.expire_due_holds()`;
      for (const r of rows) {
        // no request context in a cron: every expiry starts its own trace
        await this.outbox.add(tx, expiredEvent({id: r.id, providerId: r.provider_id}, {correlationId: randomUUID()}));
      }
      const [c] = await tx.$queryRaw<{n: number}[]>`SELECT reservation.complete_finished_reservations() AS n`;
      return {expired: rows.length, completed: Number(c.n)};
    });
  }
}
