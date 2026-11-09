/**
 * JSON vs Protobuf: size and encode/decode time for one `reservation.held` event and one `BookingContext`.
 *
 *   pnpm bench                                   # 100 000 iterations x 5 rounds, prints a Markdown table
 *   pnpm bench --iterations 20000 --rounds 3 --json
 *
 * Protobuf = the (de)serializers proto-loader builds for grpc-js, i.e. exactly what a gRPC call runs
 * (`@rd/proto` has no ts-proto encoders: `outputEncodeMethods=false`). `BookingContext` is the real
 * `catalog.proto` message of `CatalogService.GetBookingContext`; `reservation.held` is not a proto message in the
 * system (events are JSON), so `bench.proto` mirrors the `@rd/contracts` envelope + payload field by field.
 */
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { loadSync, type ServiceDefinition } from '@grpc/proto-loader';
import { LOADER_OPTIONS, PROTO_DIR, protoPath, toTimestamp } from '@rd/proto';
import { makeEvent } from '@rd/contracts';

const BENCH_DIR = dirname(fileURLToPath(import.meta.url));

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? Number(process.argv[i + 1]) : fallback;
  if (!Number.isFinite(value) || value < 1)
    throw new Error(`--${name} must be a positive number`);
  return value;
}
const ITERATIONS = arg('iterations', 100_000);
const ROUNDS = arg('rounds', 5);
const AS_JSON = process.argv.includes('--json');

const definition = loadSync(
  [protoPath('catalog'), join(BENCH_DIR, 'bench.proto')],
  {
    ...LOADER_OPTIONS,
    includeDirs: [PROTO_DIR, BENCH_DIR],
  },
);
const heldMethod = (definition['rd.bench.v1.Bench'] as ServiceDefinition)[
  'Held'
]!;
const contextMethod = (
  definition['rd.catalog.v1.CatalogService'] as ServiceDefinition
)['GetBookingContext']!;

// ---- sample data (realistic sizes: uuids, 2-decimal money strings, ISO instants)

const uuid = (n: number) =>
  `0b6f1c2e-9a4d-4e8b-8f${String(n).padStart(2, '0')}-3c5d7e9f1a2b`;
const startAt = new Date('2026-12-14T10:00:00.000Z');
const expiresAt = new Date('2026-12-10T09:15:00.000Z');

const held = makeEvent(
  'reservation.held',
  {
    reservationId: uuid(1),
    providerId: uuid(2),
    consumerId: uuid(3),
    amount: '20.00',
    currency: 'EUR',
    feeId: uuid(4),
    feeAmount: '1.50',
    startAt: startAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  },
  {
    correlationId: uuid(5),
    tenantId: uuid(2),
    id: uuid(6),
    occurredAt: new Date('2026-12-10T09:00:00.000Z'),
  },
);
const heldProto = {
  ...held,
  occurredAt: toTimestamp(held.occurredAt),
  payload: {
    ...held.payload,
    startAt: toTimestamp(startAt),
    expiresAt: toTimestamp(expiresAt),
  },
};

const week = [1, 2, 3, 4, 5, 6, 0].map((d) => ({
  dayOfWeek: d,
  start: '09:00',
  end: '17:00',
}));
const exceptions = [10, 11, 12].map((d) => ({
  startAt: new Date(`2026-12-${d}T00:00:00.000Z`),
  endAt: new Date(`2026-12-${d}T23:59:00.000Z`),
}));
const context = {
  provider: {
    id: uuid(2),
    slug: 'demo-barber',
    name: 'Demo Barber',
    timeZone: 'Europe/Skopje',
    cancellationCutoffMinutes: 60,
    minNoticeMinutes: 30,
    maxAdvanceDays: 60,
    pendingHoldMinutes: 15,
    autoConfirm: true,
  },
  services: [
    {
      id: uuid(7),
      title: 'Haircut',
      price: '20.00',
      currency: 'EUR',
      duration: 30,
      bufferMinutes: 5,
      paymentMode: 'PAY_UPFRONT',
    },
    {
      id: uuid(8),
      title: 'Beard trim',
      price: '10.00',
      currency: 'EUR',
      duration: 15,
      bufferMinutes: 0,
      paymentMode: 'FREE',
    },
  ],
  schedule: week,
  fee: { id: uuid(4), amount: '1.50' },
};
const contextProto = {
  ...context,
  exceptions: exceptions.map((e) => ({
    startAt: toTimestamp(e.startAt),
    endAt: toTimestamp(e.endAt),
  })),
};
const contextJson = {
  ...context,
  exceptions: exceptions.map((e) => ({
    startAt: e.startAt.toISOString(),
    endAt: e.endAt.toISOString(),
  })),
};

