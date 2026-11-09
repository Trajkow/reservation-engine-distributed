import {amqpEnv, baseEnv, dbEnv, grpcEnv, httpEnv, loadEnv, optionalString} from '@rd/service-kit';
import {z} from 'zod';

const schema = z.object({
  ...baseEnv,
  ...httpEnv,
  ...grpcEnv,
  ...dbEnv,
  ...amqpEnv,
  CATALOG_GRPC_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** The PUBLIC origin the browser sees (web -> gateway -> auth), e.g. http://localhost:3001. */
  BETTER_AUTH_URL: z.url(),
  /** Comma separated list of allowed browser origins (Better Auth `trustedOrigins`). */
  FRONTEND_ORIGIN: z.string().min(1).default('http://localhost:3001'),
  /** Express `trust proxy`: unset/false, `true`, a hop count, or an address/CIDR list. */
  TRUST_PROXY: optionalString,
  /** Proxy addresses/CIDRs Better Auth skips when walking `X-Forwarded-For` (comma separated). */
  TRUSTED_PROXIES: optionalString,
  AUTH_RATE_LIMIT_ENABLED: z.enum(['true', 'false']).default('true'),
  AUTH_RATE_LIMIT_SIGN_IN_PER_MIN: z.coerce.number().int().min(1).default(5),
  AUTH_RATE_LIMIT_SIGN_UP_PER_HOUR: z.coerce.number().int().min(1).default(10),
});

export type Config = z.infer<typeof schema>;

export const loadConfig = (): Config => loadEnv(schema);

export const splitList = (raw: string | undefined): string[] =>
  (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
