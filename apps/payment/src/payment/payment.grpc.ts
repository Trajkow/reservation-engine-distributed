import {Inject} from '@nestjs/common';
import {common, payment as pb, toTimestamp} from '@rd/proto';
import {AppError, assertActsAsProvider, currentContext, requireActor, TenantTx} from '@rd/service-kit';
import {GrpcController} from '@rd/service-kit/nest';
import type {Config} from '../config.js';
import type {Ledger, Payment} from '../generated/prisma/client.js';
import type {Tx} from '../prisma.js';
import {CONFIG} from '../tokens.js';
import {money} from './money.js';
import {PaymentService} from './payment.service.js';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

@GrpcController()
@pb.PaymentServiceControllerMethods()
export class PaymentGrpcController implements pb.PaymentServiceController {
  constructor(
    private readonly tenantTx: TenantTx<Tx>,
    private readonly payments: PaymentService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /**
   * The caller must be the reservation's consumer or provider. `x-tenant-id` (set by the gateway) is the
   * reservation's providerId and selects the RLS tenant; a provider may omit it (their own id is used).
   * A closed reservation answers with its CANCELLED payment; no payment row -> NOT_FOUND.
   */
  async getPaymentForReservation(req: pb.GetPaymentForReservationRequest): Promise<pb.Payment> {
    const actor = requireActor('CONSUMER', 'PROVIDER');
    const tenant = currentContext().tenantId ?? (actor.role === 'PROVIDER' ? actor.id : undefined);
    if (!tenant) throw new AppError('VALIDATION_FAILED', 'x-tenant-id is required');

    const row = await this.tenantTx.run(tenant, (tx) => tx.payment.findUnique({where: {reservationId: req.reservationId}}));
    if (!row) throw new AppError('NOT_FOUND', 'Payment not found');
    const allowed = actor.role === 'CONSUMER' ? actor.id === row.consumerId : actor.id === row.providerId;
    if (!allowed) throw new AppError('FORBIDDEN', 'Not allowed to see this payment');
    return this.toPayment(row);
  }

  async listLedger(req: pb.ListLedgerRequest): Promise<pb.ListLedgerResponse> {
    assertActsAsProvider(req.providerId);
    const page = Math.max(1, req.page?.page || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, req.page?.pageSize || DEFAULT_PAGE_SIZE);
    const [rows, total] = await this.tenantTx.run(req.providerId, async (tx) =>
      Promise.all([
        tx.ledger.findMany({
          where: {providerId: req.providerId},
          orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.ledger.count({where: {providerId: req.providerId}}),
      ]),
    );
    return {items: rows.map((r) => this.toEntry(r)), page: {page, pageSize, total}};
  }

  private toPayment(row: Payment): pb.Payment {
    return {
      id: row.id,
      reservationId: row.reservationId,
      status: row.status as pb.PaymentStatus,
      amount: money(row.amount),
      currency: row.currency as common.Currency,
      checkoutUrl: row.status === 'PENDING' && row.checkoutRef ? this.payments.checkoutUrl(row.checkoutRef) : undefined,
      createdAt: toTimestamp(row.createdAt),
      updatedAt: toTimestamp(row.updatedAt),
      providerId: row.providerId,
      consumerId: row.consumerId,
      feeAmount: money(row.feeAmount),
      expiresAt: row.expiresAt ? toTimestamp(row.expiresAt) : undefined,
    };
  }

  private toEntry(row: Ledger): pb.LedgerEntry {
    return {
      id: row.id,
      paymentId: row.paymentId,
      reservationId: row.reservationId,
      status: `LEDGER_${row.status}` as pb.LedgerStatus,
      amount: money(row.amount),
      platformFee: money(row.platformFee),
      serviceCost: money(row.serviceCost),
      currency: row.currency as common.Currency,
      createdAt: toTimestamp(row.createdAt),
    };
  }
}
