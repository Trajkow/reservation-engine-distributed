import type {DomainEvent, EventType} from '@rd/contracts';

export type NotificationDraft = {
  type: EventType;
  reservationId?: string;
  providerId?: string;
  recipientHint: string;
  body: string;
};

type Of<T extends EventType> = Extract<DomainEvent, {type: T}>;

/** Short English sentence + ids-only recipient. No personal data (the onboarding email/name are not used). */
export const composeHeld = ({type, payload: p}: Of<'reservation.held'>): NotificationDraft => ({
  type,
  reservationId: p.reservationId,
  providerId: p.providerId,
  recipientHint: `consumer:${p.consumerId}`,
  body: `Your reservation is on hold until ${p.expiresAt}. Amount due: ${p.amount} ${p.currency}.`,
});

export const composeConfirmed = ({type, payload: p}: Of<'reservation.confirmed'>): NotificationDraft => ({
  type,
  reservationId: p.reservationId,
  providerId: p.providerId,
  recipientHint: `consumer:${p.consumerId}`,
  body: `Your reservation for ${p.startAt} is confirmed.`,
});

export const composeExpired = ({type, payload: p}: Of<'reservation.expired'>): NotificationDraft => ({
  type,
  reservationId: p.reservationId,
  providerId: p.providerId,
  recipientHint: `provider:${p.providerId}`,
  body: 'A reservation hold expired and the slot is free again.',
});

export const composeCancelled = ({type, payload: p}: Of<'reservation.cancelled'>): NotificationDraft => ({
  type,
  reservationId: p.reservationId,
  providerId: p.providerId,
  recipientHint: `consumer:${p.consumerId}`,
  body: `Your reservation was cancelled by ${p.cancelledBy.toLowerCase()}.`,
});

export const composePaymentSucceeded = ({type, payload: p}: Of<'payment.succeeded'>): NotificationDraft => ({
  type,
  reservationId: p.reservationId,
  recipientHint: `payment:${p.paymentId}`,
  body: `Payment of ${p.amount} ${p.currency} received.`,
});

export const composePaymentRefunded = ({type, payload: p}: Of<'payment.refunded'>): NotificationDraft => ({
  type,
  reservationId: p.reservationId,
  recipientHint: `payment:${p.paymentId}`,
  body: `Payment of ${p.amount} ${p.currency} was refunded (${p.reason}).`,
});

export const composeOnboarded = ({type, payload: p}: Of<'account.onboarded'>): NotificationDraft => ({
  type,
  recipientHint: `user:${p.userId}`,
  body: `Welcome! Your ${p.role.toLowerCase()} account is ready.`,
});
