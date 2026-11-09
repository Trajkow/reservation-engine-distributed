import {TEST_ENV} from './test-env.js';

// Runs in every test file's process before the app modules load (config is read from process.env).
Object.assign(process.env, TEST_ENV);
