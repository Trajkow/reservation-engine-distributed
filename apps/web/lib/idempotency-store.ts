import { create } from "zustand";

type State = { keys: Record<string, string> };

const useStore = create<State>(() => ({ keys: {} }));

/**
 * One `Idempotency-Key` per user action. The scope names the logical request (e.g. `book:<slug>:<ids>:<startAt>`),
 * so retrying the same submission (network error, double click) reuses the key, while a different selection gets a
 * new one. Call `clearIdempotencyKey` once the action succeeded.
 */
export function idempotencyKeyFor(scope: string): string {
  const existing = useStore.getState().keys[scope];
  if (existing) return existing;
  const key = crypto.randomUUID();
  useStore.setState((s) => ({ keys: { ...s.keys, [scope]: key } }));
  return key;
}

export function clearIdempotencyKey(scope: string): void {
  useStore.setState((s) => {
    const keys = { ...s.keys };
    delete keys[scope];
    return { keys };
  });
}
