// Drops and recreates the `reservation` schema in reservation_test and applies the migrations (as reservation_owner).
// Used by `pnpm test:db` before the SQL tests run.
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {resetSchema} from '@rd/service-kit/testing';

const url = process.env.MIGRATE_DATABASE_URL ?? 'postgresql://reservation_owner:reservation_owner@127.0.0.1:5433/reservation_test';
const cwd = resolve(fileURLToPath(import.meta.url), '..', '..');
await resetSchema(url, 'reservation', {migrate: {cwd}});
console.log('reservation_test migrated');
