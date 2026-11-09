import {Injectable} from '@nestjs/common';
import {fromTimestampOpt, type catalog} from '@rd/proto';
import {AppError, TenantTx} from '@rd/service-kit';
import type {Tx} from '../prisma.js';
import {toException} from './mappers.js';
import {createExceptionSchema, listExceptionsQuerySchema, parseInput} from './validation.js';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ExceptionsService {
  constructor(private readonly tenant: TenantTx<Tx>) {}

  list(req: catalog.ListExceptionsRequest): Promise<catalog.ProviderException[]> {
    const q = parseInput(listExceptionsQuerySchema, {from: fromTimestampOpt(req.from), to: fromTimestampOpt(req.to)});
    const from = q.from ?? new Date();
    const to = q.to ?? new Date(from.getTime() + 90 * DAY_MS);
    return this.tenant.run(req.providerId, async (tx) => {
      // Overlapping [from, to)
      const rows = await tx.providerException.findMany({
        where: {endTime: {gt: from}, startTime: {lt: to}},
        orderBy: {startTime: 'asc'},
      });
      return rows.map(toException);
    });
  }

  create(req: catalog.CreateExceptionRequest): Promise<catalog.ProviderException> {
    const dto = parseInput(createExceptionSchema, {
      startAt: fromTimestampOpt(req.startAt),
      endAt: fromTimestampOpt(req.endAt),
      reason: req.reason,
    });
    return this.tenant.run(req.providerId, async (tx) =>
      toException(
        await tx.providerException.create({
          data: {providerId: req.providerId, startTime: dto.startAt, endTime: dto.endAt, reason: dto.reason},
        }),
      ),
    );
  }

  async remove(providerId: string, id: string): Promise<void> {
    const {count} = await this.tenant.run(providerId, (tx) => tx.providerException.deleteMany({where: {id}}));
    if (count === 0) throw new AppError('NOT_FOUND', 'Exception not found');
  }
}
