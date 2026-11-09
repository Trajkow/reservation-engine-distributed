import {defineConfig} from 'vitest/config';

export default defineConfig({
  oxc: {decorator: {legacy: true, emitDecoratorMetadata: true}},
  test: {
    globals: true,
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup-env.ts'],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
