import {createHash} from 'node:crypto';
import {Inject, Injectable, UnauthorizedException} from '@nestjs/common';
import {fromTimestampOpt} from '@rd/proto';
import {AppError} from '@rd/service-kit';
import {parse} from 'cookie';
import {Clients} from '../clients.js';
import {CONFIG, type Config} from '../config.js';
import type {Actor, Role} from './actor.js';

type Entry = {actor: Actor; expiresAt: number};
const MAX_ENTRIES = 10_000;

/**
 * Cookie header -> actor via `Auth.ValidateSession`. Positive results with a role are cached (default 30 s, capped by the session's
 * own expiry), negatives never. The cache key is the session-token cookie value (so unrelated cookies changing do not
 * miss, and sign-out can drop exactly that session), else a hash of the whole header.
 */
@Injectable()
export class SessionService {
  private readonly cache = new Map<string, Entry>();

  constructor(
    private readonly clients: Clients,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  static keyOf(cookieHeader: string): string {
    const cookies = parse(cookieHeader);
    const name = Object.keys(cookies).find((n) => n.endsWith('session_token'));
    const token = name ? cookies[name] : undefined;
    return token ? `t:${token}` : `h:${createHash('sha256').update(cookieHeader).digest('hex')}`;
  }

  async resolve(cookieHeader: string | undefined): Promise<Actor> {
    if (!cookieHeader) throw new UnauthorizedException();
    const key = SessionService.keyOf(cookieHeader);
    const hit = this.cache.get(key);
    if (hit) {
      if (hit.expiresAt > Date.now()) return hit.actor;
      this.cache.delete(key);
    }
    let session;
    try {
      session = await this.clients.auth.validateSession({cookieHeader});
    } catch (err) {
      if (err instanceof AppError && err.code === 'UNAUTHENTICATED') throw new UnauthorizedException();
      throw err;
    }
    const actor: Actor = {
      userId: session.userId,
      role: session.role && session.role !== 'ROLE_UNSPECIFIED' ? (session.role as Role) : null,
      ...(session.providerId ? {providerId: session.providerId} : {}),
      ...(session.consumerId ? {consumerId: session.consumerId} : {}),
    };
    const sessionEnd = fromTimestampOpt(session.expiresAt)?.getTime();
    const ttl = Math.min(this.config.SESSION_CACHE_TTL_MS, sessionEnd ? sessionEnd - Date.now() : Infinity);
    // Not-onboarded sessions (no role) are never cached: the very next request after onboarding must see the new role.
    if (ttl > 0 && actor.role) {
      if (this.cache.size >= MAX_ENTRIES) this.evict();
      this.cache.set(key, {actor, expiresAt: Date.now() + ttl});
    }
    return actor;
  }

  /** Drop the cached session of this cookie header (called after any sign-out response). */
  invalidate(cookieHeader: string | undefined): void {
    if (cookieHeader) this.cache.delete(SessionService.keyOf(cookieHeader));
  }

  private evict() {
    const now = Date.now();
    for (const [k, v] of this.cache) if (v.expiresAt <= now) this.cache.delete(k);
    if (this.cache.size >= MAX_ENTRIES) this.cache.clear();
  }
}
