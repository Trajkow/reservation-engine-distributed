import {randomUUID} from 'node:crypto';
import {common, fromTimestamp, toTimestamp} from '@rd/proto';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {createTestApp, failure, newProvider, type TestApp} from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const EUR = common.Currency.EUR;
const MKD = common.Currency.MKD;
const FREE = common.PaymentMode.FREE;
const ON_SITE = common.PaymentMode.PAY_ON_SITE;
const UPFRONT = common.PaymentMode.PAY_UPFRONT;

const svc = (providerId: string, over: Record<string, unknown> = {}) => ({
  providerId,
  title: 'Haircut',
  price: '20.5',
  duration: 30,
  ...over,
});
const inDays = (d: number) => toTimestamp(new Date(Date.now() + d * 86_400_000));

describe('providers', () => {
  it('creates a provider with the default fee (0), and is idempotent on provider_id', async () => {
    const id = `u-${randomUUID()}`;
    const slug = `p-${randomUUID().slice(0, 12)}`;
    const req = {providerId: id, slug, timeZone: 'Europe/Skopje', displayName: 'Ana'};
    const created = await t.client.createProvider(req);
    expect(created).toMatchObject({
      id,
      displayName: 'Ana',
      settings: {
        slug,
        timeZone: 'Europe/Skopje',
        cancellationCutoffMinutes: 0,
        minNoticeMinutes: 0,
        maxAdvanceDays: 90,
        pendingHoldMinutes: 15,
        autoConfirm: true,
      },
    });
    expect(created.settings?.bio).toBeUndefined();

    const fee = await t.client.getFee({providerId: id});
    expect(fee).toMatchObject({providerId: id, amount: '0.00', description: 'Platform fee'});

    const again = await t.client.createProvider(req);
    expect(again).toEqual(created);
    expect((await t.client.getFee({providerId: id})).id).toBe(fee.id); // no second fee row

    expect(await t.client.getProvider({providerId: id})).toEqual(created);
    expect(await t.client.getProviderBySlug({slug})).toEqual(created);
  });

  it('SLUG_TAKEN when another id owns the slug; CONFLICT for the same id with another slug', async () => {
    const a = await newProvider(t.client);
    const err = await failure(t.client.createProvider({providerId: `u-${randomUUID()}`, slug: a.slug, timeZone: 'UTC', displayName: 'B'}));
    expect(err).toMatchObject({code: 'SLUG_TAKEN', httpStatus: 409});
    const other = await failure(t.client.createProvider({providerId: a.id, slug: 'another-slug', timeZone: 'UTC', displayName: 'A'}));
    expect(other).toMatchObject({code: 'CONFLICT', httpStatus: 409});
  });

  it('concurrent duplicate CreateProvider calls both succeed with the same provider', async () => {
    const req = {providerId: `u-${randomUUID()}`, slug: `p-${randomUUID().slice(0, 12)}`, timeZone: 'UTC', displayName: 'Race'};
    const [x, y] = await Promise.all([t.client.createProvider(req), t.client.createProvider(req)]);
    expect(x).toEqual(y);
    const fee = await t.client.getFee({providerId: req.providerId});
    expect(fee.amount).toBe('0.00');
  });

  it('400 VALIDATION_FAILED on bad slug, time zone or name', async () => {
    for (const over of [{slug: 'No Good'}, {slug: 'ab'}, {timeZone: 'Mars/Olympus'}, {displayName: ' '}]) {
      const err = await failure(
        t.client.createProvider({providerId: `u-${randomUUID()}`, slug: `p-${randomUUID().slice(0, 12)}`, timeZone: 'UTC', displayName: 'X', ...over}),
      );
      expect(err, JSON.stringify(over)).toMatchObject({code: 'VALIDATION_FAILED', httpStatus: 400});
    }
  });

  it('NOT_FOUND for unknown providers', async () => {
    expect(await failure(t.client.getProvider({providerId: 'nope'}))).toMatchObject({code: 'NOT_FOUND', httpStatus: 404});
    expect(await failure(t.client.getProviderBySlug({slug: 'does-not-exist'}))).toMatchObject({code: 'NOT_FOUND'});
    expect(await failure(t.client.getFee({providerId: 'nope'}))).toMatchObject({code: 'NOT_FOUND'});
  });
});

