import {betterAuth} from 'better-auth';
import {prismaAdapter} from 'better-auth/adapters/prisma';
import type {Config} from '../config.js';
import {splitList} from '../config.js';
import type {PrismaClient} from '../generated/prisma/client.js';

export const BETTER_AUTH = Symbol('BETTER_AUTH');

export function createAuth(prisma: PrismaClient, config: Config) {
  const proxies = splitList(config.TRUSTED_PROXIES);
  return betterAuth({
    database: prismaAdapter(prisma, {provider: 'postgresql'}),
    secret: config.BETTER_AUTH_SECRET,
    // The PUBLIC origin the browser sees (web -> gateway -> auth), not this service's own address.
    baseURL: config.BETTER_AUTH_URL,
    emailAndPassword: {enabled: true},
    // Memory store (single instance). Sign-in and sign-up are tighter than the default rule, as in the monolith.
    rateLimit: {
      enabled: config.AUTH_RATE_LIMIT_ENABLED === 'true',
      window: 60,
      max: 100,
      customRules: {
        '/sign-in/email': {window: 60, max: config.AUTH_RATE_LIMIT_SIGN_IN_PER_MIN},
        '/sign-up/email': {window: 3600, max: config.AUTH_RATE_LIMIT_SIGN_UP_PER_HOUR},
      },
    },
    // The client IP comes from X-Forwarded-For set by the gateway. Only a single-valued header is trusted unless
    // TRUSTED_PROXIES lists the proxy hops to skip; with no resolvable IP requests share one bucket per path (fails safe).
    // Origin/CSRF checks are on in every environment (Better Auth skips them by default when NODE_ENV=test).
    advanced: {
      disableOriginCheck: false,
      ipAddress: {ipAddressHeaders: ['x-forwarded-for'], ...(proxies.length ? {trustedProxies: proxies} : {})},
    },
    trustedOrigins: splitList(config.FRONTEND_ORIGIN),
  });
}

export type BetterAuth = ReturnType<typeof createAuth>;
