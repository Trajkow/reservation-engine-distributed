import {defineConfig} from 'vitest/config';

export default defineConfig({
  // Nest's DI relies on constructor parameter metadata.
  oxc: {decorator: {legacy: true, emitDecoratorMetadata: true}},
  test: {
    globals: true,
    include: ['src/**/*.spec.ts'],
    testTimeout: 15000,
  },
});