describe('provider settings', () => {
  it('updates and reads back settings', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    const newSlug = `new-${randomUUID().slice(0, 8)}`;
    const updated = await t.client.updateSettings(
      {
        providerId: p.id,
        slug: newSlug,
        bio: 'Hello',
        clearBio: false,
        timeZone: 'Europe/Skopje',
        cancellationCutoffMinutes: 120,
        minNoticeMinutes: 30,
        maxAdvanceDays: 60,
        pendingHoldMinutes: 20,
        autoConfirm: false,
      },
      ctx,
    );
    const expected = {
      slug: newSlug,
      bio: 'Hello',
      timeZone: 'Europe/Skopje',
      cancellationCutoffMinutes: 120,
      minNoticeMinutes: 30,
      maxAdvanceDays: 60,
      pendingHoldMinutes: 20,
      autoConfirm: false,
    };
    expect(updated).toMatchObject(expected);
    expect(await t.client.getSettings({providerId: p.id}, ctx)).toMatchObject(expected);
  });

  it('supports partial updates and clearing the bio', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    await t.client.updateSettings({providerId: p.id, clearBio: false, bio: 'About'}, ctx);
    const s = await t.client.updateSettings({providerId: p.id, clearBio: false, minNoticeMinutes: 15}, ctx);
    expect(s).toMatchObject({bio: 'About', minNoticeMinutes: 15, maxAdvanceDays: 90, pendingHoldMinutes: 15, timeZone: 'UTC'});
    const cleared = await t.client.updateSettings({providerId: p.id, clearBio: true}, ctx);
    expect(cleared.bio).toBeUndefined();
  });

  it('400 on invalid values', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    for (const body of [
      {timeZone: 'Mars/Olympus'},
      {cancellationCutoffMinutes: -1},
      {maxAdvanceDays: 0},
      {maxAdvanceDays: 731},
      {pendingHoldMinutes: 0},
      {bio: 'x'.repeat(2001)},
      {slug: 'No Good'},
      {bio: 'x', clearBio: true},
    ]) {
      const err = await failure(t.client.updateSettings({providerId: p.id, clearBio: false, ...body}, ctx));
      expect(err, JSON.stringify(body)).toMatchObject({code: 'VALIDATION_FAILED', httpStatus: 400});
    }
  });

  it('409 SLUG_TAKEN', async () => {
    const a = await newProvider(t.client);
    const b = await newProvider(t.client);
    const err = await failure(t.client.updateSettings({providerId: b.id, clearBio: false, slug: a.slug}, t.as(b.id)));
    expect(err).toMatchObject({code: 'SLUG_TAKEN', httpStatus: 409});
  });

  it('is provider-only: consumer ROLE_REQUIRED, anonymous UNAUTHENTICATED, other provider FORBIDDEN', async () => {
    const a = await newProvider(t.client);
    const b = await newProvider(t.client);
    expect(await failure(t.client.getSettings({providerId: a.id}))).toMatchObject({code: 'UNAUTHENTICATED', httpStatus: 401});
    expect(
      await failure(t.client.getSettings({providerId: a.id}, {actor: {id: a.id, role: 'CONSUMER'}})),
    ).toMatchObject({code: 'ROLE_REQUIRED', httpStatus: 403});
    expect(await failure(t.client.getSettings({providerId: a.id}, t.as(b.id)))).toMatchObject({code: 'FORBIDDEN', httpStatus: 403});
    expect(await failure(t.client.listServices({providerId: a.id, includeArchived: false}, t.as(b.id)))).toMatchObject({code: 'FORBIDDEN'});
  });
});

