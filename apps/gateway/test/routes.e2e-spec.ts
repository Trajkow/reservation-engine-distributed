import {randomUUID} from 'node:crypto';
import {fromTimestamp, toTimestamp} from '@rd/proto';
import {AppError} from '@rd/service-kit';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {
  closeTestApp,
  CONSUMER_ID,
  COOKIE,
  createTestApp,
  NEW_USER_ID,
  PROVIDER_ID,
  RES_ID,
  reservationMsg,
  serviceMsg,
  settingsMsg,
  type TestApp,
} from './harness.js';

const ts = (iso: string) => toTimestamp(iso);
const calls = (t: TestApp, svc: 'auth' | 'catalog' | 'reservation' | 'payment', method: string) =>
  t.fakes[svc].callsTo(method);

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({
    auth: {
      onboard: (req: any) =>
        req.role === 'PROVIDER'
          ? {userId: req.userId, role: 'PROVIDER', providerId: req.userId}
          : {userId: req.userId, role: 'CONSUMER', consumerId: req.userId},
      getAccount: (req: any) =>
        req.userId === NEW_USER_ID
          ? {userId: NEW_USER_ID, name: 'New', email: 'new@x.test'}
          : req.userId === CONSUMER_ID
          ? {userId: CONSUMER_ID, name: 'Ana', email: 'ana@x.test', role: 'CONSUMER', consumer: {dateOfBirth: '1990-05-01'}}
          : {userId: PROVIDER_ID, name: 'Mila', email: 'mila@x.test', role: 'PROVIDER', providerId: PROVIDER_ID},
      updateProfile: (req: any) => ({
        userId: CONSUMER_ID,
        name: req.name ?? 'Ana',
        email: 'ana@x.test',
        role: 'CONSUMER',
        consumer: {dateOfBirth: req.clearDateOfBirth ? undefined : (req.dateOfBirth ?? '1990-05-01')},
      }),
      getConsumerNames: () => ({names: {[CONSUMER_ID]: 'Ana'}, emails: {[CONSUMER_ID]: 'ana@x.test'}}),
    },
    catalog: {
      getProvider: () => ({id: PROVIDER_ID, displayName: 'Mila', settings: settingsMsg()}),
      getPublicProvider: (req: any) => {
        if (req.slug !== 'mila') throw new AppError('NOT_FOUND', 'Provider not found');
        return {slug: 'mila', name: 'Mila', bio: undefined, timeZone: 'Europe/Skopje', services: [serviceMsg()], id: PROVIDER_ID};
      },
      listProviders: () => ({items: [{slug: 'mila', name: 'Mila'}], page: {page: 2, pageSize: 5, total: 7}}),
      getSettings: () => settingsMsg(),
      updateSettings: (req: any) => settingsMsg({bio: req.clearBio ? undefined : (req.bio ?? 'Hi'), slug: req.slug ?? 'mila'}),
      listServices: () => ({items: [serviceMsg(), serviceMsg({id: 'x', archivedAt: ts('2030-01-01T00:00:00.000Z')})]}),
      createService: (req: any) => serviceMsg({title: req.title, price: req.price}),
      updateService: (req: any) => serviceMsg({title: req.title ?? 'Cut'}),
      archiveService: () => serviceMsg({archivedAt: ts('2030-01-01T00:00:00.000Z')}),
      getSchedule: () => ({intervals: [{dayOfWeek: 1, start: '09:00', end: '17:00'}]}),
      replaceSchedule: (req: any) => ({intervals: req.intervals}),
      listExceptions: () => ({items: [{id: 'e1', startAt: ts('2030-02-01T00:00:00.000Z'), endAt: ts('2030-02-02T00:00:00.000Z')}]}),
      createException: (req: any) => ({id: 'e2', startAt: req.startAt, endAt: req.endAt, reason: req.reason}),
      deleteException: (req: any) => {
        if (req.id === 'missing') throw new AppError('NOT_FOUND', 'Exception not found');
        return {};
      },
    },
    reservation: {
      getSlots: () => ({
        providerTz: 'Europe/Skopje',
        tz: 'Europe/Skopje',
        durationMin: 60,
        bufferMin: 10,
        slots: [{startAt: '2030-01-10T09:00:00+01:00', endAt: '2030-01-10T10:00:00+01:00'}],
      }),
      createReservation: () => ({httpStatus: 201, reservation: reservationMsg()}),
      cancelReservation: () => ({httpStatus: 200, reservation: reservationMsg({status: 'CANCELLED', expiresAt: undefined})}),
      rescheduleReservation: () => ({
        httpStatus: 201,
        cancelled: reservationMsg({status: 'CANCELLED'}),
        created: reservationMsg({id: 'new-id'}),
      }),
      confirmReservation: () => reservationMsg({status: 'CONFIRMED'}),
      markNoShow: () => reservationMsg({status: 'NO_SHOW'}),
      listProviderReservations: () => ({
        items: [
          {
            id: RES_ID,
            status: 'CONFIRMED',
            startAt: ts('2030-01-10T09:00:00.000Z'),
            endAt: ts('2030-01-10T10:00:00.000Z'),
            price: '15.00',
            currency: 'EUR',
            services: [{id: 's', title: 'Cut'}],
            consumerId: CONSUMER_ID,
            paymentMode: 'FREE',
          },
        ],
      }),
      listConsumerReservations: () => ({
        items: [
          {
            id: RES_ID,
            provider: {slug: 'mila', name: 'Mila'},
            status: 'COMPLETED',
            startAt: ts('2030-01-10T09:00:00.000Z'),
            endAt: ts('2030-01-10T10:00:00.000Z'),
            price: '15.00',
            currency: 'EUR',
            services: [{id: 's', title: 'Cut'}],
            rated: true,
            providerId: PROVIDER_ID,
            paymentMode: 'FREE',
          },
        ],
      }),
      getReservation: (_req: any, md: any) => {
        void md;
        return reservationMsg();
      },
      rateReservation: (req: any) => ({reservationId: req.reservationId, score: req.score, createdAt: ts('2030-01-11T00:00:00.000Z')}),
      listRatings: () => ({
        average: 4.5,
        count: 2,
        items: [{score: 5, comment: 'Great', createdAt: ts('2030-01-11T00:00:00.000Z')}, {score: 4, createdAt: ts('2030-01-12T00:00:00.000Z')}],
      }),
    },
    payment: {
      getPaymentForReservation: () => ({
        id: 'pay1',
        reservationId: RES_ID,
        status: 'PENDING',
        amount: '15.00',
        currency: 'EUR',
        checkoutUrl: 'http://pay.test/checkout/1',
        createdAt: ts('2030-01-10T08:00:00.000Z'),
        updatedAt: ts('2030-01-10T08:00:00.000Z'),
        providerId: PROVIDER_ID,
        consumerId: CONSUMER_ID,
        feeAmount: '0.00',
      }),
    },
  });
});
afterAll(() => closeTestApp(t));

