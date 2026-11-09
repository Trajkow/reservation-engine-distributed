// Connection settings of the e2e database `auth_test` (shared Compose Postgres).
export const TEST_ENV = {
  NODE_ENV: 'test',
  SERVICE_NAME: 'auth',
  LOG_LEVEL: 'silent',
  HTTP_PORT: '3019',
  GRPC_PORT: '50059',
  DATABASE_URL: 'postgresql://auth_app:auth_app@127.0.0.1:5433/auth_test',
  MIGRATE_DATABASE_URL: 'postgresql://auth_owner:auth_owner@127.0.0.1:5433/auth_test',
  RABBITMQ_URL: 'amqp://rd:rd@127.0.0.1:5672',
  OUTBOX_POLL_MS: '200',
  CATALOG_GRPC_URL: '127.0.0.1:1',
  BETTER_AUTH_SECRET: 'e2e-secret-e2e-secret-e2e-secret-123456',
  BETTER_AUTH_URL: 'http://localhost:3001',
  FRONTEND_ORIGIN: 'http://localhost:3001',
  AUTH_RATE_LIMIT_ENABLED: 'false',
} as const;