describe('provider services', () => {
  it('creates (defaults), lists, updates and archives', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    const created = await t.client.createService(svc(p.id), ctx);
    expect(created).toMatchObject({title: 'Haircut', price: '20.50', duration: 30, bufferMinutes: 0, paymentMode: FREE, currency: EUR});
    expect(created.archivedAt).toBeUndefined();
    const id = created.id;

    const patched = await t.client.updateService({providerId: p.id, id, price: '25', paymentMode: ON_SITE, currency: MKD}, ctx);
    expect(patched).toMatchObject({price: '25.00', paymentMode: ON_SITE, currency: MKD, title: 'Haircut'});

    const archived = await t.client.archiveService({providerId: p.id, id}, ctx);
    expect(archived.archivedAt).toBeDefined();
    const again = await t.client.archiveService({providerId: p.id, id}, ctx); // idempotent
    expect(again.archivedAt).toEqual(archived.archivedAt);

    expect((await t.client.listServices({providerId: p.id, includeArchived: false}, ctx)).items).toEqual([]);
    expect((await t.client.listServices({providerId: p.id, includeArchived: true}, ctx)).items).toHaveLength(1);
  });

  it('allows PAY_UPFRONT on create and update', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    const created = await t.client.createService(svc(p.id, {paymentMode: UPFRONT}), ctx);
    expect(created.paymentMode).toBe(UPFRONT);
    const other = await t.client.createService(svc(p.id), ctx);
    expect((await t.client.updateService({providerId: p.id, id: other.id, paymentMode: UPFRONT}, ctx)).paymentMode).toBe(UPFRONT);
  });

  it('409 SERVICE_ARCHIVED when editing an archived service', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    const s = await t.client.createService(svc(p.id), ctx);
    await t.client.archiveService({providerId: p.id, id: s.id}, ctx);
    const err = await failure(t.client.updateService({providerId: p.id, id: s.id, title: 'New'}, ctx));
    expect(err).toMatchObject({code: 'SERVICE_ARCHIVED', httpStatus: 409});
  });

  it('400 on invalid service input', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    for (const body of [
      {title: ''},
      {price: '-1'},
      {price: '1.234'},
      {price: 'abc'},
      {duration: 4},
      {duration: 1441},
      {bufferMinutes: 241},
    ]) {
      const err = await failure(t.client.createService(svc(p.id, body) as never, ctx));
      expect(err, JSON.stringify(body)).toMatchObject({code: 'VALIDATION_FAILED', httpStatus: 400});
    }
    const s = await t.client.createService(svc(p.id), ctx);
    expect(await failure(t.client.updateService({providerId: p.id, id: s.id, duration: 4}, ctx))).toMatchObject({code: 'VALIDATION_FAILED'});
  });

  it("returns 404 for another provider's service on update and archive (RLS)", async () => {
    const a = await newProvider(t.client);
    const b = await newProvider(t.client);
    const s = await t.client.createService(svc(a.id), t.as(a.id));
    expect(await failure(t.client.updateService({providerId: b.id, id: s.id, title: 'Hijack'}, t.as(b.id)))).toMatchObject({code: 'NOT_FOUND', httpStatus: 404});
    expect(await failure(t.client.archiveService({providerId: b.id, id: s.id}, t.as(b.id)))).toMatchObject({code: 'NOT_FOUND'});
    expect((await t.client.listServices({providerId: b.id, includeArchived: true}, t.as(b.id))).items).toEqual([]);
    expect((await t.client.listServices({providerId: a.id, includeArchived: false}, t.as(a.id))).items.map((x) => x.title)).toEqual(['Haircut']);
  });
});

