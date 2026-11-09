// Connection settings of the e2e database `reservation_test` (shared Compose Postgres).
export const TEST_ENV = {
  NODE_ENV: 'test',
  SERVICE_NAME: 'reservation',
  LOG_LEVEL: 'silent',
  HTTP_PORT: '3039',
  GRPC_PORT: '50059',
  DATABASE_URL: 'postgresql://reservation_app:reservation_app@127.0.0.1:5433/reservation_test',
  MIGRATE_DATABASE_URL: 'postgresql://reservation_owner:reservation_owner@127.0.0.1:5433/reservation_test',
  RABBITMQ_URL: 'amqp://rd:rd@127.0.0.1:5672',
  OUTBOX_POLL_MS: '100',
  CATALOG_GRPC_URL: '127.0.0.1:1',
  // tests call the sweeper by hand
  SWEEPER_ENABLED: 'false',
  IDEMPOTENCY_RETENTION_DAYS: '7',
} as const;
