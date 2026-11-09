import {Injectable} from '@nestjs/common';
import {toTimestamp, type catalog} from '@rd/proto';
import {AppError, TenantTx} from '@rd/service-kit';
import type {Tx} from '../prisma.js';
import {currencyOut, paymentModeOut, toFee} from './mappers.js';
import {sortIntervals} from './schedule.util.js';
import {fromTimeOfDay} from './time-of-day.js';

/** Everything the reservation service needs to compute slots and create a booking. */
@Injectable()
export class ProviderCatalogService {
  constructor(private readonly tenant: TenantTx<Tx>) {}

  async getFee(providerId: string): Promise<catalog.Fee> {
    const fee = await this.tenant.run(providerId, (tx) => tx.fee.findFirst({orderBy: [{createdAt: 'desc'}, {id: 'desc'}]}));
    if (!fee) throw new AppError('NOT_FOUND', 'Fee not found');
    return toFee(fee);
  }

  getBookingContext(providerId: string, serviceIds: string[]): Promise<catalog.BookingContext> {
    const ids = [...new Set(serviceIds)];
    if (ids.length < 1 || ids.length > 5) {
      throw new AppError('SERVICE_NOT_BOOKABLE', 'A reservation needs between 1 and 5 distinct services');
    }

    return this.tenant.run(providerId, async (tx) => {
      const [provider, services, schedule, exceptions, fee] = await Promise.all([
        tx.provider.findUnique({where: {id: providerId}}),
        tx.service.findMany({where: {id: {in: ids}}}),
        tx.providerSchedule.findMany(),
        tx.providerException.findMany({where: {endTime: {gt: new Date()}}, orderBy: {startTime: 'asc'}}),
        tx.fee.findFirst({orderBy: [{createdAt: 'desc'}, {id: 'desc'}]}),
      ]);
      if (!provider) throw new AppError('NOT_FOUND', 'Provider not found');

      // PAY_UPFRONT is bookable now (the monolith excluded it while payments were deferred).
      const bookable = services.filter((s) => !s.archivedAt);
      if (bookable.length !== ids.length) {
        throw new AppError('SERVICE_NOT_BOOKABLE', 'One or more services are unknown, archived or not bookable');
      }

      const currencies = new Set(bookable.map((s) => s.currency));
      if (currencies.size > 1) {
        throw new AppError('MIXED_CURRENCY', 'All services in a reservation must use the same currency');
      }

      return {
        provider: {
          id: provider.id,
          slug: provider.slug,
          name: provider.displayName,
          timeZone: provider.timeZone,
          cancellationCutoffMinutes: provider.cancellationCutoffMinutes,
          minNoticeMinutes: provider.minNoticeMinutes,
          maxAdvanceDays: provider.maxAdvanceDays,
          pendingHoldMinutes: provider.pendingHoldMinutes,
          autoConfirm: provider.autoConfirm,
        },
        services: ids.map((id) => {
          const s = bookable.find((b) => b.id === id)!;
          return {
            id: s.id,
            title: s.title,
            price: s.price.toFixed(2),
            currency: currencyOut(s.currency),
            duration: s.duration,
            bufferMinutes: s.bufferMinutes,
            paymentMode: paymentModeOut(s.paymentMode),
          };
        }),
        schedule: sortIntervals(
          schedule.map((r) => ({dayOfWeek: r.dayOfWeek, start: fromTimeOfDay(r.startTime), end: fromTimeOfDay(r.endTime)})),
        ),
        exceptions: exceptions.map((e) => ({startAt: toTimestamp(e.startTime), endAt: toTimestamp(e.endTime)})),
        // Every provider gets a default fee row at creation; absent only for data written outside CreateProvider.
        fee: fee ? {id: fee.id, amount: fee.amount.toFixed(2)} : undefined,
      };
    });
  }
}
