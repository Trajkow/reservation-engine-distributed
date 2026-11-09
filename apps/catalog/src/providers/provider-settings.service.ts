import {Injectable} from '@nestjs/common';
import type {catalog} from '@rd/proto';
import {AppError, isUniqueViolation, TenantTx} from '@rd/service-kit';
import {PrismaService, type Tx} from '../prisma.js';
import {settingsSelect, toProvider, toSettings} from './mappers.js';
import {createProviderSchema, parseInput, updateSettingsSchema, type UpdateSettingsDto} from './validation.js';

const DEFAULT_FEE_DESCRIPTION = 'Platform fee';

/** `provider` is not RLS-protected, so plain Prisma, always filtered by the actor's own id. */
@Injectable()
export class ProviderSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantTx<Tx>,
  ) {}

  /**
   * Idempotent on `providerId`: same id + same slug returns the existing provider. A slug owned by another id is
   * `SLUG_TAKEN`; the same id with a different slug is a `CONFLICT`. Inserts the default fee (0) in the same transaction.
   */
  async create(req: catalog.CreateProviderRequest): Promise<catalog.Provider> {
    const dto = parseInput(createProviderSchema, req);
    try {
      return await this.createOnce(dto);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Lost a race (same id or same slug inserted concurrently): the failed transaction rolled back, look again.
      return this.resolveExisting(dto);
    }
  }

  private createOnce(dto: {providerId: string; slug: string; timeZone: string; displayName: string}) {
    return this.tenant.run(dto.providerId, async (tx) => {
      const existing = await tx.provider.findUnique({where: {id: dto.providerId}});
      if (existing) {
        this.assertSameSlug(existing.slug, dto.slug);
        const fee = await tx.fee.findFirst({select: {id: true}});
        if (!fee) {
          await tx.fee.create({data: {providerId: dto.providerId, amount: 0, description: DEFAULT_FEE_DESCRIPTION}});
        }
        return toProvider(existing);
      }
      const slugOwner = await tx.provider.findUnique({where: {slug: dto.slug}, select: {id: true}});
      if (slugOwner) throw new AppError('SLUG_TAKEN', 'This slug is already in use');

      const created = await tx.provider.create({
        data: {id: dto.providerId, slug: dto.slug, timeZone: dto.timeZone, displayName: dto.displayName},
      });
      await tx.fee.create({data: {providerId: dto.providerId, amount: 0, description: DEFAULT_FEE_DESCRIPTION}});
      return toProvider(created);
    });
  }

  private async resolveExisting(dto: {providerId: string; slug: string}) {
    const existing = await this.prisma.provider.findUnique({where: {id: dto.providerId}});
    if (existing) {
      this.assertSameSlug(existing.slug, dto.slug);
      return toProvider(existing);
    }
    throw new AppError('SLUG_TAKEN', 'This slug is already in use');
  }

  private assertSameSlug(existing: string, requested: string) {
    if (existing !== requested) throw new AppError('CONFLICT', 'This provider already exists with a different slug');
  }

  async get(providerId: string): Promise<catalog.Provider> {
    const p = await this.prisma.provider.findUnique({where: {id: providerId}});
    if (!p) throw new AppError('NOT_FOUND', 'Provider not found');
    return toProvider(p);
  }

  async getBySlug(slug: string): Promise<catalog.Provider> {
    const p = await this.prisma.provider.findUnique({where: {slug}});
    if (!p) throw new AppError('NOT_FOUND', 'Provider not found');
    return toProvider(p);
  }

  async getSettings(providerId: string): Promise<catalog.Settings> {
    const p = await this.prisma.provider.findUnique({where: {id: providerId}, select: settingsSelect});
    if (!p) throw new AppError('NOT_FOUND', 'Provider not found');
    return toSettings(p);
  }

  async update(req: catalog.UpdateSettingsRequest): Promise<catalog.Settings> {
    if (req.clearBio && req.bio !== undefined) {
      throw new AppError('VALIDATION_FAILED', 'Request validation failed', 400, {
        issues: [{path: ['bio'], message: 'bio and clearBio are mutually exclusive'}],
      });
    }
    // unset optional = unchanged; clearBio = the monolith's `bio: null`
    const candidate = {
      slug: req.slug,
      bio: req.clearBio ? null : req.bio,
      timeZone: req.timeZone,
      cancellationCutoffMinutes: req.cancellationCutoffMinutes,
      minNoticeMinutes: req.minNoticeMinutes,
      maxAdvanceDays: req.maxAdvanceDays,
      pendingHoldMinutes: req.pendingHoldMinutes,
      autoConfirm: req.autoConfirm,
    };
    const dto: UpdateSettingsDto = parseInput(
      updateSettingsSchema,
      Object.fromEntries(Object.entries(candidate).filter(([, v]) => v !== undefined)),
    );
    try {
      return toSettings(await this.prisma.provider.update({where: {id: req.providerId}, data: dto, select: settingsSelect}));
    } catch (err) {
      if (dto.slug && isUniqueViolation(err)) throw new AppError('SLUG_TAKEN', 'This slug is already in use');
      throw err;
    }
  }
}
