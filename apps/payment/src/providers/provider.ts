import type {IncomingHttpHeaders} from 'node:http';

export type ProviderName = 'mockpay' | 'stripe';
export type CurrencyCode = 'EUR' | 'MKD';

/** What the payment service needs from an external payment company. One implementation per provider. */
export interface PaymentProvider {
  readonly name: ProviderName;
  /**
   * Whether the provider's checkout session must be closed on our side when the hold ends (Stripe: yes). MockPay keeps
   * the session payable so that the late-payment refund path can be shown.
   */
  readonly expireOnCancel: boolean;

  /** Idempotent on `paymentId`: calling it again for the same payment returns the same session. */
  createCheckout(p: {
    paymentId: string;
    amount: string;
    currency: CurrencyCode;
    reservationId: string;
    expiresAt: Date;
  }): Promise<{sessionId: string; url: string}>;

  expireCheckout(sessionId: string): Promise<void>;

  /** Idempotent on `refundId` (our `provider_refund.id`). The result is confirmed later by a `refunded` webhook. */
  refund(p: {
    refundId: string;
    sessionId: string;
    providerPaymentId?: string;
    amount: string;
    currency: CurrencyCode;
  }): Promise<{providerRefundId: string}>;

  /**
   * Verifies the signature and maps the provider's payload. Throws `AppError` 401 (signature) or 400 (body). Returns
   * `null` for a valid event of a type we do not act on (a provider may send many more types than we use).
   */
  parseWebhook(rawBody: Buffer, headers: IncomingHttpHeaders): NormalizedWebhookEvent | null;
}

/** The provider-independent shape `WebhookService` works with. */
export type NormalizedWebhookEvent = {
  /** The provider's event id: the dedupe key. */
  eventId: string;
  /** The checkout session the event is about (looked up in `payment.provider_session_id`). */
  sessionId: string;
  kind: 'succeeded' | 'failed' | 'refunded';
  amount: string;
  currency: CurrencyCode;
  occurredAt: Date;
  /** `succeeded` only. */
  providerPaymentId?: string;
  /** `refunded` only: the provider's id of the refund (= `provider_refund.provider_refund_id`). */
  providerRefundId?: string;
};

/** A failed call to the provider. `retryable` is false for answers that will not change by trying again. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Success/cancel redirects after the hosted checkout: the existing toasts of the web app. */
export function checkoutRedirects(webPublicUrl: string, reservationId: string): {successUrl: string; cancelUrl: string} {
  const base = `${webPublicUrl.replace(/\/$/, '')}/me/reservations`;
  const id = encodeURIComponent(reservationId);
  return {successUrl: `${base}?paid=${id}`, cancelUrl: `${base}?declined=${id}`};
}
