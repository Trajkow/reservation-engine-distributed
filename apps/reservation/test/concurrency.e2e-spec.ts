import {randomUUID} from 'node:crypto';
import {toTimestamp} from '@rd/proto';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {consumer, startHarness, type Harness} from './harness.js';
import {activeCount, book, cancel, dbRow, setupProvider} from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.stop());

const settle = <T>(ps: Promise<T>[]) => Promise.allSettled(ps);
const codeOf = (r: PromiseSettledResult<unknown>) => (r.status === 'rejected' ? (r.reason as {code: string}).code : 'OK');

describe('reservation concurrency', () => {
  it('10 consumers booking the same slot in parallel: exactly one wins, no double booking', async () => {
    const s = setupProvider(h);
    const results = await settle(Array.from({length: 10}, () => book(h, s, consumer(), s.at('09:00'))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const codes = results.map(codeOf).filter((c) => c !== 'OK');
    expect(codes).toHaveLength(9);
    for (const c of codes) expect(['SLOT_TAKEN', 'SLOT_UNAVAILABLE']).toContain(c);
    expect(await activeCount(h, s.p.id)).toBe(1);
  });

  it('10 consumers booking overlapping windows: never two overlapping active reservations', async () => {
    const s = setupProvider(h);
    const starts = ['09:00', '09:15', '09:30', '09:45', '10:00', '10:15', '10:30', '10:45', '11:00', '09:00'];
    const results = await settle(starts.map((t) => book(h, s, consumer(), s.at(t))));
    for (const r of results) expect(['OK', 'SLOT_TAKEN', 'SLOT_UNAVAILABLE']).toContain(codeOf(r));
    const overlaps = await h.admin.query(
      `SELECT count(*)::int AS n FROM reservation.reservation a JOIN reservation.reservation b
         ON a.provider_id = b.provider_id AND a.id < b.id AND a.booking_window && b.booking_window
       WHERE a.provider_id = $1 AND a.status IN ('PENDING','CONFIRMED') AND b.status IN ('PENDING','CONFIRMED')`,
      [s.p.id],
    );
    expect(overlaps.rows[0].n).toBe(0);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
  });

  it('the same consumer and key sent 5 times in parallel creates one reservation; all replies carry one id', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const key = randomUUID();
    const results = await Promise.all(Array.from({length: 5}, () => book(h, s, c, s.at('09:00'), {idempotencyKey: key})));
    expect(results.map((r) => r.httpStatus)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.reservation!.id)).size).toBe(1);
    expect(await activeCount(h, s.p.id)).toBe(1);
    const events = await h.admin.query(`SELECT count(*)::int AS n FROM reservation.outbox WHERE payload->'payload'->>'reservationId' = $1`, [results[0].reservation!.id]);
    expect(events.rows[0].n).toBe(1);
  });

  it('a booking starting inside another booking\'s buffer is rejected; right after the buffer it is allowed', async () => {
    const s = setupProvider(h, {duration: 30, bufferMinutes: 15});
    await book(h, s, consumer(), s.at('09:00')); // window 09:00-09:45
    const inside = await settle([book(h, s, consumer(), s.at('09:30'))]);
    expect(codeOf(inside[0])).toBe('SLOT_UNAVAILABLE');
    await book(h, s, consumer(), s.at('09:45'));
  });

  it('the database itself rejects overlaps even when the application check is bypassed (buffer included)', async () => {
    const s = setupProvider(h, {duration: 30, bufferMinutes: 15});
    const c = consumer();
    const r = (await book(h, s, c, s.at('09:00'))).reservation!;
    expect(r.id).toBeTruthy();
    await expect(
      h.admin.query(
        `INSERT INTO reservation.reservation (id, provider_id, consumer_id, provider_slug, provider_name, booking_window, price, status)
         VALUES ($1, $2, $3, 'x', 'x', tstzrange($4::timestamptz, $5::timestamptz, '[)'), 1, 'CONFIRMED')`,
        [randomUUID(), s.p.id, c.id, s.at('09:30'), s.at('10:00')],
      ),
    ).rejects.toMatchObject({code: '23P01'});
  });

  it('parallel cancel by consumer and provider (different keys): exactly one wins, the loser gets INVALID_STATE', async () => {
    const s = setupProvider(h);
    const c = consumer();
    const id = (await book(h, s, c, s.at('09:00'))).reservation!.id;
    const results = await settle([cancel(h, c, id), cancel(h, s.prov, id)]);
    expect(results.map(codeOf).sort()).toEqual(['INVALID_STATE', 'OK']);
    expect((await dbRow(h, id)).status).toBe('CANCELLED');
    const events = await h.admin.query(`SELECT count(*)::int AS n FROM reservation.outbox WHERE routing_key = 'reservation.cancelled' AND payload->'payload'->>'reservationId' = $1`, [id]);
    expect(events.rows[0].n).toBe(1);
  });

  it('parallel cancel and confirm on one PENDING reservation always ends in CANCELLED, never a 5xx', async () => {
    for (let i = 0; i < 5; i++) {
      const s = setupProvider(h, {autoConfirm: false});
      const c = consumer();
      const id = (await book(h, s, c, s.at('09:00'))).reservation!.id;
      const [cancelled, confirmed] = await settle([cancel(h, c, id), h.as(s.prov).confirmReservation({providerId: s.p.id, reservationId: id})]);
      expect(codeOf(cancelled)).toBe('OK');
      expect(['OK', 'INVALID_STATE']).toContain(codeOf(confirmed));
      expect((await dbRow(h, id)).status).toBe('CANCELLED');
    }
  });

  it('parallel confirm requests on one PENDING reservation: exactly one succeeds', async () => {
    const s = setupProvider(h, {autoConfirm: false});
    const id = (await book(h, s, consumer(), s.at('09:00'))).reservation!.id;
    const results = await settle(Array.from({length: 4}, () => h.as(s.prov).confirmReservation({providerId: s.p.id, reservationId: id})));
    expect(results.map(codeOf).sort()).toEqual(['INVALID_STATE', 'INVALID_STATE', 'INVALID_STATE', 'OK']);
  });
});

void toTimestamp;
