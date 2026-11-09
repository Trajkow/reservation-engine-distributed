import {Body, Controller, Get, Patch, Post} from '@nestjs/common';
import {type common} from '@rd/proto';
import {type Actor, CurrentActor, RequireRole} from './auth/actor.js';
import {Clients} from './clients.js';
import {
  onboardingSchema,
  type OnboardingDto,
  updateProfileSchema,
  type UpdateProfileDto,
} from './dto.js';
import {actorJson, meJson} from './mappers.js';
import {RateLimit} from './rate-limit.js';
import {ZodValidationPipe} from './validation.js';

@Controller('accounts')
export class AccountsController {
  constructor(private readonly clients: Clients) {}

  /** Signed in, no role yet (Auth calls Catalog itself for providers). */
  @Post('onboarding')
  @RateLimit.sensitive()
  async onboarding(@CurrentActor() actor: Actor, @Body(new ZodValidationPipe(onboardingSchema)) dto: OnboardingDto) {
    const res = await this.clients.auth.onboard({
      userId: actor.userId,
      role: dto.role as common.Role,
      slug: dto.role === 'PROVIDER' ? dto.slug : undefined,
      timeZone: dto.role === 'PROVIDER' ? dto.timeZone : undefined,
    });
    return actorJson(res);
  }

  @Get('me')
  async me(@CurrentActor() actor: Actor) {
    const account = await this.clients.auth.getAccount({userId: actor.userId});
    return meJson(account, await this.providerPart(actor, account.role));
  }

  @Patch('me')
  @RequireRole('CONSUMER')
  async updateMe(@CurrentActor() actor: Actor, @Body(new ZodValidationPipe(updateProfileSchema)) dto: UpdateProfileDto) {
    const account = await this.clients.auth.updateProfile({
      userId: actor.userId,
      name: dto.name,
      dateOfBirth: dto.dateOfBirth ?? undefined,
      clearDateOfBirth: dto.dateOfBirth === null,
    });
    return meJson(account);
  }

  /** `{slug, timeZone}` come from Catalog for providers. */
  private async providerPart(actor: Actor, role: string | null | undefined) {
    if (role !== 'PROVIDER' || !actor.providerId) return undefined;
    const p = await this.clients.catalog.getProvider({providerId: actor.providerId});
    return {slug: p.settings!.slug, timeZone: p.settings!.timeZone};
  }
}