const get = (path: string, cookie?: string) => (cookie ? t.http.get(path).set('Cookie', cookie) : t.http.get(path));
const post = (path: string, cookie: string, body?: object) => t.http.post(path).set('Cookie', cookie).send(body);

describe('accounts', () => {
  it('onboarding a provider -> Auth.Onboard with the session user id, 201, no actor metadata yet', async () => {
    const res = await post('/api/accounts/onboarding', COOKIE.newUser, {role: 'PROVIDER', slug: 'new-slug', timeZone: 'Europe/Skopje'});
    expect(res.status).toBe(201);
    expect(res.body).toEqual({userId: NEW_USER_ID, role: 'PROVIDER', providerId: NEW_USER_ID});
    const c = calls(t, 'auth', 'onboard').at(-1)!;
    expect(c.request).toMatchObject({userId: NEW_USER_ID, role: 'PROVIDER', slug: 'new-slug', timeZone: 'Europe/Skopje'});
    expect(c.context.actor).toBeUndefined();
  });

  it('onboarding validates the body (400 VALIDATION_FAILED with issues)', async () => {
    const res = await post('/api/accounts/onboarding', COOKIE.newUser, {role: 'PROVIDER', slug: 'x', timeZone: 'Mars/Base'});
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({error: 'VALIDATION_FAILED', message: 'Request validation failed'});
    expect(res.body.issues.length).toBeGreaterThanOrEqual(2);
  });

  it('GET /me composes Auth.GetAccount + Catalog.GetProvider for a provider', async () => {
    const res = await get('/api/accounts/me', COOKIE.provider);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      userId: PROVIDER_ID,
      name: 'Mila',
      email: 'mila@x.test',
      role: 'PROVIDER',
      provider: {slug: 'mila', timeZone: 'Europe/Skopje'},
    });
    expect(calls(t, 'catalog', 'getProvider').at(-1)!.context).toMatchObject({tenantId: PROVIDER_ID});
  });

  it('GET /me for a consumer does not call Catalog and returns dateOfBirth', async () => {
    const before = calls(t, 'catalog', 'getProvider').length;
    const res = await get('/api/accounts/me', COOKIE.consumer);
    expect(res.body).toEqual({userId: CONSUMER_ID, name: 'Ana', email: 'ana@x.test', role: 'CONSUMER', consumer: {dateOfBirth: '1990-05-01'}});
    expect(calls(t, 'catalog', 'getProvider').length).toBe(before);
  });

  it('GET /me for a not-onboarded account has role null', async () => {
    const res = await get('/api/accounts/me', COOKIE.newUser);
    expect(res.status).toBe(200);
    expect(res.body.role).toBeNull();
  });

  it('PATCH /me maps null dateOfBirth to clearDateOfBirth; providers get 403', async () => {
    const res = await t.http.patch('/api/accounts/me').set('Cookie', COOKIE.consumer).send({name: 'Anna', dateOfBirth: null});
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Anna');
    expect(res.body.consumer).toEqual({dateOfBirth: null});
    expect(calls(t, 'auth', 'updateProfile').at(-1)!.request).toMatchObject({userId: CONSUMER_ID, name: 'Anna', clearDateOfBirth: true});
    expect((await t.http.patch('/api/accounts/me').set('Cookie', COOKIE.provider).send({name: 'X'})).status).toBe(403);
    expect((await t.http.patch('/api/accounts/me').send({name: 'X'})).status).toBe(401);
    expect((await t.http.patch('/api/accounts/me').set('Cookie', COOKIE.consumer).send({name: ''})).status).toBe(400);
  });
});

