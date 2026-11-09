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
  MOCKPAY_WEBHOOK_SECRET: 'test-webhook-secret',
  MOCKPAY_PUBLIC_URL: 'http://localhost:3040',
  WEB_PUBLIC_URL: 'http://localhost:3001',
} as const;

/** Superuser connection used only to assert on rows past RLS. */
export const ADMIN_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:5433/payment_test';
