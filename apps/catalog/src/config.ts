import {amqpEnv, baseEnv, dbEnv, grpcEnv, httpEnv, loadEnv} from '@rd/service-kit';
import {z} from 'zod';

// Add the service's own variables here (zod). Everything is validated at boot; the app refuses to start otherwise.
const schema = z.object({
  ...baseEnv,
  ...httpEnv,
  ...grpcEnv,
  ...dbEnv,
  ...amqpEnv,
});

export type Config = z.infer<typeof schema>;

export const loadConfig = (): Config => loadEnv(schema);
