export type CancellationCheck = {startAt: Date; now: Date; cutoffMinutes: number};

/** Consumers may cancel only if the time left to start is strictly more than the cutoff. */
export function canConsumerCancel({startAt, now, cutoffMinutes}: CancellationCheck): boolean {
  return startAt.getTime() - now.getTime() > cutoffMinutes * 60_000;
}

/** Providers (and admins) may cancel any non-terminal reservation, regardless of the cutoff. */
export function canProviderCancel(terminal: boolean): boolean {
  return !terminal;
}
