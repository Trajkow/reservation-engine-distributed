import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {
  EVENT_TYPES,
  InvalidEventError,
  makeEvent,
  NO_TENANT,
  parseEnvelope,
  parseEvent,
  RoutingKey,
} from './index.js';

const catalogPath = join(dirname(fileURLToPath(import.meta.url)), '../../../docs/architecture/event-catalog.md');
const examples = [...readFileSync(catalogPath, 'utf8').matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));

const correlationId = randomUUID();

describe('event catalog examples', () => {
  it('has one example per routing key', () => {
    expect(examples.map((e) => e.type).sort()).toEqual([...EVENT_TYPES].sort());
    expect(EVENT_TYPES).toHaveLength(9);
  });

  it.each(examples.map((e) => [e.type, e]))('%s example parses', (_type, example) => {
    expect(parseEvent(example)).toMatchObject({type: example.type, payload: example.payload});
  });
});

describe('parseEvent', () => {
  const valid = () => structuredClone(examples.find((e) => e.type === RoutingKey.PaymentSucceeded));

  it('rejects a wrong payload', () => {
    const e = valid();
    e.payload.amount = '15';
    expect(() => parseEvent(e)).toThrow(InvalidEventError);
    e.payload.amount = '15.00';
    delete e.payload.paymentId;
    expect(() => parseEvent(e)).toThrow(/INVALID_PAYLOAD|Invalid payment.succeeded/);
  });

  it('rejects an unknown type with UNKNOWN_TYPE, but parseEnvelope still accepts it', () => {
    const e = {...valid(), type: 'payment.exploded'};
    expect(() => parseEvent(e)).toThrow(expect.objectContaining({reason: 'UNKNOWN_TYPE'}));
    expect(parseEnvelope(e).type).toBe('payment.exploded');
  });

  it('rejects a bad envelope', () => {
    expect(() => parseEvent({...valid(), id: 'not-a-uuid'})).toThrow(expect.objectContaining({reason: 'INVALID_ENVELOPE'}));
    expect(() => parseEvent({...valid(), occurredAt: 'yesterday'})).toThrow(InvalidEventError);
    expect(() => parseEvent('{nope')).toThrow(expect.objectContaining({reason: 'INVALID_ENVELOPE'}));
    expect(() => parseEvent({...valid(), version: 0})).toThrow(InvalidEventError);
  });

  it('rejects an unsupported version', () => {
    expect(() => parseEvent({...valid(), version: 2})).toThrow(expect.objectContaining({reason: 'UNSUPPORTED_VERSION'}));
  });

  it('accepts a JSON string and a Buffer', () => {
    const json = JSON.stringify(valid());
    expect(parseEvent(json).type).toBe('payment.succeeded');
    expect(parseEvent(Buffer.from(json)).type).toBe('payment.succeeded');
  });

  it('enforces the tenantId rule: empty for account.onboarded, non-empty for everything else', () => {
    expect(() => parseEvent({...valid(), tenantId: ''})).toThrow(InvalidEventError);
    const onboarded = structuredClone(examples.find((e) => e.type === RoutingKey.AccountOnboarded));
    expect(parseEvent(onboarded).tenantId).toBe(NO_TENANT);
    expect(() => parseEvent({...onboarded, tenantId: 'prov_1'})).toThrow(InvalidEventError);
  });
});

describe('makeEvent', () => {
  it('fills id, version and occurredAt and validates the payload', () => {
    const event = makeEvent(
      RoutingKey.ReservationExpired,
      {reservationId: 'r1', providerId: 'p1'},
      {correlationId, tenantId: 'p1'},
    );
    expect(event).toMatchObject({type: 'reservation.expired', version: 1, correlationId, tenantId: 'p1'});
    expect(event.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(event.occurredAt).toISOString()).toBe(event.occurredAt);
    expect(parseEvent(event)).toEqual(event);
  });

  it('throws on an invalid payload or tenantId', () => {
    expect(() =>
      makeEvent(RoutingKey.PaymentFailed, {paymentId: 'p'} as never, {correlationId, tenantId: 'p1'}),
    ).toThrow(InvalidEventError);
    expect(() =>
      makeEvent(RoutingKey.ReservationExpired, {reservationId: 'r', providerId: 'p'}, {correlationId, tenantId: ''}),
    ).toThrow(InvalidEventError);
  });

  it('account.onboarded uses the empty tenantId', () => {
    const e = makeEvent(
      RoutingKey.AccountOnboarded,
      {userId: 'u1', role: 'CONSUMER', name: 'N', email: 'n@example.com'},
      {correlationId, tenantId: NO_TENANT},
    );
    expect(e.tenantId).toBe('');
  });
});
