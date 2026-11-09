import type {INestApplication} from '@nestjs/common';
import type {NestExpressApplication} from '@nestjs/platform-express';
import {httpContextMiddleware} from '@rd/service-kit/nest';
import type {NextFunction, Request, Response} from 'express';
import {createProxyMiddleware} from 'http-proxy-middleware';
import {SessionService} from './auth/session.service.js';
import {APP_BODY_LIMIT, authBodyLimit} from './body-limit.js';
import type {Config} from './config.js';
import {authRateLimitBody, trustProxySetting} from './rate-limit.js';

export function frontendOrigins(config: Pick<Config, 'FRONTEND_ORIGIN'>): string[] {
  return config.FRONTEND_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

/** `/api/auth/*` -> the auth service's Better Auth server, streamed (cookies, `Set-Cookie`, `X-Forwarded-*` preserved). */
function authProxy(app: INestApplication, config: Config) {
  const sessions = app.get(SessionService);
  const proxy = createProxyMiddleware<Request, Response>({
    target: config.AUTH_HTTP_URL,
    changeOrigin: false,
    xfwd: true,
    proxyTimeout: 10_000,
    on: {
      error: (err, _req, res) => {
        const code = (err as NodeJS.ErrnoException).code;
        const timeout = code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'ECONNABORTED';
        if (!res || !('writeHead' in res) || res.headersSent) return;
        res.statusCode = timeout ? 504 : 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify(
            timeout
              ? {error: 'UPSTREAM_TIMEOUT', message: 'A required service did not answer in time'}
              : {error: 'UPSTREAM_UNAVAILABLE', message: 'A required service is unavailable'},
          ),
        );
      },
    },
  });
  // After ANY sign-out response the cached session of that cookie is dropped.
  const signOutHook = (req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/sign-out')) {
      const cookie = req.headers.cookie;
      res.on('finish', () => sessions.invalidate(cookie));
      res.on('close', () => sessions.invalidate(cookie));
    }
    next();
  };
  // Express strips the mount path from req.url; the auth service serves Better Auth under the same /api/auth prefix.
  const restoreUrl = (req: Request, res: Response, next: NextFunction) => {
    req.url = req.originalUrl;
    proxy(req, res, next);
  };
  app.use('/api/auth', signOutHook, authBodyLimit, authRateLimitBody, restoreUrl);
}

/** Shared by main.ts and the e2e harness. The app must be created with `bodyParser: false` (the proxy needs raw streams). */
export function configureApp(app: INestApplication, config: Config) {
  const express = app as NestExpressApplication;
  express.set('trust proxy', trustProxySetting(config.TRUST_PROXY));
  express.disable('x-powered-by');
  app.use(httpContextMiddleware);
  app.use(securityHeaders);
  authProxy(app, config);
  // Registered after the proxy: only app routes parse bodies (JSON only, so a cross-site text/plain form never reaches a handler).
  express.useBodyParser('json', {limit: APP_BODY_LIMIT});
  app.setGlobalPrefix('api');
  app.enableCors({origin: frontendOrigins(config), credentials: true});
}
