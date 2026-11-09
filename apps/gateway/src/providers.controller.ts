import {Controller, Get, Param, Query} from '@nestjs/common';
import {fromTimestamp, type Timestamp} from '@rd/proto';
import {Public} from './auth/actor.js';
import {Clients} from './clients.js';
import {directoryQuerySchema, ratingsQuerySchema, slotsQuerySchema, type DirectoryQuery, type RatingsQuery, type SlotsQuery} from './dto.js';
import {publicServiceJson} from './mappers.js';
import {ProviderLookup} from './provider-lookup.js';
import {RateLimit} from './rate-limit.js';
import {ZodValidationPipe} from './validation.js';

/** Anonymous provider routes: directory, public profile, slots, ratings. */
@Controller('providers')
@Public()
export class ProvidersController {
  constructor(
    private readonly clients: Clients,
    private readonly lookup: ProviderLookup,
  ) {}

  @Get()
  async list(@Query(new ZodValidationPipe(directoryQuerySchema)) q: DirectoryQuery) {
    const res = await this.clients.catalog.listProviders({query: q.query, page: {page: q.page, pageSize: q.pageSize}});
    return {
      items: res.items.map((i) => ({slug: i.slug, name: i.name, bio: i.bio ?? null})),
      page: q.page,
      pageSize: q.pageSize,
      total: res.page?.total ?? 0,
    };
  }

  @Get(':slug')
  async get(@Param('slug') slug: string) {
    const p = await this.clients.catalog.getPublicProvider({slug});
    return {slug: p.slug, name: p.name, bio: p.bio ?? null, timeZone: p.timeZone, services: p.services.map(publicServiceJson)};
  }

  @Get(':slug/slots')
  @RateLimit.slots()
  async slots(@Param('slug') slug: string, @Query(new ZodValidationPipe(slotsQuerySchema)) q: SlotsQuery) {
    const providerId = await this.lookup.idForSlug(slug);
    const res = await this.clients.reservation.getSlots(
      {providerId, serviceIds: q.serviceIds, from: q.from, to: q.to, tz: q.tz},
      {tenantId: providerId},
    );
    return {
      providerTz: res.providerTz,
      tz: res.tz,
      durationMin: res.durationMin,
      bufferMin: res.bufferMin,
      slots: res.slots.map((s) => ({startAt: s.startAt, endAt: s.endAt})),
    };
  }

  @Get(':slug/ratings')
  async ratings(@Param('slug') slug: string, @Query(new ZodValidationPipe(ratingsQuerySchema)) q: RatingsQuery) {
    const providerId = await this.lookup.idForSlug(slug);
    const res = await this.clients.reservation.listRatings(
      {providerId, page: {page: q.page, pageSize: q.pageSize}},
      {tenantId: providerId},
    );
    return {
      average: res.average ?? null,
      count: res.count,
      page: q.page,
      pageSize: q.pageSize,
      items: res.items.map((i) => ({score: i.score, comment: i.comment ?? null, createdAt: fromTs(i.createdAt)})),
    };
  }
}

const fromTs = (ts: Timestamp | null | undefined) => (ts ? fromTimestamp(ts).toISOString() : null);
