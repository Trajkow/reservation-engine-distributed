import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Transport, type GrpcOptions} from '@nestjs/microservices';
import * as auth from './generated/auth.js';
import * as catalog from './generated/catalog.js';
import * as common from './generated/common.js';
import * as health from './generated/health.js';
import * as payment from './generated/payment.js';
import * as reservation from './generated/reservation.js';
import type {Timestamp} from './generated/google/protobuf/timestamp.js';

export {auth, catalog, common, health, payment, reservation};
export type {Timestamp};

export type ProtoName = 'common' | 'auth' | 'catalog' | 'reservation' | 'payment' | 'health';

/** Directory that holds the shipped `.proto` files (also the proto-loader include dir for `import "common.proto"`). */
export const PROTO_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'proto');

/** Absolute path of a shipped `.proto` file, for Nest's `Transport.GRPC` `protoPath` option. */
export function protoPath(name: ProtoName): string {
  return join(PROTO_DIR, `${name}.proto`);
}

/** Protobuf package of each file. */
export const PROTO_PACKAGE = {
  common: 'rd.common.v1',
  auth: 'rd.auth.v1',
  catalog: 'rd.catalog.v1',
  reservation: 'rd.reservation.v1',
  payment: 'rd.payment.v1',
  health: 'grpc.health.v1',
} as const satisfies Record<ProtoName, string>;

/** gRPC service name of each service file (`health` is `Health`). */
export const GRPC_SERVICE = {
  auth: 'AuthService',
  catalog: 'CatalogService',
  reservation: 'ReservationService',
  payment: 'PaymentService',
  health: 'Health',
} as const;

/**
 * proto-loader options used by EVERY server, client and fake in this repo, so runtime values match the generated
 * types: camelCase fields, int64 as number, enums as their names, unset scalars as defaults, `oneof` fields visible.
 * Unset message fields (e.g. a Timestamp) arrive as `null`/absent; unset `optional` scalars are absent.
 */
export const LOADER_OPTIONS = {
  keepCase: false,
  longs: Number,
  enums: String,
  defaults: true,
  oneofs: true,
  arrays: true,
  objects: true,
  includeDirs: [PROTO_DIR],
};

/** Nest options for `app.connectMicroservice(...)`: the service's own proto plus the standard Health service. */
export function grpcServerOptions(name: Exclude<ProtoName, 'common' | 'health'>, url: string): GrpcOptions {
  return {
    transport: Transport.GRPC,
    options: {
      url,
      package: [PROTO_PACKAGE[name], PROTO_PACKAGE.health],
      protoPath: [protoPath(name), protoPath('health')],
      loader: {...LOADER_OPTIONS, includeDirs: [...LOADER_OPTIONS.includeDirs]},
    },
  };
}

// ---- google.protobuf.Timestamp <-> Date
// Over the wire (proto-loader) a Timestamp is {seconds, nanos}, not a Date, hence these helpers.

export function toTimestamp(value: Date | string | number): Timestamp {
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (Number.isNaN(ms)) throw new RangeError(`Invalid date: ${String(value)}`);
  const seconds = Math.floor(ms / 1000);
  return {seconds, nanos: (ms - seconds * 1000) * 1_000_000};
}

export function fromTimestamp(ts: Timestamp): Date {
  return new Date(Number(ts.seconds) * 1000 + Math.floor(ts.nanos / 1_000_000));
}

/** `null`/`undefined` (unset message field) -> `undefined`. */
export function fromTimestampOpt(ts: Timestamp | null | undefined): Date | undefined {
  return ts ? fromTimestamp(ts) : undefined;
}

export function toTimestampOpt(value: Date | string | number | null | undefined): Timestamp | undefined {
  return value === null || value === undefined ? undefined : toTimestamp(value);
}
