import {defineConfig} from 'vitest/config';

// e2e: the real gateway app against fake gRPC services and a fake auth HTTP server (no infrastructure needed).
export default defineConfig({
  oxc: {decorator: {legacy: true, emitDecoratorMetadata: true}},
  test: {
    globals: true,
    include: ['test/**/*.e2e-spec.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
