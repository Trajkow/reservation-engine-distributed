import {Inject, Injectable} from '@nestjs/common';
import {makeEvent} from '@rd/contracts';
import type {catalog} from '@rd/proto';
import {AppError, currentContext, isUniqueViolation, Outbox, type GrpcClient} from '@rd/service-kit';
import {PrismaService} from '../prisma.js';
import {type OnboardingDto, type UpdateProfileDto} from './dto.js';

export const CATALOG_CLIENT = Symbol('CATALOG_CLIENT');
export type CatalogClient = Pick<GrpcClient<catalog.CatalogServiceClient>, 'createProvider'>;

export type Role = 'PROVIDER' | 'CONSUMER' | 'ADMIN';

/** The monolith's `Actor`. */
export type Actor = {userId: string; role: Role | null; providerId?: string; consumerId?: string};

export type AccountView = {
  userId: string;
  name: string;
  email: string;
  role: Role | null;
  providerId?: string;
  consumer?: {dateOfBirth: string | null};
};

const actorFor = (userId: string, role: Role | null): Actor => {
  if (role === 'PROVIDER') return {userId, role, providerId: userId};
  if (role === 'CONSUMER') return {userId, role, consumerId: userId};
  return {userId, role};
};

@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: Outbox,
    @Inject(CATALOG_CLIENT) private readonly catalog: CatalogClient,
  ) {}

  /** Role of an account (`auth.account_role`), null before onboarding. */
  async roleOf(userId: string): Promise<Role | null> {
    const row = await this.prisma.accountRole.findUnique({where: {userId}, select: {role: true}});
    return (row?.role as Role | undefined) ?? null;
  }

  /**
   * Onboarding mini-saga (the Provider row lives in catalog):
   *   1. role already set -> ROLE_ALREADY_SET (fast path; re-checked under a lock in step 3)
   *   2. PROVIDER: Catalog.CreateProvider (idempotent; SLUG_TAKEN / UPSTREAM_UNAVAILABLE pass through, nothing written here)
   *   3. one transaction: lock + re-check the role, insert account_role (+ consumer) and the `account.onboarded` outbox row.
   * If step 3 fails after step 2 the catalog row is harmless and a retry is idempotent.
   */
  async onboard(userId: string, dto: OnboardingDto): Promise<Actor> {
    const user = await this.prisma.user.findUnique({where: {id: userId}, select: {name: true, email: true}});
    if (!user) throw new AppError('NOT_FOUND', 'Account not found');
    if (await this.roleOf(userId)) throw new AppError('ROLE_ALREADY_SET', 'This account already has a role');

    if (dto.role === 'PROVIDER') {
      await this.catalog.createProvider({providerId: userId, slug: dto.slug, timeZone: dto.timeZone, displayName: user.name});
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        // Serialise concurrent onboarding of the same user so two roles can't both be created.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
        const existing = await tx.accountRole.findUnique({where: {userId}, select: {userId: true}});
        if (existing) throw new AppError('ROLE_ALREADY_SET', 'This account already has a role');

        await tx.accountRole.create({data: {userId, role: dto.role}});
        if (dto.role === 'CONSUMER') await tx.consumer.create({data: {id: userId}});
        await this.outbox.add(
          tx,
          makeEvent(
            'account.onboarded',
            {userId, role: dto.role, name: user.name, email: user.email},
            {correlationId: currentContext().correlationId, tenantId: ''},
          ),
        );
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('ROLE_ALREADY_SET', 'This account already has a role');
      throw err;
    }
    return actorFor(userId, dto.role);
  }

  /** The account without the provider part (slug/timeZone), which the gateway composes from Catalog.GetProvider. */
  async getAccount(userId: string): Promise<AccountView> {
    const user = await this.prisma.user.findUnique({
      where: {id: userId},
      select: {name: true, email: true, accountRole: {select: {role: true}}, consumer: {select: {dateOfBirth: true}}},
    });
    if (!user) throw new AppError('NOT_FOUND', 'Account not found');
    const role = (user.accountRole?.role as Role | undefined) ?? null;
    return {
      userId,
      name: user.name,
      email: user.email,
      role,
      ...(role === 'PROVIDER' ? {providerId: userId} : {}),
      ...(role === 'CONSUMER' ? {consumer: {dateOfBirth: user.consumer?.dateOfBirth?.toISOString().slice(0, 10) ?? null}} : {}),
    };
  }

  /** Consumers edit their display name (`auth.user`) and date of birth (`consumer`) atomically. */
  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<AccountView> {
    await this.prisma.$transaction(async (tx) => {
      if (dto.name !== undefined) {
        await tx.user.update({where: {id: userId}, data: {name: dto.name}});
      }
      if (dto.dateOfBirth !== undefined) {
        await tx.consumer.update({
          where: {id: userId},
          data: {dateOfBirth: dto.dateOfBirth === null ? null : new Date(`${dto.dateOfBirth}T00:00:00.000Z`)},
        });
      }
    });
    return this.getAccount(userId);
  }

  /** Display names and emails keyed by consumer id; unknown ids are omitted. */
  async consumerNames(ids: string[]): Promise<{names: Record<string, string>; emails: Record<string, string>}> {
    const names: Record<string, string> = {};
    const emails: Record<string, string> = {};
    if (!ids.length) return {names, emails};
    const rows = await this.prisma.consumer.findMany({
      where: {id: {in: ids}},
      select: {id: true, user: {select: {name: true, email: true}}},
    });
    for (const row of rows) {
      names[row.id] = row.user.name;
      emails[row.id] = row.user.email;
    }
    return {names, emails};
  }
}
