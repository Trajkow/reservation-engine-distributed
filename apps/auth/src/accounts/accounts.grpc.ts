import {Inject} from '@nestjs/common';
import {auth, common, toTimestamp} from '@rd/proto';
import {AppError, assertActsAsConsumer} from '@rd/service-kit';
import {GrpcController} from '@rd/service-kit/nest';
import {BETTER_AUTH, type BetterAuth} from '../auth/better-auth.js';
import {AccountsService, type AccountView, type Actor} from './accounts.service.js';
import {onboardingSchema, parseOrThrow, updateProfileSchema} from './dto.js';

const toActor = (a: Actor): common.Actor => ({
  userId: a.userId,
  ...(a.role ? {role: a.role as common.Role} : {}),
  ...(a.providerId ? {providerId: a.providerId} : {}),
  ...(a.consumerId ? {consumerId: a.consumerId} : {}),
}) as common.Actor;

const toAccount = (a: AccountView): auth.Account =>
  ({
    userId: a.userId,
    name: a.name,
    email: a.email,
    ...(a.role ? {role: a.role as common.Role} : {}),
    ...(a.providerId ? {providerId: a.providerId} : {}),
    ...(a.consumer ? {consumer: a.consumer.dateOfBirth ? {dateOfBirth: a.consumer.dateOfBirth} : {}} : {}),
  }) as auth.Account;

@GrpcController()
@auth.AuthServiceControllerMethods()
export class AccountsGrpcController implements auth.AuthServiceController {
  constructor(
    private readonly accounts: AccountsService,
    @Inject(BETTER_AUTH) private readonly betterAuth: BetterAuth,
  ) {}

  /** Raw `Cookie` header -> session + role. Invalid/expired/missing -> UNAUTHENTICATED. */
  async validateSession(request: auth.ValidateSessionRequest): Promise<auth.Session> {
    const cookie = request.cookieHeader;
    if (!cookie) throw new AppError('UNAUTHENTICATED', 'Authentication required');
    const result = await this.betterAuth.api.getSession({headers: new Headers({cookie})});
    if (!result) throw new AppError('UNAUTHENTICATED', 'Authentication required');
    const {user, session} = result;
    const role = await this.accounts.roleOf(user.id);
    return {
      userId: user.id,
      name: user.name,
      email: user.email,
      ...(role ? {role: role as common.Role} : {}),
      ...(role === 'PROVIDER' ? {providerId: user.id} : {}),
      ...(role === 'CONSUMER' ? {consumerId: user.id} : {}),
      expiresAt: toTimestamp(new Date(session.expiresAt)),
    } as auth.Session;
  }

  async onboard(request: auth.OnboardRequest): Promise<common.Actor> {
    // Wire enum names; ROLE_UNSPECIFIED/ADMIN fail the discriminated union -> 400 VALIDATION_FAILED.
    const dto = parseOrThrow(onboardingSchema, {
      role: request.role,
      ...(request.slug !== undefined ? {slug: request.slug} : {}),
      ...(request.timeZone !== undefined ? {timeZone: request.timeZone} : {}),
    });
    return toActor(await this.accounts.onboard(request.userId, dto));
  }

  async getAccount(request: auth.GetAccountRequest): Promise<auth.Account> {
    return toAccount(await this.accounts.getAccount(request.userId));
  }

  /** PATCH /api/accounts/me: Consumer only, own account only. */
  async updateProfile(request: auth.UpdateProfileRequest): Promise<auth.Account> {
    assertActsAsConsumer(request.userId);
    if (request.clearDateOfBirth && request.dateOfBirth !== undefined) {
      throw new AppError('VALIDATION_FAILED', 'Request validation failed', undefined, {
        issues: [{path: ['dateOfBirth'], message: 'dateOfBirth and clearDateOfBirth are mutually exclusive'}],
      });
    }
    const dto = parseOrThrow(updateProfileSchema, {
      ...(request.name !== undefined ? {name: request.name} : {}),
      ...(request.clearDateOfBirth ? {dateOfBirth: null} : request.dateOfBirth !== undefined ? {dateOfBirth: request.dateOfBirth} : {}),
    });
    return toAccount(await this.accounts.updateProfile(request.userId, dto));
  }

  async getConsumerNames(request: auth.GetConsumerNamesRequest): Promise<auth.GetConsumerNamesResponse> {
    return this.accounts.consumerNames(request.ids);
  }
}
