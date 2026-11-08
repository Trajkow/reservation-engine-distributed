import {z, type ZodType} from 'zod';

export class EnvError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'EnvError';
  }
}

const emptyToUndefined = (v: unknown) => (v === '' ? undefined : v);

/** Optional string env var: unset or empty -> undefined. */
export const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

export const booleanFromString = z.preprocess(
  (v) => (typeof v === 'string' ? ['true', '1', 'yes'].includes(v.toLowerCase()) : v),
  z.boolean(),
);

/** Common pieces; spread into the service's own `z.object({...})`. */
export const baseEnv = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
};

export const httpEnv = {
  HTTP_PORT: z.coerce.number().int().min(1).max(65535),
};

export const grpcEnv = {
  GRPC_PORT: z.coerce.number().int().min(1).max(65535),
};

/** `DATABASE_URL` is the runtime (`<svc>_app`) role; `MIGRATE_DATABASE_URL` the owner role, migrations only. */
export const dbEnv = {
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// URL'),
  MIGRATE_DATABASE_URL: optionalString,
};

export const amqpEnv = {
  RABBITMQ_URL: z.string().regex(/^amqps?:\/\//, 'must be an amqp:// URL'),
  OUTBOX_POLL_MS: z.coerce.number().int().min(50).default(1000),
};

/** The user part of a postgres URL (`postgresql://user:pw@host/db`). */
export function dbUser(url: string): string | undefined {
  try {
    return decodeURIComponent(new URL(url).username) || undefined;
  } catch {
    return undefined;
  }
}

/** Refuse a privileged role as the runtime user in production. */
export function assertRuntimeDbRole(databaseUrl: string): void {
  const user = dbUser(databaseUrl);
  if (user === 'postgres' || user?.endsWith('_owner')) {
    throw new EnvError([`DATABASE_URL must use the restricted runtime role (<svc>_app), not "${user}", in production`]);
  }
}

/**
 * Parse `env` with a zod object schema or throw ONE `EnvError` listing every problem.
 * In production, `DATABASE_URL` (if the schema has it) must not be the owner or `postgres` role.
 */
export function loadEnv<S extends ZodType>(schema: S, env: Record<string, string | undefined> = process.env): z.infer<S> {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new EnvError(result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  const parsed = result.data as Record<string, unknown>;
  if (parsed.NODE_ENV === 'production' && typeof parsed.DATABASE_URL === 'string') {
    assertRuntimeDbRole(parsed.DATABASE_URL);
  }
  return result.data;
}
