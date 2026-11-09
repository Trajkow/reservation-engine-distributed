import {amqpEnv, baseEnv, dbEnv, httpEnv, loadEnv} from '@rd/service-kit';
import {z} from 'zod';

const schema = z.object({...baseEnv, ...httpEnv, ...dbEnv, ...amqpEnv});

export type Config = z.infer<typeof schema>;

export const loadConfig = (): Config => loadEnv(schema);
