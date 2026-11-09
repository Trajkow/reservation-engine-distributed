import {randomUUID} from 'node:crypto';
import {Inject, Injectable, Logger} from '@nestjs/common';
import {Cron, CronExpression} from '@nestjs/schedule';
import {Outbox} from '@rd/service-kit';
import {CONFIG} from './messaging.js';
import type {Config} from './config.js';
import {expiredEvent} from './events.js';
import {PrismaService} from './prisma.js';

/** Advisory lock keys, one constant per scheduled job: the replica holding a key runs that job, the others skip the tick. */
export const SWEEP_LOCK_KEY = 7_301_001;
export const PURGE_LOCK_KEY = 7_301_002;

export type SweepResult = {expired: number; completed: number};

/**
 * Expires stale PENDING holds (one `reservation.expired` outbox event per row, in the same transaction) and completes
 * finished bookings. Each step is one atomic UPDATE inside a SECURITY DEFINER function, so running on several
 * instances is already correct; on top of that the scheduled jobs take a Postgres advisory lock so that only ONE
 * replica works per tick (the others skip). The lock is `pg_try_advisory_xact_lock` taken inside the job's own
 * transaction: commit, rollback or a crash releases it on that same connection, so a pooled client can never leak it
 * (a session-level `pg_try_advisory_lock` would have to be unlocked on the very same pooled connection).
 */
@Injectable()
export class ReservationSweeper {
  private readonly logger = new Logger(ReservationSweeper.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: Outbox,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Cron entry point. Returns what it did, or `'skipped'` (disabled, failed, or another replica holds the lock). */
  @Cron(CronExpression.EVERY_MINUTE)
  async scheduledSweep(): Promise<SweepResult | 'skipped'> {
    if (!this.config.SWEEPER_ENABLED) return 'skipped';
    try {
      const result = await this.run(SWEEP_LOCK_KEY);
      if (!result) {
        this.logger.debug('sweep skipped: another replica holds the lock');
        return 'skipped';
      }
      if (result.expired || result.completed) {
        this.logger.log(`expired ${result.expired} holds, completed ${result.completed} reservations`);
      }
      return result;
    } catch (err) {
      this.logger.error(`sweep failed: ${err instanceof Error ? err.message : String(err)}`);
      return 'skipped';
    }
  }

  /** Daily purge of old idempotency keys (the app role cannot DELETE; the SECURITY DEFINER function can). */
  @Cron('0 3 * * *')
  async scheduledPurge(): Promise<number | 'skipped'> {
    if (!this.config.SWEEPER_ENABLED) return 'skipped';
    try {
      const purged = await this.purge(this.config.IDEMPOTENCY_RETENTION_DAYS, PURGE_LOCK_KEY);
      if (purged === undefined) {
        this.logger.debug('purge skipped: another replica holds the lock');
        return 'skipped';
      }
      if (purged) this.logger.log(`purged ${purged} idempotency keys`);
      return purged;
    } catch (err) {
      this.logger.error(`idempotency purge failed: ${err instanceof Error ? err.message : String(err)}`);
      return 'skipped';
    }
  }

  /** Runs without the lock (manual use, tests). */
  async purgeIdempotencyKeys(days = this.config.IDEMPOTENCY_RETENTION_DAYS): Promise<number> {
    return (await this.purge(days))!;
  }

  /** Runs without the lock (manual use, tests). */
  async sweep(): Promise<SweepResult> {
    return (await this.run())!;
  }

  private async purge(days: number, lock?: number): Promise<number | undefined> {
    return this.prisma.$transaction(async (tx) => {
      if (lock !== undefined && !(await this.tryLock(tx, lock))) return undefined;
      const [r] = await tx.$queryRaw<{n: number}[]>`
        SELECT reservation.purge_idempotency_keys(make_interval(days => ${days}::int)) AS n`;
      return Number(r.n);
    });
  }

  /** `undefined` when `lock` is given and another replica holds it. */
  private async run(lock?: number): Promise<SweepResult | undefined> {
    return this.prisma.$transaction(async (tx) => {
      if (lock !== undefined && !(await this.tryLock(tx, lock))) return undefined;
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

  private async tryLock(tx: Pick<PrismaService, '$queryRaw'>, key: number): Promise<boolean> {
    const [r] = await tx.$queryRaw<{locked: boolean}[]>`SELECT pg_try_advisory_xact_lock(${key}::bigint) AS locked`;
    return r.locked;
  }
}