describe('weekly schedule', () => {
  const i = (dayOfWeek: number, start: string, end: string) => ({dayOfWeek, start, end});

  it('round-trips and replaces the full set, sorted', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    const put = await t.client.replaceSchedule(
      {providerId: p.id, intervals: [i(2, '13:00', '17:00'), i(1, '09:00', '12:00'), i(2, '09:00', '12:00')]},
      ctx,
    );
    expect(put.intervals).toEqual([i(1, '09:00', '12:00'), i(2, '09:00', '12:00'), i(2, '13:00', '17:00')]);
    await t.client.replaceSchedule({providerId: p.id, intervals: [i(5, '10:30', '11:15')]}, ctx);
    expect((await t.client.getSchedule({providerId: p.id}, ctx)).intervals).toEqual([i(5, '10:30', '11:15')]);
    expect((await t.client.replaceSchedule({providerId: p.id, intervals: []}, ctx)).intervals).toEqual([]);
  });

  it('SCHEDULE_OVERLAP (400) keeps the old schedule', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    await t.client.replaceSchedule({providerId: p.id, intervals: [i(1, '09:00', '10:00')]}, ctx);
    const err = await failure(t.client.replaceSchedule({providerId: p.id, intervals: [i(3, '09:00', '12:00'), i(3, '11:00', '13:00')]}, ctx));
    expect(err).toMatchObject({code: 'SCHEDULE_OVERLAP', httpStatus: 400});
    expect((await t.client.getSchedule({providerId: p.id}, ctx)).intervals).toEqual([i(1, '09:00', '10:00')]);
  });

  it('400 on bad intervals', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    for (const intervals of [
      [i(7, '09:00', '10:00')],
      [i(1, '10:00', '09:00')],
      [i(1, '9:00', '10:00')],
      Array.from({length: 51}, () => i(1, '09:00', '10:00')),
    ]) {
      const err = await failure(t.client.replaceSchedule({providerId: p.id, intervals}, ctx));
      expect(err).toMatchObject({code: 'VALIDATION_FAILED', httpStatus: 400});
    }
  });

  it('schedules are isolated per provider', async () => {
    const a = await newProvider(t.client);
    const b = await newProvider(t.client);
    await t.client.replaceSchedule({providerId: a.id, intervals: [i(1, '09:00', '10:00')]}, t.as(a.id));
    expect((await t.client.getSchedule({providerId: b.id}, t.as(b.id))).intervals).toEqual([]);
    await t.client.replaceSchedule({providerId: b.id, intervals: []}, t.as(b.id));
    expect((await t.client.getSchedule({providerId: a.id}, t.as(a.id))).intervals).toHaveLength(1);
  });
});

describe('exceptions', () => {
  it('creates, lists (default 90 days, explicit range) and deletes', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    const created = await t.client.createException({providerId: p.id, startAt: inDays(5), endAt: inDays(6), reason: 'Holiday'}, ctx);
    expect(created.reason).toBe('Holiday');

    const list = await t.client.listExceptions({providerId: p.id}, ctx);
    expect(list.items.map((e) => e.id)).toEqual([created.id]);

    await t.client.createException({providerId: p.id, startAt: inDays(200), endAt: inDays(201)}, ctx);
    expect((await t.client.listExceptions({providerId: p.id}, ctx)).items).toHaveLength(1);
    const wide = await t.client.listExceptions({providerId: p.id, from: inDays(0), to: inDays(300)}, ctx);
    expect(wide.items).toHaveLength(2);
    expect(wide.items[1]!.reason).toBeUndefined();

    await t.client.deleteException({providerId: p.id, id: created.id}, ctx);
    expect(await failure(t.client.deleteException({providerId: p.id, id: created.id}, ctx))).toMatchObject({code: 'NOT_FOUND', httpStatus: 404});
  });

  it('400 on bad ranges', async () => {
    const p = await newProvider(t.client);
    const ctx = t.as(p.id);
    for (const [startAt, endAt] of [
      [inDays(2), inDays(1)],
      [inDays(1), inDays(1)],
      [inDays(1), inDays(400)],
    ] as const) {
      const err = await failure(t.client.createException({providerId: p.id, startAt, endAt}, ctx));
      expect(err).toMatchObject({code: 'VALIDATION_FAILED', httpStatus: 400});
    }
    const err = await failure(t.client.listExceptions({providerId: p.id, from: inDays(5), to: inDays(1)}, ctx));
    expect(err).toMatchObject({code: 'VALIDATION_FAILED'});
  });

  it("404 on another provider's exception id", async () => {
    const a = await newProvider(t.client);
    const b = await newProvider(t.client);
    const e = await t.client.createException({providerId: a.id, startAt: inDays(1), endAt: inDays(2)}, t.as(a.id));
    expect(await failure(t.client.deleteException({providerId: b.id, id: e.id}, t.as(b.id)))).toMatchObject({code: 'NOT_FOUND'});
    expect((await t.client.listExceptions({providerId: a.id}, t.as(a.id))).items).toHaveLength(1);
  });
});

