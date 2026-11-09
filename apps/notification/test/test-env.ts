// Connection settings of the e2e database `notification_test` (shared Compose Postgres).
export const TEST_ENV = {
  NODE_ENV: 'test',
  SERVICE_NAME: 'notification',
  LOG_LEVEL: 'silent',
  HTTP_PORT: '3059',
  DATABASE_URL: 'postgresql://notification_app:notification_app@127.0.0.1:5433/notification_test',
  MIGRATE_DATABASE_URL: 'postgresql://notification_owner:notification_owner@127.0.0.1:5433/notification_test',
  RABBITMQ_URL: 'amqp://rd:rd@127.0.0.1:5672',
} as const;

/** Superuser connection used only to clean tables (the app role can only insert/select). */
export const ADMIN_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:5433/notification_test';
