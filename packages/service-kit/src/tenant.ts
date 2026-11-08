import type {RawTx, TxOptions, TxRunner} from './db.js';
import {isTransientTxError} from './errors.js';

export type TenantTxOptions = TxOptions & {
  /** Extra attempts after a deadlock/serialization abort (default 2). `fn` must only do work through `tx`. */
  retries?: number;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The only way to touch tenant-owned (RLS-protected) tables. Port of the monolith's `TenantTx`.
 * Sets `app.provider_id` transaction-locally (so it can't leak across pooled connections).
 *
 * Wire it in a Nest module: `{provide: TenantTx, useFactory: (prisma: PrismaService) => new TenantTx(prisma), inject: [PrismaService]}`.
 */
export class TenantTx<Tx extends RawTx = RawTx> {
  constructor(private readonly prisma: TxRunner<Tx>) {}

  async run<T>(providerId: string, fn: (tx: Tx) => Promise<T>, opts: TenantTxOptions = {}): Promise<T> {
    if (!providerId) {
      throw new Error('TenantTx.run requires a providerId');
    }
    const {retries = 2, ...txOptions} = opts;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SELECT set_config('app.provider_id', $1, true)`, providerId);
          return fn(tx);
        }, txOptions);
      } catch (err) {
        // Concurrent writers can make Postgres abort one transaction (e.g. a deadlock between overlapping inserts
        // on an exclusion constraint). The whole transaction rolled back, so re-running it is safe, and the retry
        // then sees the winner's committed data and fails with a proper domain error.
        if (attempt >= retries || !isTransientTxError(err)) throw err;
        await sleep(10 * 2 ** attempt + Math.random() * 20);
      }
    }
  }
}
