import {Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query} from '@nestjs/common';
import {AppError} from '@rd/service-kit';
import {toTimestamp, toTimestampOpt, type common} from '@rd/proto';
import {type Actor, CurrentActor, RequireRole} from './auth/actor.js';
import {Clients} from './clients.js';
import {
  createExceptionSchema,
  createServiceSchema,
  hasOverlap,
  listExceptionsQuerySchema,
  listServicesQuerySchema,
  scheduleSchema,
  updateServiceSchema,
  updateSettingsSchema,
  type CreateExceptionDto,
  type CreateServiceDto,
  type ListExceptionsQuery,
  type ScheduleDto,
  type UpdateServiceDto,
  type UpdateSettingsDto,
} from './dto.js';
import {exceptionJson, scheduleJson, serviceJson, settingsJson} from './mappers.js';
import {ZodValidationPipe} from './validation.js';

@Controller('provider')
@RequireRole('PROVIDER')
export class ProviderManagementController {
  constructor(private readonly clients: Clients) {}

  // ---- settings
  @Get('settings')
  async getSettings(@CurrentActor() actor: Actor) {
    return settingsJson(await this.clients.catalog.getSettings({providerId: actor.providerId!}));
  }

  @Patch('settings')
  async updateSettings(@CurrentActor() actor: Actor, @Body(new ZodValidationPipe(updateSettingsSchema)) dto: UpdateSettingsDto) {
    const res = await this.clients.catalog.updateSettings({
      providerId: actor.providerId!,
      slug: dto.slug,
      bio: dto.bio ?? undefined,
      clearBio: dto.bio === null,
      timeZone: dto.timeZone,
      cancellationCutoffMinutes: dto.cancellationCutoffMinutes,
      minNoticeMinutes: dto.minNoticeMinutes,
      maxAdvanceDays: dto.maxAdvanceDays,
      pendingHoldMinutes: dto.pendingHoldMinutes,
      autoConfirm: dto.autoConfirm,
    });
    return settingsJson(res);
  }

  // ---- services
  @Get('services')
  async listServices(
    @CurrentActor() actor: Actor,
    @Query(new ZodValidationPipe(listServicesQuerySchema)) q: {includeArchived: boolean},
  ) {
    const res = await this.clients.catalog.listServices({providerId: actor.providerId!, includeArchived: q.includeArchived});
    return res.items.map(serviceJson);
  }

  @Post('services')
  async createService(@CurrentActor() actor: Actor, @Body(new ZodValidationPipe(createServiceSchema)) dto: CreateServiceDto) {
    const res = await this.clients.catalog.createService({
      providerId: actor.providerId!,
      title: dto.title,
      price: dto.price,
      currency: dto.currency as common.Currency,
      duration: dto.duration,
      bufferMinutes: dto.bufferMinutes,
      paymentMode: dto.paymentMode as common.PaymentMode,
    });
    return serviceJson(res);
  }

  @Patch('services/:id')
  async updateService(
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateServiceSchema)) dto: UpdateServiceDto,
  ) {
    const res = await this.clients.catalog.updateService({
      providerId: actor.providerId!,
      id,
      title: dto.title,
      price: dto.price,
      currency: dto.currency as common.Currency | undefined,
      duration: dto.duration,
      bufferMinutes: dto.bufferMinutes,
      paymentMode: dto.paymentMode as common.PaymentMode | undefined,
    });
    return serviceJson(res);
  }

  @Post('services/:id/archive')
  @HttpCode(200)
  async archiveService(@CurrentActor() actor: Actor, @Param('id') id: string) {
    return serviceJson(await this.clients.catalog.archiveService({providerId: actor.providerId!, id}));
  }

  // ---- schedule
  @Get('schedule')
  async getSchedule(@CurrentActor() actor: Actor) {
    return scheduleJson(await this.clients.catalog.getSchedule({providerId: actor.providerId!}));
  }

  @Put('schedule')
  async putSchedule(@CurrentActor() actor: Actor, @Body(new ZodValidationPipe(scheduleSchema)) dto: ScheduleDto) {
    if (hasOverlap(dto)) {
      throw new AppError('SCHEDULE_OVERLAP', 'Schedule intervals on the same day must not overlap');
    }
    const res = await this.clients.catalog.replaceSchedule({
      providerId: actor.providerId!,
      intervals: dto.map((i) => ({dayOfWeek: i.dayOfWeek, start: i.start, end: i.end})),
    });
    return scheduleJson(res);
  }

  // ---- exceptions
  @Get('exceptions')
  async listExceptions(
    @CurrentActor() actor: Actor,
    @Query(new ZodValidationPipe(listExceptionsQuerySchema)) q: ListExceptionsQuery,
  ) {
    const res = await this.clients.catalog.listExceptions({
      providerId: actor.providerId!,
      from: toTimestampOpt(q.from),
      to: toTimestampOpt(q.to),
    });
    return res.items.map(exceptionJson);
  }

  @Post('exceptions')
  async createException(@CurrentActor() actor: Actor, @Body(new ZodValidationPipe(createExceptionSchema)) dto: CreateExceptionDto) {
    const res = await this.clients.catalog.createException({
      providerId: actor.providerId!,
      startAt: toTimestamp(dto.startAt),
      endAt: toTimestamp(dto.endAt),
      reason: dto.reason,
    });
    return exceptionJson(res);
  }

  @Delete('exceptions/:id')
  @HttpCode(204)
  async deleteException(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.clients.catalog.deleteException({providerId: actor.providerId!, id});
  }
}
