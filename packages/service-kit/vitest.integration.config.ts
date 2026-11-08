import {defineConfig} from 'vitest/config';

// Needs the Compose infra (`pnpm infra:up`): Postgres on 127.0.0.1:5433, RabbitMQ on 5672 + management 15672.
export default defineConfig({
  oxc: {decorator: {legacy: true, emitDecoratorMetadata: true}},
  test: {
    globals: true,
    include: ['test/**/*.int-spec.ts'],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
