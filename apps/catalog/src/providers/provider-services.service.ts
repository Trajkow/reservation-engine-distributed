import {Injectable} from '@nestjs/common';
import type {catalog} from '@rd/proto';
import {AppError, TenantTx} from '@rd/service-kit';
import type {Tx} from '../prisma.js';
import {toService} from './mappers.js';
import {createServiceSchema, parseInput, updateServiceSchema} from './validation.js';

const notFound = () => new AppError('NOT_FOUND', 'Service not found');

@Injectable()
export class ProviderServicesService {
  constructor(private readonly tenant: TenantTx<Tx>) {}

  list(providerId: string, includeArchived: boolean): Promise<catalog.Service[]> {
    return this.tenant.run(providerId, async (tx) => {
      const rows = await tx.service.findMany({
        where: includeArchived ? {} : {archivedAt: null},
        orderBy: [{createdAt: 'asc'}, {id: 'asc'}],
      });
      return rows.map(toService);
    });
  }

  create(req: catalog.CreateServiceRequest): Promise<catalog.Service> {
    // unset optionals become `undefined` so the zod defaults apply (EUR, 0, FREE)
    const dto = parseInput(createServiceSchema, {
      title: req.title,
      price: req.price,
      currency: req.currency,
      duration: req.duration,
      bufferMinutes: req.bufferMinutes,
      paymentMode: req.paymentMode,
    });
    return this.tenant.run(req.providerId, async (tx) => toService(await tx.service.create({data: {...dto, providerId: req.providerId}})));
  }

  update(req: catalog.UpdateServiceRequest): Promise<catalog.Service> {
    const candidate = {
      title: req.title,
      price: req.price,
      currency: req.currency,
      duration: req.duration,
      bufferMinutes: req.bufferMinutes,
      paymentMode: req.paymentMode,
    };
    const dto = parseInput(updateServiceSchema, Object.fromEntries(Object.entries(candidate).filter(([, v]) => v !== undefined)));
    return this.tenant.run(req.providerId, async (tx) => {
      // RLS hides other providers' rows, so "not mine" and "missing" are both 404.
      const existing = await tx.service.findUnique({where: {id: req.id}});
      if (!existing) throw notFound();
      if (existing.archivedAt) throw new AppError('SERVICE_ARCHIVED', 'Archived services cannot be edited');
      return toService(await tx.service.update({where: {id: req.id}, data: dto}));
    });
  }

  archive(providerId: string, id: string): Promise<catalog.Service> {
    return this.tenant.run(providerId, async (tx) => {
      const existing = await tx.service.findUnique({where: {id}});
      if (!existing) throw notFound();
      if (existing.archivedAt) return toService(existing);
      return toService(await tx.service.update({where: {id}, data: {archivedAt: new Date()}}));
    });
  }
}
