import {Inject, Injectable} from '@nestjs/common';
import type {catalog} from '@rd/proto';
import {fromTimestamp} from '@rd/proto';
import {createGrpcClient, AppError} from '@rd/service-kit';
import {CONFIG} from './messaging.js';
import type {Config} from './config.js';
import type {CurrencyName, PaymentModeName} from './types.js';

/** The monolith's `BookingContext` (+ provider slug/name and the platform fee), as returned by Catalog. */
export type BookingContext = {
  provider: {
    id: string;
    slug: string;
    name: string;
    timeZone: string;
    cancellationCutoffMinutes: number;
    minNoticeMinutes: number;
    maxAdvanceDays: number;
    pendingHoldMinutes: number;
    autoConfirm: boolean;
  };
  services: {
    id: string;
    title: string;
    /** Decimal string with 2 decimals. */
    price: string;
    currency: CurrencyName;
    duration: number;
    bufferMinutes: number;
    paymentMode: PaymentModeName;
  }[];
  schedule: {dayOfWeek: number; start: string; end: string}[];
  /** Only exceptions ending after now(). */
  exceptions: {startAt: Date; endAt: Date}[];
  fee: {id: string; amount: string} | null;
};

/**
 * Catalog over gRPC (2 s deadline, request context forwarded). Catalog down -> `UPSTREAM_UNAVAILABLE` 503, slow ->
 * `UPSTREAM_TIMEOUT` 504; callers invoke it BEFORE opening a transaction, so nothing is written on failure.
 */
@Injectable()
export class CatalogGateway {
  private readonly client: ReturnType<typeof createGrpcClient<catalog.CatalogServiceClient>>;

  constructor(@Inject(CONFIG) config: Config) {
    this.client = createGrpcClient<catalog.CatalogServiceClient>('catalog', config.CATALOG_GRPC_URL);
  }

  async getBookingContext(providerId: string, serviceIds: string[]): Promise<BookingContext> {
    const res = await this.client.getBookingContext({providerId, serviceIds});
    if (!res.provider) throw new AppError('INTERNAL', 'Catalog returned no provider');
    const p = res.provider;
    return {
      provider: {
        id: p.id,
        slug: p.slug,
        name: p.name,
        timeZone: p.timeZone,
        cancellationCutoffMinutes: p.cancellationCutoffMinutes,
        minNoticeMinutes: p.minNoticeMinutes,
        maxAdvanceDays: p.maxAdvanceDays,
        pendingHoldMinutes: p.pendingHoldMinutes,
        autoConfirm: p.autoConfirm,
      },
      services: res.services.map((s) => ({
        id: s.id,
        title: s.title,
        price: s.price,
        currency: s.currency as CurrencyName,
        duration: s.duration,
        bufferMinutes: s.bufferMinutes,
        paymentMode: s.paymentMode as PaymentModeName,
      })),
      schedule: res.schedule.map((i) => ({dayOfWeek: i.dayOfWeek, start: i.start, end: i.end})),
      exceptions: res.exceptions.map((e) => ({startAt: fromTimestamp(e.startAt!), endAt: fromTimestamp(e.endAt!)})),
      fee: res.fee ? {id: res.fee.id, amount: res.fee.amount} : null,
    };
  }

  /** `cancellation_cutoff_minutes` of the provider (consumer cancels). */
  async getCancellationCutoff(providerId: string): Promise<number> {
    const res = await this.client.getProvider({providerId});
    if (!res.settings) throw new AppError('INTERNAL', 'Catalog returned no settings');
    return res.settings.cancellationCutoffMinutes;
  }
}
