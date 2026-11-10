/**
 * Runs `tick` every `ms` milliseconds, never overlapping itself. `stop()` waits for the tick in flight. A tick that
 * throws is reported to `onError` and the loop keeps going.
 */
export class PollLoop {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = true;

  constructor(
    private readonly ms: number,
    private readonly tick: () => Promise<unknown>,
    private readonly onError: (err: unknown) => void,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      this.running = this.tick()
        .then(() => undefined)
        .catch((err) => this.onError(err))
        .finally(() => {
          this.running = undefined;
          if (!this.stopped) this.schedule();
        });
    }, this.ms);
    this.timer.unref();
  }
}

/** `pg_try_advisory_xact_lock` inside the caller's transaction: released on commit, rollback or crash. */
export async function tryAdvisoryLock(
  tx: {$queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>},
  key: number,
): Promise<boolean> {
  const [r] = await tx.$queryRaw<{locked: boolean}[]>`SELECT pg_try_advisory_xact_lock(${key}::bigint) AS locked`;
  return r.locked;
}

/** Advisory lock keys of the workers (reservation's sweeper uses 7301001 / 7301002 in its own database). */
export const CHECKOUT_LOCK_KEY = 7_302_001;
export const REFUND_LOCK_KEY = 7_302_002;
