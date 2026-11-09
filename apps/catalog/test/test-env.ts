// Connection settings of the e2e database `catalog_test` (shared Compose Postgres). Ports are only validated; the
// tests boot on free ports.
export const TEST_ENV = {
  NODE_ENV: 'test',
  SERVICE_NAME: 'catalog',
  LOG_LEVEL: 'silent',
  HTTP_PORT: '3029',
  GRPC_PORT: '50059',
  DATABASE_URL: 'postgresql://catalog_app:catalog_app@127.0.0.1:5433/catalog_test',
  MIGRATE_DATABASE_URL: 'postgresql://catalog_owner:catalog_owner@127.0.0.1:5433/catalog_test',
  RABBITMQ_URL: 'amqp://rd:rd@127.0.0.1:5672',
  OUTBOX_POLL_MS: '200',
} as const;