describe('public directory', () => {
  it('lists providers with paging and case-insensitive search on slug and display name', async () => {
    const tag = randomUUID().slice(0, 8);
    for (const n of ['a', 'b', 'c']) await newProvider(t.client, {slug: `dir-${tag}-${n}`, displayName: `Name ${n}`});
    const p1 = await t.client.listProviders({query: `dir-${tag}`, page: {page: 1, pageSize: 2}});
    expect(p1.page).toEqual({page: 1, pageSize: 2, total: 3});
    expect(p1.items.map((x) => x.slug)).toEqual([`dir-${tag}-a`, `dir-${tag}-b`]);
    expect(p1.items[0]).toMatchObject({slug: `dir-${tag}-a`, name: 'Name a'});
    expect(p1.items[0]!.bio).toBeUndefined();
    const p2 = await t.client.listProviders({query: `DIR-${tag}`, page: {page: 2, pageSize: 2}});
    expect(p2.items.map((x) => x.slug)).toEqual([`dir-${tag}-c`]);

    // searches display_name too
    const uniq = `Zq${tag}`;
    const p = await newProvider(t.client, {displayName: `${uniq} Salon`});
    const byName = await t.client.listProviders({query: uniq.toLowerCase()});
    expect(byName.items.map((x) => x.slug)).toEqual([p.slug]);
    expect(byName.page).toEqual({page: 1, pageSize: 20, total: 1});

    expect(await failure(t.client.listProviders({page: {page: 1, pageSize: 51}}))).toMatchObject({code: 'VALIDATION_FAILED', httpStatus: 400});
  });

  it('shows a provider page with active services only', async () => {
    const p = await newProvider(t.client, {displayName: 'Pub Lic'});
    const ctx = t.as(p.id);
    const keep = await t.client.createService(svc(p.id, {title: 'Keep'}), ctx);
    const gone = await t.client.createService(svc(p.id, {title: 'Gone'}), ctx);
    await t.client.archiveService({providerId: p.id, id: gone.id}, ctx);
    await t.client.updateSettings({providerId: p.id, clearBio: false, bio: 'About', timeZone: 'Europe/Skopje'}, ctx);

    const res = await t.client.getPublicProvider({slug: p.slug});
    expect(res).toMatchObject({id: p.id, slug: p.slug, name: 'Pub Lic', bio: 'About', timeZone: 'Europe/Skopje'});
    expect(res.services.map((s) => s.id)).toEqual([keep.id]);
    expect(res.services[0]!.archivedAt).toBeUndefined();
    expect(await failure(t.client.getPublicProvider({slug: 'does-not-exist'}))).toMatchObject({code: 'NOT_FOUND', httpStatus: 404});
  });
});

