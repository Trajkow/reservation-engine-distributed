import {amqpEnv, baseEnv, booleanFromString, dbEnv, grpcEnv, httpEnv, loadEnv} from '@rd/service-kit';
import {z} from 'zod';

const schema = z.object({
  ...baseEnv,
  ...httpEnv,
  ...grpcEnv,
  ...dbEnv,
  ...amqpEnv,
  CATALOG_GRPC_URL: z.string().min(1),
  SWEEPER_ENABLED: booleanFromString.default(true),
  IDEMPOTENCY_RETENTION_DAYS: z.coerce.number().int().min(1).default(7),
});

export type Config = z.infer<typeof schema>;

export const loadConfig = (): Config => loadEnv(schema);
