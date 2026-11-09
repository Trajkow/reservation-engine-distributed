import {resolve} from 'node:path';
import {resetSchema} from '@rd/service-kit/testing';
import {TEST_ENV} from './test-env.js';

// Once per run: drop + recreate the service's schema in `notification_test` and apply the migrations (as the owner role).
export default async function setup() {
  await resetSchema(TEST_ENV.MIGRATE_DATABASE_URL, 'notification', {migrate: {cwd: resolve(import.meta.dirname, '..')}});
}
