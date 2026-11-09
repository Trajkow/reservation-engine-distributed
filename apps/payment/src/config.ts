import {amqpEnv, baseEnv, dbEnv, grpcEnv, httpEnv, loadEnv, optionalString} from '@rd/service-kit';
import {z} from 'zod';

const schema = z.object({
  ...baseEnv,
  ...httpEnv,
  ...grpcEnv,
  ...dbEnv,
  ...amqpEnv,
  /** HMAC key shared between MockPay (signs) and the webhook handler (verifies). */
  MOCKPAY_WEBHOOK_SECRET: z.string().min(8),
  /** Public base URL of this service as the browser sees it: checkout URLs are built from it. */
  MOCKPAY_PUBLIC_URL: z.url(),
  /** Public base URL of the web app: MockPay redirects the browser back to it. */
  WEB_PUBLIC_URL: z.url(),
  /** Where MockPay posts its webhook. Default: this service on localhost. */
  MOCKPAY_WEBHOOK_URL: optionalString,
});

export type Config = z.infer<typeof schema>;

export const loadConfig = (): Config => loadEnv(schema);

/** The URL MockPay posts the webhook to. */
export const webhookUrlOf = (config: Config): string =>
  config.MOCKPAY_WEBHOOK_URL ?? `http://127.0.0.1:${config.HTTP_PORT}/webhooks/mockpay`;
