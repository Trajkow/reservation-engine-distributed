// Connection settings of the e2e database `payment_test` (shared Compose Postgres). Ports are replaced by free ones in the tests.
export const TEST_ENV = {
  NODE_ENV: 'test',
  SERVICE_NAME: 'payment',
  LOG_LEVEL: 'silent',
  HTTP_PORT: '3049',
  GRPC_PORT: '50059',
  DATABASE_URL: 'postgresql://payment_app:payment_app@127.0.0.1:5433/payment_test',
  MIGRATE_DATABASE_URL: 'postgresql://payment_owner:payment_owner@127.0.0.1:5433/payment_test',
  RABBITMQ_URL: 'amqp://rd:rd@127.0.0.1:5672',
  OUTBOX_POLL_MS: '100',
  PAYMENT_PROVIDER: 'mockpay',
  MOCKPAY_API_URL: 'http://127.0.0.1:9', // replaced by the fake MockPay server in the e2e test
  MOCKPAY_API_KEY: 'test-mockpay-api-key',
  MOCKPAY_WEBHOOK_SECRET: 'test-webhook-secret',
  WEB_PUBLIC_URL: 'http://localhost:3001',
  // fast workers: a failed call is retried after 50, 100, 200, 200 ... ms
  CHECKOUT_POLL_MS: '50',
  REFUND_POLL_MS: '50',
  PROVIDER_BACKOFF_BASE_MS: '50',
  PROVIDER_BACKOFF_MAX_MS: '200',
  PROVIDER_TIMEOUT_MS: '2000',
} as const;

/** Superuser connection used only to assert on rows past RLS. */
export const ADMIN_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:5433/payment_test';
