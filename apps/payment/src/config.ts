import {amqpEnv, baseEnv, dbEnv, grpcEnv, httpEnv, loadEnv} from '@rd/service-kit';
import {z} from 'zod';

const schema = z.object({
  ...baseEnv,
  ...httpEnv,
  ...grpcEnv,
  ...dbEnv,
  ...amqpEnv,
  /** Which payment provider this deployment talks to. Only `mockpay` exists so far (D9b adds `stripe`). */
  PAYMENT_PROVIDER: z.enum(['mockpay']).default('mockpay'),
  /** MockPay API (a separate service): base URL and the bearer key payment authenticates with. */
  MOCKPAY_API_URL: z.url(),
  MOCKPAY_API_KEY: z.string().min(8),
  /** HMAC key shared between MockPay (signs) and the webhook handler (verifies). */
  MOCKPAY_WEBHOOK_SECRET: z.string().min(8),
  /** Public base URL of the web app: the provider's checkout redirects the browser back to it. */
  WEB_PUBLIC_URL: z.url(),

  /** HTTP timeout of every call to the provider. */
  PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(100).default(5000),
  /** Workers: poll interval, batch size, and backoff `min(max, base * 2^attempts)` between attempts of one row. */
  CHECKOUT_POLL_MS: z.coerce.number().int().min(50).default(1000),
  REFUND_POLL_MS: z.coerce.number().int().min(50).default(1000),
  WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  PROVIDER_BACKOFF_BASE_MS: z.coerce.number().int().min(10).default(2000),
  PROVIDER_BACKOFF_MAX_MS: z.coerce.number().int().min(10).default(60_000),
  /** A refund that still fails after this many attempts is marked FAILED (visible in `provider_refund.last_error`). */
  REFUND_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(20),
});

export type Config = z.infer<typeof schema>;

export const loadConfig = (): Config => loadEnv(schema);