// ---- measurement

type Codec = { encode: () => Buffer; decode: (buf: Buffer) => unknown };
const jsonCodec = (value: unknown): Codec => ({
  encode: () => Buffer.from(JSON.stringify(value)),
  decode: (buf) => JSON.parse(buf.toString('utf8')),
});
type Method = {
  requestSerialize: (v: never) => Buffer;
  requestDeserialize: (b: Buffer) => unknown;
  responseSerialize: (v: never) => Buffer;
  responseDeserialize: (b: Buffer) => unknown;
};
const protoCodec = (
  method: Method,
  value: unknown,
  side: 'request' | 'response',
): Codec => ({
  encode: () =>
    side === 'request'
      ? method.requestSerialize(value as never)
      : method.responseSerialize(value as never),
  decode: (buf) =>
    side === 'request'
      ? method.requestDeserialize(buf)
      : method.responseDeserialize(buf),
});

let sink = 0; // keeps the JIT from discarding the loops
function timeMs(fn: () => unknown): number {
  const start = performance.now();
  for (let i = 0; i < ITERATIONS; i++)
    sink += (fn() as { length?: number } | undefined)?.length ?? 1;
  return performance.now() - start;
}
const median = (xs: number[]) =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

function measure(codec: Codec) {
  const encoded = Buffer.from(codec.encode());
  timeMs(codec.encode); // warm-up
  timeMs(() => codec.decode(encoded));
  const enc: number[] = [];
  const dec: number[] = [];
  for (let r = 0; r < ROUNDS; r++) {
    enc.push(timeMs(codec.encode));
    dec.push(timeMs(() => codec.decode(encoded)));
  }
  const perOp = (ms: number) => Math.round((ms * 1e6) / ITERATIONS); // ns per operation
  return {
    bytes: encoded.length,
    gzipBytes: gzipSync(encoded).length,
    encodeNs: perOp(median(enc)),
    decodeNs: perOp(median(dec)),
  };
}

const HELD = 'reservation.held (envelope + payload)';
const CONTEXT = 'BookingContext (2 services, 7 intervals, 3 exceptions)';
const rows = [
  { message: HELD, format: 'JSON', ...measure(jsonCodec(held)) },
  {
    message: HELD,
    format: 'Protobuf',
    ...measure(
      protoCodec(heldMethod as unknown as Method, heldProto, 'request'),
    ),
  },
  { message: CONTEXT, format: 'JSON', ...measure(jsonCodec(contextJson)) },
  {
    message: CONTEXT,
    format: 'Protobuf',
    ...measure(
      protoCodec(contextMethod as unknown as Method, contextProto, 'response'),
    ),
  },
];
const out = {
  node: process.version,
  iterations: ITERATIONS,
  rounds: ROUNDS,
  rows,
};

if (AS_JSON) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(
    `Node ${out.node}, ${ITERATIONS} iterations x ${ROUNDS} rounds (median round), ns per operation\n`,
  );
  console.log(
    '| Message | Format | Bytes | Gzip bytes | Encode ns/op | Decode ns/op |',
  );
  console.log('|---|---|---:|---:|---:|---:|');
  for (const r of rows) {
    console.log(
      `| ${r.message} | ${r.format} | ${r.bytes} | ${r.gzipBytes} | ${r.encodeNs} | ${r.decodeNs} |`,
    );
  }
  for (const message of [HELD, CONTEXT]) {
    const [j, p] = rows.filter((r) => r.message === message) as [
      (typeof rows)[number],
      (typeof rows)[number],
    ];
    console.log(
      `\n${message}: Protobuf is ${((1 - p.bytes / j.bytes) * 100).toFixed(0)}% smaller; ` +
        `JSON/Protobuf time ratio: encode ${(j.encodeNs / p.encodeNs).toFixed(2)}x, decode ${(j.decodeNs / p.decodeNs).toFixed(2)}x.`,
    );
  }
}
if (sink === -1) console.error(sink);