describe('provider management', () => {
  it('settings: GET and partial PATCH (bio null -> clearBio)', async () => {
    const got = await get('/api/provider/settings', COOKIE.provider);
    expect(got.body).toEqual({
      slug: 'mila',
      bio: 'Hi',
      timeZone: 'Europe/Skopje',
      cancellationCutoffMinutes: 60,
      minNoticeMinutes: 30,
      maxAdvanceDays: 90,
      pendingHoldMinutes: 15,
      autoConfirm: false,
    });
    const c = calls(t, 'catalog', 'getSettings').at(-1)!;
    expect(c.request).toEqual({providerId: PROVIDER_ID});
    expect(c.context).toMatchObject({actor: {id: PROVIDER_ID, role: 'PROVIDER'}, tenantId: PROVIDER_ID});
    const res = await t.http.patch('/api/provider/settings').set('Cookie', COOKIE.provider).send({bio: null, autoConfirm: true});
    expect(res.status).toBe(200);
    expect(res.body.bio).toBeNull();
    expect(calls(t, 'catalog', 'updateSettings').at(-1)!.request).toMatchObject({providerId: PROVIDER_ID, clearBio: true, autoConfirm: true});
  });

  it('settings are provider only: consumer 403 ROLE_REQUIRED, anonymous 401', async () => {
    const r = await get('/api/provider/settings', COOKIE.consumer);
    expect(r.status).toBe(403);
    expect(r.body).toEqual({error: 'ROLE_REQUIRED', message: 'Requires role: PROVIDER'});
    expect((await get('/api/provider/settings')).status).toBe(401);
    expect((await t.http.patch('/api/provider/settings').set('Cookie', COOKIE.provider).send({cancellationCutoffMinutes: 2 ** 40})).status).toBe(400);
  });

  it('services: list (archived dates as ISO), create 201, update, archive 200', async () => {
    const list = await get('/api/provider/services?includeArchived=true', COOKIE.provider);
    expect(list.body[0]).toEqual({id: expect.any(String), title: 'Cut', price: '15.00', currency: 'EUR', duration: 60, bufferMinutes: 10, paymentMode: 'FREE', archivedAt: null});
    expect(list.body[1].archivedAt).toBe('2030-01-01T00:00:00.000Z');
    expect(calls(t, 'catalog', 'listServices').at(-1)!.request).toEqual({providerId: PROVIDER_ID, includeArchived: true});

    const created = await post('/api/provider/services', COOKIE.provider, {title: ' Colour ', price: 20, duration: 30, bufferMinutes: 5});
    expect(created.status).toBe(201);
    expect(calls(t, 'catalog', 'createService').at(-1)!.request).toMatchObject({title: 'Colour', price: '20.00', currency: 'EUR', paymentMode: 'FREE', duration: 30, bufferMinutes: 5});
    expect((await post('/api/provider/services', COOKIE.provider, {title: 'x', price: '1.234', duration: 30})).status).toBe(400);

    const upd = await t.http.patch(`/api/provider/services/${SERVICE_ID_LOCAL}`).set('Cookie', COOKIE.provider).send({title: 'New'});
    expect(upd.status).toBe(200);
    expect(calls(t, 'catalog', 'updateService').at(-1)!.request).toMatchObject({providerId: PROVIDER_ID, id: SERVICE_ID_LOCAL, title: 'New'});
    const arch = await post(`/api/provider/services/${SERVICE_ID_LOCAL}/archive`, COOKIE.provider);
    expect(arch.status).toBe(200);
    expect(arch.body.archivedAt).toBe('2030-01-01T00:00:00.000Z');
  });

  it('PAY_UPFRONT is accepted (the saga is enabled), unknown modes are 400', async () => {
    expect((await post('/api/provider/services', COOKIE.provider, {title: 'x', price: '5', duration: 30, paymentMode: 'PAY_UPFRONT'})).status).toBe(201);
    expect((await post('/api/provider/services', COOKIE.provider, {title: 'x', price: '5', duration: 30, paymentMode: 'NOPE'})).status).toBe(400);
  });

  it('schedule: GET, PUT, overlap -> 400 SCHEDULE_OVERLAP', async () => {
    expect((await get('/api/provider/schedule', COOKIE.provider)).body).toEqual([{dayOfWeek: 1, start: '09:00', end: '17:00'}]);
    const put = await t.http.put('/api/provider/schedule').set('Cookie', COOKIE.provider).send([{dayOfWeek: 2, start: '08:00', end: '12:00'}]);
    expect(put.body).toEqual([{dayOfWeek: 2, start: '08:00', end: '12:00'}]);
    const bad = await t.http.put('/api/provider/schedule').set('Cookie', COOKIE.provider).send([
      {dayOfWeek: 2, start: '08:00', end: '12:00'},
      {dayOfWeek: 2, start: '11:00', end: '13:00'},
    ]);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('SCHEDULE_OVERLAP');
    expect((await t.http.put('/api/provider/schedule').set('Cookie', COOKIE.provider).send([{dayOfWeek: 9, start: '08:00', end: '12:00'}])).status).toBe(400);
  });

  it('exceptions: list, create 201, delete 204, delete unknown -> 404', async () => {
    const list = await get('/api/provider/exceptions', COOKIE.provider);
    expect(list.body).toEqual([{id: 'e1', startAt: '2030-02-01T00:00:00.000Z', endAt: '2030-02-02T00:00:00.000Z', reason: null}]);
    const created = await post('/api/provider/exceptions', COOKIE.provider, {startAt: '2030-03-01T00:00:00Z', endAt: '2030-03-02T00:00:00Z', reason: 'Holiday'});
    expect(created.status).toBe(201);
    expect(created.body).toEqual({id: 'e2', startAt: '2030-03-01T00:00:00.000Z', endAt: '2030-03-02T00:00:00.000Z', reason: 'Holiday'});
    expect(fromTimestamp(calls(t, 'catalog', 'createException').at(-1)!.request.startAt).toISOString()).toBe('2030-03-01T00:00:00.000Z');
    const del = await t.http.delete('/api/provider/exceptions/e1').set('Cookie', COOKIE.provider);
    expect(del.status).toBe(204);
    expect(del.text).toBe('');
    const missing = await t.http.delete('/api/provider/exceptions/missing').set('Cookie', COOKIE.provider);
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({error: 'NOT_FOUND', message: 'Exception not found'});
    expect((await post('/api/provider/exceptions', COOKIE.provider, {startAt: '2030-03-02T00:00:00Z', endAt: '2030-03-01T00:00:00Z'})).status).toBe(400);
  });
});

