/**
 * Latency snapshot through the gateway: 100 slot requests and 100 bookings, p50/p95, plus the catalog call on its own.
 *
 *   pnpm bench:latency                       # needs `pnpm stack:up` (normal mode); takes about 12 minutes
 *   BASE=http://localhost:3000 pnpm bench:latency --slots 100 --bookings 100
 *
 * Why it is slow on purpose: the gateway rate limits slot search to 60/min per IP and bookings to 10/min per account
 * (`apps/gateway/src/rate-limit.ts`), and 429 answers would distort the numbers. The script paces itself under both
 * limits (a slot request every 1.1 s, a booking every 6.2 s) instead of turning the limits off, so the measured
 * stack is the production-like one. It creates one fresh Provider + Consumer (2 of the 10 sign-ups/hour/IP).
 *
 * The "share spent in the catalog call" is measured separately: the reservation service does not log per call, so the
 * script times `CatalogService.GetBookingContext` (the one catalog call that slot search and booking make) directly on
 * the published catalog gRPC port (`CATALOG_GRPC_URL`, default localhost:50052) with the same request, and divides.
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createGrpcClient } from '@rd/service-kit';
import type { catalog } from '@rd/proto';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const ORIGIN = process.env.DEMO_ORIGIN ?? 'http://localhost:3001';
const CATALOG_GRPC_URL = process.env.CATALOG_GRPC_URL ?? 'localhost:50052';
const PASSWORD = 'bench-password-123';

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? Number(process.argv[i + 1]) : fallback;
  if (!Number.isInteger(value) || value < 1)
    throw new Error(`--${name} must be a positive integer`);
  return value;
}
const SLOT_REQUESTS = arg('slots', 100);
const BOOKINGS = arg('bookings', 100);
const SLOT_GAP_MS = 1100;
const BOOKING_GAP_MS = 6200;

// ---- tiny HTTP client with a cookie jar

class Client {
  private cookies = new Map<string, string>();
  async call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const start = performance.now();
    const res = await fetch(BASE + path, {
      method,
      headers: {
        origin: ORIGIN,
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const ms = performance.now() - start;
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const eq = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, eq), pair!.slice(eq + 1));
    }
    return {
      status: res.status,
      ms,
      json: text ? (JSON.parse(text) as any) : undefined,
    };
  }
  async ok(want: number, method: string, path: string, body?: unknown) {
    const r = await this.call(method, path, body);
    if (r.status !== want)
      throw new Error(
        `${method} ${path}: expected ${want}, got ${r.status}: ${JSON.stringify(r.json)}`,
      );
    return r.json;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (sorted: number[], p: number) =>
  sorted[
    Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  ]!;
function stats(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return {
    n: s.length,
    min: s[0]!,
    p50: percentile(s, 50),
    p95: percentile(s, 95),
    max: s[s.length - 1]!,
    mean,
  };
}
const fmt = (n: number) => n.toFixed(1);

// ---- setup: one fresh Provider (FREE 15 min service, open every day 09:00-17:00) and one Consumer

const run = `bench${Date.now()}`;
const provider = new Client();
const consumer = new Client();

async function setup() {
  await provider.ok(200, 'POST', '/api/auth/sign-up/email', {
    name: 'Bench Studio',
    email: `${run}-p@bench.test`,
    password: PASSWORD,
  });
  await provider.ok(201, 'POST', '/api/accounts/onboarding', {
    role: 'PROVIDER',
    slug: run,
    timeZone: 'UTC',
  });
  await provider.ok(
    200,
    'PUT',
    '/api/provider/schedule',
    [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
      dayOfWeek,
      start: '09:00',
      end: '17:00',
    })),
  );
  await provider.ok(200, 'PATCH', '/api/provider/settings', {
    autoConfirm: true,
    minNoticeMinutes: 0,
    cancellationCutoffMinutes: 0,
    pendingHoldMinutes: 15,
  });
  const service = await provider.ok(201, 'POST', '/api/provider/services', {
    title: 'Bench cut',
    price: '20.00',
    duration: 15,
    bufferMinutes: 0,
    currency: 'EUR',
    paymentMode: 'FREE',
  });
  await consumer.ok(200, 'POST', '/api/auth/sign-up/email', {
    name: 'Bench Consumer',
    email: `${run}-c@bench.test`,
    password: PASSWORD,
  });
  await consumer.ok(201, 'POST', '/api/accounts/onboarding', {
    role: 'CONSUMER',
  });
  return service.id as string;
}

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function main() {
  console.log(
    `Gateway ${BASE}, ${SLOT_REQUESTS} slot requests, ${BOOKINGS} bookings (paced under the rate limits)\n`,
  );
  const serviceId = await setup();
  const slotsPath = (offset: number) =>
    `/api/providers/${run}/slots?serviceIds=${serviceId}&from=${day(offset)}&to=${day(offset)}`;

  // 1. slot requests: one day each (about 32 slots in the response), rotating over 10 days
  const slotMs: number[] = [];
  let slotsPerResponse = 0;
  for (let i = 0; i < SLOT_REQUESTS; i++) {
    const r = await consumer.call('GET', slotsPath(2 + (i % 10)));
    if (r.status !== 200)
      throw new Error(`slots: ${r.status} ${JSON.stringify(r.json)}`);
    slotsPerResponse = r.json.slots.length;
    slotMs.push(r.ms);
    await sleep(SLOT_GAP_MS);
  }

  // 2. bookings: distinct free slots over the next days, one every 6.2 s
  const free: string[] = [];
  for (let offset = 2; free.length < BOOKINGS; offset++) {
    const r = await consumer.ok(200, 'GET', slotsPath(offset));
    free.push(...r.slots.map((s: { startAt: string }) => s.startAt));
    await sleep(SLOT_GAP_MS);
  }
  const bookMs: number[] = [];
  for (let i = 0; i < BOOKINGS; i++) {
    const r = await consumer.call(
      'POST',
      `/api/providers/${run}/reservations`,
      { serviceIds: [serviceId], startAt: free[i] },
      { 'idempotency-key': randomUUID() },
    );
    if (r.status !== 201)
      throw new Error(
        `booking ${i + 1}: expected 201, got ${r.status} ${JSON.stringify(r.json)}`,
      );
    bookMs.push(r.ms);
    if (i < BOOKINGS - 1) await sleep(BOOKING_GAP_MS);
  }

  // 3. the catalog call alone (the same GetBookingContext that slot search and booking make)
  const client = createGrpcClient<catalog.CatalogServiceClient>(
    'catalog',
    CATALOG_GRPC_URL,
  );
  const providerId = (await client.getProviderBySlug({ slug: run })).id;
  const catalogMs: number[] = [];
  {
    for (let i = 0; i < 20; i++)
      await client.getBookingContext({ providerId, serviceIds: [serviceId] }); // warm-up
    for (let i = 0; i < 100; i++) {
      const t = performance.now();
      await client.getBookingContext({ providerId, serviceIds: [serviceId] });
      catalogMs.push(performance.now() - t);
    }
  }

  const rows = [
    ['GET slots (1 day, ' + slotsPerResponse + ' slots)', stats(slotMs)],
    ['POST reservation (FREE, auto-confirm)', stats(bookMs)],
    ...(catalogMs.length
      ? [['Catalog.GetBookingContext (direct gRPC)', stats(catalogMs)] as const]
      : []),
  ] as const;
  console.log('| Request | n | min ms | p50 ms | p95 ms | max ms | mean ms |');
  console.log('|---|---:|---:|---:|---:|---:|---:|');
  for (const [name, s] of rows) {
    console.log(
      `| ${name} | ${s.n} | ${fmt(s.min)} | ${fmt(s.p50)} | ${fmt(s.p95)} | ${fmt(s.max)} | ${fmt(s.mean)} |`,
    );
  }
  if (catalogMs.length) {
    const c = stats(catalogMs);
    const share = (s: ReturnType<typeof stats>) =>
      `${((c.p50 / s.p50) * 100).toFixed(0)}%`;
    console.log(
      `\nCatalog call share of p50: slots ${share(stats(slotMs))}, booking ${share(stats(bookMs))}.`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
