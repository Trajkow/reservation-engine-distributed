import type {Prisma} from './generated/prisma/client.js';

/** The Prisma transaction client handed out by `TenantTx.run` and by the idempotent consumer. */
export type Tx = Prisma.TransactionClient;

export type PaymentModeName = 'FREE' | 'PAY_ON_SITE' | 'PAY_UPFRONT';
export type CurrencyName = 'EUR' | 'MKD';

/** Monolith `ReservationResponse` plus the snapshot extras. Also what idempotency keys store (JSON). */
export type ReservationDto = {
  id: string;
  providerSlug: string;
  status: string;
  startAt: string;
  endAt: string;
  expiresAt: string | null;
  price: string;
  currency: CurrencyName;
  services: {id: string; title: string}[];
  providerId: string;
  consumerId: string;
  paymentMode: PaymentModeName;
  feeAmount: string;
};
