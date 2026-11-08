import {existsSync} from 'node:fs';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import {describe, expect, it} from 'vitest';
import {
  fromTimestamp,
  fromTimestampOpt,
  GRPC_SERVICE,
  LOADER_OPTIONS,
  PROTO_PACKAGE,
  protoPath,
  toTimestamp,
  type ProtoName,
} from './index.js';

const EXPECTED_RPCS: Record<string, string[]> = {
  auth: ['ValidateSession', 'Onboard', 'GetAccount', 'UpdateProfile', 'GetConsumerNames'],
  catalog: [
    'CreateProvider',
    'GetProvider',
    'GetProviderBySlug',
    'GetPublicProvider',
    'ListProviders',
    'GetSettings',
    'UpdateSettings',
    'ListServices',
    'CreateService',
    'UpdateService',
    'ArchiveService',
    'GetSchedule',
    'ReplaceSchedule',
    'ListExceptions',
    'CreateException',
    'DeleteException',
    'GetFee',
    'GetBookingContext',
  ],
  reservation: [
    'GetSlots',
    'CreateReservation',
    'CancelReservation',
    'RescheduleReservation',
    'ConfirmReservation',
    'MarkNoShow',
    'ListProviderReservations',
    'ListConsumerReservations',
    'GetReservation',
    'RateReservation',
    'ListRatings',
  ],
  payment: ['GetPaymentForReservation', 'ListLedger'],
  health: ['Check', 'Watch'],
};

function load(name: ProtoName) {
  const def = protoLoader.loadSync(protoPath(name), {...LOADER_OPTIONS, includeDirs: [...LOADER_OPTIONS.includeDirs]});
  return grpc.loadPackageDefinition(def);
}

describe('proto files', () => {
  it.each(Object.keys(EXPECTED_RPCS))('%s.proto loads and its service exists with every RPC', (name) => {
    expect(existsSync(protoPath(name as ProtoName))).toBe(true);
    const pkg = PROTO_PACKAGE[name as ProtoName].split('.').reduce<any>((o, k) => o[k], load(name as ProtoName));
    const serviceName = GRPC_SERVICE[name as keyof typeof GRPC_SERVICE];
    const ctor = pkg[serviceName];
    expect(ctor?.service, `${serviceName} in ${name}.proto`).toBeDefined();
    expect(Object.keys(ctor.service).sort()).toEqual([...EXPECTED_RPCS[name]].sort());
  });

  it('common.proto loads', () => {
    expect(() => load('common')).not.toThrow();
  });
});

describe('Timestamp helpers', () => {
  it('round-trips milliseconds', () => {
    const d = new Date('2026-12-10T09:30:00.123Z');
    expect(toTimestamp(d)).toEqual({seconds: Math.floor(d.getTime() / 1000), nanos: 123_000_000});
    expect(fromTimestamp(toTimestamp(d)).toISOString()).toBe('2026-12-10T09:30:00.123Z');
    expect(fromTimestamp(toTimestamp('2026-12-10T09:30:00+01:00')).toISOString()).toBe('2026-12-10T08:30:00.000Z');
  });
  it('handles pre-epoch instants and unset values', () => {
    const d = new Date('1969-12-31T23:59:59.500Z');
    expect(fromTimestamp(toTimestamp(d)).getTime()).toBe(d.getTime());
    expect(fromTimestampOpt(null)).toBeUndefined();
    expect(() => toTimestamp('nope')).toThrow(RangeError);
  });
});
