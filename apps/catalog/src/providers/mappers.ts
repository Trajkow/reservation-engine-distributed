import {toTimestamp, type catalog, type common} from '@rd/proto';
import type {Fee, Provider, ProviderException, Service} from '../generated/prisma/client.js';

export const settingsSelect = {
  slug: true,
  bio: true,
  timeZone: true,
  cancellationCutoffMinutes: true,
  minNoticeMinutes: true,
  maxAdvanceDays: true,
  pendingHoldMinutes: true,
  autoConfirm: true,
} as const;

export type SettingsRow = Pick<Provider, keyof typeof settingsSelect>;

// Prisma's enums and the generated proto enums share the same string values.
export const currencyOut = (c: Service['currency']) => c as unknown as common.Currency;
export const paymentModeOut = (m: Service['paymentMode']) => m as unknown as common.PaymentMode;

export const toSettings = (p: SettingsRow): catalog.Settings => ({
  slug: p.slug,
  bio: p.bio ?? undefined,
  timeZone: p.timeZone,
  cancellationCutoffMinutes: p.cancellationCutoffMinutes,
  minNoticeMinutes: p.minNoticeMinutes,
  maxAdvanceDays: p.maxAdvanceDays,
  pendingHoldMinutes: p.pendingHoldMinutes,
  autoConfirm: p.autoConfirm,
});

export const toProvider = (p: SettingsRow & Pick<Provider, 'id' | 'displayName'>): catalog.Provider => ({
  id: p.id,
  displayName: p.displayName,
  settings: toSettings(p),
});

export const toService = (s: Service): catalog.Service => ({
  id: s.id,
  title: s.title,
  price: s.price.toFixed(2),
  currency: currencyOut(s.currency),
  duration: s.duration,
  bufferMinutes: s.bufferMinutes,
  paymentMode: paymentModeOut(s.paymentMode),
  archivedAt: s.archivedAt ? toTimestamp(s.archivedAt) : undefined,
});

export const toException = (e: ProviderException): catalog.ProviderException => ({
  id: e.id,
  startAt: toTimestamp(e.startTime),
  endAt: toTimestamp(e.endTime),
  reason: e.reason ?? undefined,
});

export const toFee = (f: Fee): catalog.Fee => ({
  id: f.id,
  providerId: f.providerId,
  amount: f.amount.toFixed(2),
  description: f.description,
});
