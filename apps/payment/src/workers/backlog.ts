import type {HealthDetail} from '@rd/service-kit/nest';
import type {PrismaService} from '../prisma.js';

type Backlog = {pending_checkouts: bigint; pending_refunds: bigint; submitted_refunds: bigint};

const read = async (prisma: PrismaService) => {
  const [r] = await prisma.$queryRawUnsafe<Backlog[]>(`SELECT * FROM "payment".worker_backlog()`);
  return r;
};

/**
 * `GET /health` details, like the outbox lag: payments still waiting for a checkout session, refunds still waiting to
 * be submitted (`pendingRefunds`) and submitted ones waiting for the provider's webhook (`awaitingRefundWebhook`).
 * Never affects the status code.
 */
export const workerDetails = (prisma: PrismaService): HealthDetail[] => [
  {name: 'pendingCheckouts', get: async () => Number((await read(prisma)).pending_checkouts)},
  {name: 'pendingRefunds', get: async () => Number((await read(prisma)).pending_refunds)},
  {name: 'awaitingRefundWebhook', get: async () => Number((await read(prisma)).submitted_refunds)},
];