describe('GetBookingContext', () => {
  it('returns provider, services in request order, schedule, future exceptions and the fee', async () => {
    const p = await newProvider(t.client, {timeZone: 'Europe/Skopje', displayName: 'Ctx Owner'});
    const ctx = t.as(p.id);
    const s1 = await t.client.createService(svc(p.id, {title: 'One', bufferMinutes: 10}), ctx);
    const s2 = await t.client.createService(svc(p.id, {title: 'Two', price: '5', paymentMode: UPFRONT}), ctx);
    await t.client.replaceSchedule({providerId: p.id, intervals: [{dayOfWeek: 1, start: '09:00', end: '17:00'}]}, ctx);
    await t.client.createException({providerId: p.id, startAt: inDays(1), endAt: inDays(2)}, ctx);
    await t.client.createException({providerId: p.id, startAt: inDays(-5), endAt: inDays(-4)}, ctx); // past: excluded

    // the booking context is read by the reservation service as a consumer: no provider actor needed
    const res = await t.client.getBookingContext({providerId: p.id, serviceIds: [s2.id, s1.id, s2.id]}, {actor: {id: 'consumer-1', role: 'CONSUMER'}});
    expect(res.provider).toEqual({
      id: p.id,
      slug: p.slug,
      name: 'Ctx Owner',
      timeZone: 'Europe/Skopje',
      cancellationCutoffMinutes: 0,
      minNoticeMinutes: 0,
      maxAdvanceDays: 90,
      pendingHoldMinutes: 15,
      autoConfirm: true,
    });
    expect(res.services.map((s) => [s.title, s.price, s.bufferMinutes, s.paymentMode])).toEqual([
      ['Two', '5.00', 0, UPFRONT],
      ['One', '20.50', 10, FREE],
    ]);
    expect(res.schedule).toEqual([{dayOfWeek: 1, start: '09:00', end: '17:00'}]);
    expect(res.exceptions).toHaveLength(1);
    expect(fromTimestamp(res.exceptions[0]!.startAt!).getTime()).toBeGreaterThan(Date.now());
    const fee = await t.client.getFee({providerId: p.id});
    expect(res.fee).toEqual({id: fee.id, amount: '0.00'});
  });

  it('SERVICE_NOT_BOOKABLE (422) for unknown, archived, foreign, empty or too many services', async () => {
    const a = await newProvider(t.client);
    const b = await newProvider(t.client);
    const mine = await t.client.createService(svc(a.id), t.as(a.id));
    const archived = await t.client.createService(svc(a.id), t.as(a.id));
    await t.client.archiveService({providerId: a.id, id: archived.id}, t.as(a.id));
    const foreign = await t.client.createService(svc(b.id), t.as(b.id));

    for (const ids of [[randomUUID()], [archived.id], [mine.id, foreign.id], [], Array.from({length: 6}, () => randomUUID())]) {
      const err = await failure(t.client.getBookingContext({providerId: a.id, serviceIds: ids}));
      expect(err, JSON.stringify(ids)).toMatchObject({code: 'SERVICE_NOT_BOOKABLE', httpStatus: 422});
    }
    const ok = await t.client.getBookingContext({providerId: a.id, serviceIds: [mine.id]});
    expect(ok.services).toHaveLength(1);
  });

  it('MIXED_CURRENCY (422) and NOT_FOUND for an unknown provider', async () => {
    const p = await newProvider(t.client);
    const eur = await t.client.createService(svc(p.id), t.as(p.id));
    const mkd = await t.client.createService(svc(p.id, {currency: MKD}), t.as(p.id));
    const err = await failure(t.client.getBookingContext({providerId: p.id, serviceIds: [eur.id, mkd.id]}));
    expect(err).toMatchObject({code: 'MIXED_CURRENCY', httpStatus: 422});
    expect(await failure(t.client.getBookingContext({providerId: 'nobody', serviceIds: [eur.id]}))).toMatchObject({code: 'NOT_FOUND', httpStatus: 404});
  });
});

describe('row level security', () => {
  it("provider A cannot read B's services, schedule, exceptions or fee through the API", async () => {
    const a = await newProvider(t.client);
    const b = await newProvider(t.client);
    await t.client.createService(svc(a.id, {title: 'A only'}), t.as(a.id));
    await t.client.replaceSchedule({providerId: a.id, intervals: [{dayOfWeek: 1, start: '09:00', end: '10:00'}]}, t.as(a.id));
    await t.client.createException({providerId: a.id, startAt: inDays(1), endAt: inDays(2)}, t.as(a.id));

    // acting as B for A's id is forbidden before any query runs
    expect(await failure(t.client.listServices({providerId: a.id, includeArchived: true}, t.as(b.id)))).toMatchObject({code: 'FORBIDDEN'});
    // and B's own view is empty
    expect((await t.client.listServices({providerId: b.id, includeArchived: true}, t.as(b.id))).items).toEqual([]);
    expect((await t.client.getSchedule({providerId: b.id}, t.as(b.id))).intervals).toEqual([]);
    expect((await t.client.listExceptions({providerId: b.id}, t.as(b.id))).items).toEqual([]);
    // B's fee is B's own row
    expect((await t.client.getFee({providerId: b.id})).providerId).toBe(b.id);
  });
});