const SERVICE_ID_LOCAL = '55555555-5555-4555-8555-555555555555';

describe('public provider routes', () => {
  it('directory: paging and null bio', async () => {
    const res = await get('/api/providers?query=mi&page=2&pageSize=5');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({items: [{slug: 'mila', name: 'Mila', bio: null}], page: 2, pageSize: 5, total: 7});
    expect(calls(t, 'catalog', 'listProviders').at(-1)!.request).toMatchObject({query: 'mi', page: {page: 2, pageSize: 5}});
    expect((await get('/api/providers?page=99999999999999')).status).toBe(400);
    expect(calls(t, 'catalog', 'listProviders').at(-1)!.context.actor).toBeUndefined();
  });

  it('public profile without archivedAt; unknown slug 404', async () => {
    const res = await get('/api/providers/mila');
    expect(res.body).toEqual({
      slug: 'mila',
      name: 'Mila',
      bio: null,
      timeZone: 'Europe/Skopje',
      services: [{id: SERVICE_ID_LOCAL, title: 'Cut', price: '15.00', currency: 'EUR', duration: 60, bufferMinutes: 10, paymentMode: 'FREE'}],
    });
    const nf = await get('/api/providers/nobody');
    expect(nf.status).toBe(404);
    expect(nf.body).toEqual({error: 'NOT_FOUND', message: 'Provider not found'});
  });

  it('slots: resolves the slug first, forwards tenant', async () => {
    const q = `serviceIds=${SERVICE_ID_LOCAL}&from=2030-01-10&to=2030-01-11&tz=UTC`;
    const res = await get(`/api/providers/mila/slots?${q}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      providerTz: 'Europe/Skopje',
      tz: 'Europe/Skopje',
      durationMin: 60,
      bufferMin: 10,
      slots: [{startAt: '2030-01-10T09:00:00+01:00', endAt: '2030-01-10T10:00:00+01:00'}],
    });
    const c = calls(t, 'reservation', 'getSlots').at(-1)!;
    expect(c.request).toMatchObject({providerId: PROVIDER_ID, serviceIds: [SERVICE_ID_LOCAL], from: '2030-01-10', to: '2030-01-11', tz: 'UTC'});
    expect(c.context.tenantId).toBe(PROVIDER_ID);
    expect((await get('/api/providers/mila/slots?serviceIds=nope&from=2030-01-10&to=2030-01-11')).status).toBe(400);
    expect((await get(`/api/providers/nobody/slots?${q}`)).status).toBe(404);
  });

  it('ratings: null-safe average, ISO dates, paging echo', async () => {
    const res = await get('/api/providers/mila/ratings?page=1&pageSize=10');
    expect(res.body).toEqual({
      average: 4.5,
      count: 2,
      page: 1,
      pageSize: 10,
      items: [
        {score: 5, comment: 'Great', createdAt: '2030-01-11T00:00:00.000Z'},
        {score: 4, comment: null, createdAt: '2030-01-12T00:00:00.000Z'},
      ],
    });
  });
});

describe('reservations', () => {
  const key = () => randomUUID();
  const body = {serviceIds: [SERVICE_ID_LOCAL], startAt: '2030-01-10T09:00:00+01:00'};

  it('create: 201 with the monolith JSON, actor + tenant metadata, ids from the session not the body', async () => {
    const res = await t.http
      .post('/api/providers/mila/reservations')
      .set('Cookie', COOKIE.consumer)
      .set('Idempotency-Key', 'k1')
      .send({...body, consumerId: 'evil', providerId: 'evil'});
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: RES_ID,
      providerSlug: 'mila',
      status: 'PENDING',
      startAt: '2030-01-10T09:00:00.000Z',
      endAt: '2030-01-10T10:00:00.000Z',
      expiresAt: '2030-01-10T08:00:00.000Z',
      price: '15.00',
      currency: 'EUR',
      services: [{id: SERVICE_ID_LOCAL, title: 'Cut'}],
      paymentMode: 'FREE',
    });
    const c = calls(t, 'reservation', 'createReservation').at(-1)!;
    expect(c.request).toMatchObject({providerId: PROVIDER_ID, consumerId: CONSUMER_ID, serviceIds: [SERVICE_ID_LOCAL], idempotencyKey: 'k1'});
    expect(fromTimestamp(c.request.startAt).toISOString()).toBe('2030-01-10T08:00:00.000Z');
    expect(c.context).toMatchObject({actor: {id: CONSUMER_ID, role: 'CONSUMER'}, tenantId: PROVIDER_ID});
  });

  it('create: 400 without key, 403 provider, 401 anonymous, 404 unknown provider, 400 bad body', async () => {
    const p = (cookie?: string, slug = 'mila') => {
      const r = t.http.post(`/api/providers/${slug}/reservations`);
      return (cookie ? r.set('Cookie', cookie) : r).set('Idempotency-Key', 'k');
    };
    expect((await t.http.post('/api/providers/mila/reservations').set('Cookie', COOKIE.consumer).send(body)).body.error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await p(COOKIE.provider).send(body)).status).toBe(403);
    expect((await p().send({})).status).toBe(401);
    expect((await p(COOKIE.consumer, 'nobody').send(body)).status).toBe(404);
    expect((await p(COOKIE.consumer).send({})).status).toBe(400);
  });

  it('replays keep the stored status (httpStatus passes through)', async () => {
    const t2 = await createTestApp({
      reservation: {createReservation: () => ({httpStatus: 200, reservation: reservationMsg()})},
    });
    try {
      const res = await t2.http.post('/api/providers/mila/reservations').set('Cookie', COOKIE.consumer).set('Idempotency-Key', 'k').send(body);
      expect(res.status).toBe(200);
    } finally {
      await closeTestApp(t2);
    }
  });

  it('cancel: 200 for consumer and provider, reason forwarded, key required', async () => {
    const res = await t.http.post(`/api/reservations/${RES_ID}/cancel`).set('Cookie', COOKIE.consumer).set('Idempotency-Key', key()).send({reason: 'sick'});
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('CANCELLED');
    expect(res.body.expiresAt).toBeNull();
    expect(calls(t, 'reservation', 'cancelReservation').at(-1)!.request).toMatchObject({reservationId: RES_ID, reason: 'sick'});
    const asP = await t.http.post(`/api/reservations/${RES_ID}/cancel`).set('Cookie', COOKIE.provider).set('Idempotency-Key', key());
    expect(asP.status).toBe(200);
    expect(calls(t, 'reservation', 'cancelReservation').at(-1)!.context.actor).toEqual({id: PROVIDER_ID, role: 'PROVIDER'});
    expect((await t.http.post(`/api/reservations/${RES_ID}/cancel`).set('Cookie', COOKIE.consumer)).body.error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await t.http.post(`/api/reservations/${RES_ID}/cancel`).set('Idempotency-Key', 'k')).status).toBe(401);
  });

  it('reschedule: 201 {cancelled, created}; empty serviceIds when omitted; provider 403', async () => {
    const res = await t.http.post(`/api/reservations/${RES_ID}/reschedule`).set('Cookie', COOKIE.consumer).set('Idempotency-Key', key()).send({startAt: '2030-02-10T09:00:00Z'});
    expect(res.status).toBe(201);
    expect(res.body.cancelled.status).toBe('CANCELLED');
    expect(res.body.created.id).toBe('new-id');
    expect(calls(t, 'reservation', 'rescheduleReservation').at(-1)!.request).toMatchObject({reservationId: RES_ID, serviceIds: []});
    expect((await t.http.post(`/api/reservations/${RES_ID}/reschedule`).set('Cookie', COOKIE.provider).set('Idempotency-Key', 'k').send({startAt: '2030-02-10T09:00:00Z'})).status).toBe(403);
    expect((await t.http.post(`/api/reservations/${RES_ID}/reschedule`).set('Cookie', COOKIE.consumer).set('Idempotency-Key', 'k').send({})).status).toBe(400);
  });

  it('provider list: consumer names composed from Auth.GetConsumerNames only here', async () => {
    const before = calls(t, 'auth', 'getConsumerNames').length;
    const res = await get('/api/provider/reservations?status=PENDING,CONFIRMED', COOKIE.provider);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        id: RES_ID,
        status: 'CONFIRMED',
        startAt: '2030-01-10T09:00:00.000Z',
        endAt: '2030-01-10T10:00:00.000Z',
        expiresAt: null,
        price: '15.00',
        currency: 'EUR',
        consumer: {name: 'Ana', email: 'ana@x.test'},
        services: [{id: 's', title: 'Cut'}],
        paymentMode: 'FREE',
      },
    ]);
    expect(calls(t, 'reservation', 'listProviderReservations').at(-1)!.request).toMatchObject({providerId: PROVIDER_ID, statuses: ['PENDING', 'CONFIRMED']});
    expect(calls(t, 'auth', 'getConsumerNames').length).toBe(before + 1);
    expect(calls(t, 'auth', 'getConsumerNames').at(-1)!.request.ids).toEqual([CONSUMER_ID]);
    expect((await get('/api/provider/reservations?status=BOGUS', COOKIE.provider)).status).toBe(400);
    expect((await get('/api/provider/reservations?from=2030-01-01T00:00:00Z&to=2031-01-01T00:00:00Z', COOKIE.provider)).status).toBe(400);
    expect((await get('/api/provider/reservations', COOKIE.consumer)).status).toBe(403);
  });

  it('confirm and no-show: 200', async () => {
    const c = await post(`/api/provider/reservations/${RES_ID}/confirm`, COOKIE.provider);
    expect(c.status).toBe(200);
    expect(c.body.status).toBe('CONFIRMED');
    expect(calls(t, 'reservation', 'confirmReservation').at(-1)!.request).toEqual({providerId: PROVIDER_ID, reservationId: RES_ID});
    const n = await post(`/api/provider/reservations/${RES_ID}/no-show`, COOKIE.provider);
    expect(n.body.status).toBe('NO_SHOW');
  });

  it('consumer list does not call Auth and has no names', async () => {
    const before = calls(t, 'auth', 'getConsumerNames').length;
    const res = await get('/api/me/reservations', COOKIE.consumer);
    expect(res.body[0]).toEqual({
      id: RES_ID,
      provider: {slug: 'mila', name: 'Mila'},
      status: 'COMPLETED',
      startAt: '2030-01-10T09:00:00.000Z',
      endAt: '2030-01-10T10:00:00.000Z',
      expiresAt: null,
      price: '15.00',
      currency: 'EUR',
      services: [{id: 's', title: 'Cut'}],
      rated: true,
      paymentMode: 'FREE',
    });
    expect(calls(t, 'auth', 'getConsumerNames').length).toBe(before);
    expect((await get('/api/me/reservations', COOKIE.provider)).status).toBe(403);
    expect((await get('/api/me/reservations')).status).toBe(401);
  });

  it('rating: 201 with the monolith JSON', async () => {
    const res = await post(`/api/reservations/${RES_ID}/rating`, COOKIE.consumer, {score: 5});
    expect(res.status).toBe(201);
    expect(res.body).toEqual({reservationId: RES_ID, score: 5, comment: null, createdAt: '2030-01-11T00:00:00.000Z'});
    expect((await post(`/api/reservations/${RES_ID}/rating`, COOKIE.consumer, {score: 6})).status).toBe(400);
    expect((await post(`/api/reservations/${RES_ID}/rating`, COOKIE.provider, {score: 5})).status).toBe(403);
  });
});

describe('payment route', () => {
  it('Reservation.GetReservation first, then Payment with x-tenant-id = the reservation provider', async () => {
    const res = await get(`/api/reservations/${RES_ID}/payment`, COOKIE.consumer);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: 'pay1',
      reservationId: RES_ID,
      status: 'PENDING',
      amount: '15.00',
      currency: 'EUR',
      checkoutUrl: 'http://pay.test/checkout/1',
      expiresAt: null,
      createdAt: '2030-01-10T08:00:00.000Z',
      updatedAt: '2030-01-10T08:00:00.000Z',
    });
    expect(calls(t, 'reservation', 'getReservation').at(-1)!.request).toEqual({reservationId: RES_ID});
    const c = calls(t, 'payment', 'getPaymentForReservation').at(-1)!;
    expect(c.request).toEqual({reservationId: RES_ID});
    expect(c.context).toMatchObject({tenantId: PROVIDER_ID, actor: {id: CONSUMER_ID, role: 'CONSUMER'}});
    expect((await get(`/api/reservations/${RES_ID}/payment`, COOKIE.provider)).status).toBe(200);
    expect((await get(`/api/reservations/${RES_ID}/payment`)).status).toBe(401);
  });

  it('no payment yet -> 404 PAYMENT_NOT_READY; reservation not visible -> 404 NOT_FOUND without calling Payment', async () => {
    const t2 = await createTestApp({
      reservation: {
        getReservation: (req: any) => {
          if (req.reservationId === 'hidden') throw new AppError('NOT_FOUND', 'Reservation not found');
          return reservationMsg();
        },
      },
      payment: {
        getPaymentForReservation: () => {
          throw new AppError('NOT_FOUND', 'Payment not found');
        },
      },
    });
    try {
      const nr = await t2.http.get(`/api/reservations/${RES_ID}/payment`).set('Cookie', COOKIE.consumer);
      expect(nr.status).toBe(404);
      expect(nr.body.error).toBe('PAYMENT_NOT_READY');
      const hidden = await t2.http.get('/api/reservations/hidden/payment').set('Cookie', COOKIE.consumer);
      expect(hidden.body).toEqual({error: 'NOT_FOUND', message: 'Reservation not found'});
      expect(t2.fakes.payment.callsTo('getPaymentForReservation')).toHaveLength(1);
    } finally {
      await closeTestApp(t2);
    }
  });
});

describe('request ids', () => {
  it('echoes a valid X-Request-Id, generates one otherwise, and propagates both ids to services', async () => {
    const id = randomUUID();
    const res = await t.http.get('/api/accounts/me').set('Cookie', COOKIE.consumer).set('X-Request-Id', id);
    expect(res.headers['x-request-id']).toBe(id);
    const c = calls(t, 'auth', 'getAccount').at(-1)!;
    expect(c.context.requestId).toBe(id);
    expect(c.context.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    const other = await t.http.get('/api/health').set('X-Request-Id', 'not a uuid');
    expect(other.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(other.headers['x-request-id']).not.toBe('not a uuid');
    const a = await t.http.get('/api/health');
    const b = await t.http.get('/api/health');
    expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id']);
  });
});
