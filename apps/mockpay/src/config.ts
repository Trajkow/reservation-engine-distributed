import {z} from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('true')
  .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.string().default('mockpay'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'log', 'debug', 'verbose']).default('info'),
  HTTP_PORT: z.coerce.number().int().min(0).max(65535).default(3060),
  /** Bearer key payment sends on the provider API. */
  MOCKPAY_API_KEY: z.string().min(8),
  /** HMAC key for the MockPay-Signature header. */
  MOCKPAY_WEBHOOK_SECRET: z.string().min(8),
  /** Where webhooks are posted. */
  MOCKPAY_WEBHOOK_URL: z.url(),
  /** This service as the browser sees it; checkout urls are built from it. */
  MOCKPAY_PUBLIC_URL: z.url().default('http://localhost:3060'),
  MOCKPAY_SLOW_DELAY_S: z.coerce.number().min(0).default(20),
  MOCKPAY_DEMO_CONTROLS: bool,
  /** Multiplier on the retry backoff schedule (tests use a small value). */
  MOCKPAY_BACKOFF_SCALE: z.coerce.number().positive().default(1),
  /** Delivery is abandoned this long after its first attempt. */
  MOCKPAY_DELIVERY_WINDOW_S: z.coerce.number().positive().default(900),
  MOCKPAY_WEBHOOK_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  MOCKPAY_REFUND_DELAY_MS: z.coerce.number().int().min(0).default(1000),
});

export type Config = z.infer<typeof schema>;

/** Fails fast with ONE error that lists every bad variable. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment:\n${lines.join('\n')}`);
  }
  return parsed.data;
}

export const CONFIG = Symbol('CONFIG');
