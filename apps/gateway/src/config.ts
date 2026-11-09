import {baseEnv, booleanFromString, httpEnv, loadEnv} from '@rd/service-kit';
import {z} from 'zod';

const grpcUrl = z.string().min(1);

export const configSchema = z.object({
  ...baseEnv,
  HTTP_PORT: httpEnv.HTTP_PORT.default(3000),
  AUTH_GRPC_URL: grpcUrl,
  CATALOG_GRPC_URL: grpcUrl,
  RESERVATION_GRPC_URL: grpcUrl,
  PAYMENT_GRPC_URL: grpcUrl,
  /** Base URL of the auth service's Better Auth HTTP server; `/api/auth/*` is proxied there. */
  AUTH_HTTP_URL: z.string().regex(/^https?:\/\//, 'must be an http(s):// URL'),
  /** Comma-separated browser origins allowed by CORS. */
  FRONTEND_ORIGIN: z.string().default('http://localhost:3001'),
  /** Express `trust proxy`: unset/false = off, `true`, a hop count, or an address/CIDR list. */
  TRUST_PROXY: z.string().optional(),
  RATE_LIMIT_ENABLED: booleanFromString.default(true),
  RATE_LIMIT_DEFAULT_PER_MIN: z.coerce.number().int().min(1).default(120),
  RATE_LIMIT_BOOKING_PER_MIN: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_SENSITIVE_PER_MIN: z.coerce.number().int().min(1).default(5),
  RATE_LIMIT_SLOTS_PER_MIN: z.coerce.number().int().min(1).default(60),
  /** Positive session validations are cached this long (ms); negatives never. */
  SESSION_CACHE_TTL_MS: z.coerce.number().int().min(0).default(30_000),
  /** slug -> provider id cache (slugs never change). */
  SLUG_CACHE_TTL_MS: z.coerce.number().int().min(0).default(60_000),
});

export type Config = z.infer<typeof configSchema>;

export const CONFIG = Symbol('CONFIG');

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return loadEnv(configSchema, {SERVICE_NAME: 'gateway', ...env});
}
