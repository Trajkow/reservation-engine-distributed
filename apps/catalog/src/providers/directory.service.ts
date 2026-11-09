import {Injectable} from '@nestjs/common';
import type {catalog} from '@rd/proto';
import {AppError, TenantTx} from '@rd/service-kit';
import {PrismaService, type Tx} from '../prisma.js';
import {toService} from './mappers.js';
import {directoryQuerySchema, parseInput} from './validation.js';

@Injectable()
export class DirectoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantTx<Tx>,
  ) {}

  async list(req: catalog.ListProvidersRequest): Promise<catalog.ListProvidersResponse> {
    // page 0 / page_size 0 = defaults (1 / 20), max 50
    const {query, page, pageSize} = parseInput(directoryQuerySchema, {
      query: req.query,
      page: req.page?.page || 1,
      pageSize: req.page?.pageSize || 20,
    });
    const where = query
      ? {
          OR: [
            {slug: {contains: query, mode: 'insensitive' as const}},
            {displayName: {contains: query, mode: 'insensitive' as const}},
          ],
        }
      : {};
    const [rows, total] = await Promise.all([
      this.prisma.provider.findMany({
        where,
        orderBy: [{slug: 'asc'}],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {slug: true, bio: true, displayName: true},
      }),
      this.prisma.provider.count({where}),
    ]);
    return {
      items: rows.map((r) => ({slug: r.slug, name: r.displayName, bio: r.bio ?? undefined})),
      page: {page, pageSize, total},
    };
  }

  async getBySlug(slug: string): Promise<catalog.PublicProvider> {
    const provider = await this.prisma.provider.findUnique({where: {slug}});
    if (!provider) throw new AppError('NOT_FOUND', 'Provider not found');

    const services = await this.tenant.run(provider.id, (tx) =>
      tx.service.findMany({where: {archivedAt: null}, orderBy: [{createdAt: 'asc'}, {id: 'asc'}]}),
    );
    return {
      id: provider.id,
      slug: provider.slug,
      name: provider.displayName,
      bio: provider.bio ?? undefined,
      timeZone: provider.timeZone,
      // the public page does not expose archivedAt (all of these are non-archived)
      services: services.map((s) => ({...toService(s), archivedAt: undefined})),
    };
  }
}
