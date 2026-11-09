import {createHash} from 'node:crypto';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

/** sha256 over canonical JSON (sorted keys) of route params + body, so equal requests hash equally. */
export function requestHash(input: {params: Record<string, unknown>; body: unknown}): string {
  return createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex');
}
