import {randomUUID} from 'node:crypto';
import {
  Catch,
  Controller,
  Get,
  HttpCode,
  Inject,
  Logger,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  type ArgumentsHost,
  type ExceptionFilter,
  type RawBodyRequest,
} from '@nestjs/common';
import {AppError, TenantTx} from '@rd/service-kit';
import type {Request, Response} from 'express';
import {webhookUrlOf, type Config} from '../config.js';
import type {Payment} from '../generated/prisma/client.js';
import {money} from '../payment/money.js';
import {PrismaService, type Tx} from '../prisma.js';
import {CONFIG} from '../tokens.js';
import {SIGNATURE_HEADER, signBody} from './signature.js';
import {WebhookService} from './webhook.service.js';

/** HTTP face of `AppError` (gRPC has its own filter): `{error, message}` with the error's status. */
@Catch(AppError)
export class HttpAppErrorFilter implements ExceptionFilter {
  catch(exception: AppError, host: ArgumentsHost) {
    host.switchToHttp().getResponse<Response>().status(exception.httpStatus).json(exception.toBody());
  }
}

const REF = /^[A-Za-z0-9_-]{1,100}$/;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]!);

/** The webhook receiver: this is what a real provider (Stripe, …) would call. */
@Controller('webhooks')
@UseFilters(HttpAppErrorFilter)
export class WebhookController {
  constructor(private readonly webhooks: WebhookService) {}

  @Post('mockpay')
  @HttpCode(200)
  async mockpay(@Req() req: RawBodyRequest<Request>) {
    const signature = req.headers[SIGNATURE_HEADER];
    const result = await this.webhooks.handle(req.rawBody, Array.isArray(signature) ? signature[0] : signature);
    return {status: 'ok', result};
  }
}

/**
 * MockPay: a fake external payment company living inside this service. A hosted checkout page with Pay / Decline
 * buttons; a click makes MockPay call our own webhook, signed with the shared secret, exactly like a real provider.
 */
@Controller('mockpay/checkout')
@UseFilters(HttpAppErrorFilter)
export class MockPayController {
  private readonly log = new Logger(MockPayController.name);

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly prisma: PrismaService,
    private readonly tenantTx: TenantTx<Tx>,
  ) {}

  @Get(':ref')
  async page(@Param('ref') ref: string, @Res() res: Response) {
    const found = await this.find(ref);
    res.status(200).type('html').send(this.render(found));
  }

  @Post(':ref/pay')
  pay(@Param('ref') ref: string, @Res() res: Response) {
    return this.click(ref, 'succeeded', res);
  }

  @Post(':ref/decline')
  decline(@Param('ref') ref: string, @Res() res: Response) {
    return this.click(ref, 'failed', res);
  }

  private async click(ref: string, outcome: 'succeeded' | 'failed', res: Response) {
    const found = await this.find(ref);
    const body = JSON.stringify({
      eventId: randomUUID(),
      ref,
      outcome,
      amount: money(found.amount),
      currency: found.currency,
      occurredAt: new Date().toISOString(),
    });
    const signature = signBody(this.config.MOCKPAY_WEBHOOK_SECRET, body);
    let status: number;
    try {
      const response = await fetch(webhookUrlOf(this.config), {
        method: 'POST',
        headers: {'content-type': 'application/json', [SIGNATURE_HEADER]: signature},
        body,
        signal: AbortSignal.timeout(5000),
      });
      status = response.status;
    } catch (err) {
      this.log.error(`webhook delivery failed: ${String(err)}`);
      status = 502;
    }
    if (status !== 200) {
      res.status(502).type('html').send(this.shell('Payment provider error', `<p>The webhook answered ${status}.</p>`));
      return;
    }
    const web = this.config.WEB_PUBLIC_URL.replace(/\/$/, '');
    const query = outcome === 'succeeded' ? `paid=${found.reservationId}` : `declined=${found.reservationId}`;
    res.redirect(303, `${web}/reservations?${encodeURI(query)}`);
  }

  /** ref -> provider (SECURITY DEFINER lookup) -> the payment under RLS. */
  private async find(ref: string): Promise<Payment> {
    if (!REF.test(ref)) throw new AppError('NOT_FOUND', 'Unknown checkout');
    const rows = await this.prisma.$queryRawUnsafe<{provider_id: string | null}[]>(
      `SELECT "payment".lookup_provider_by_payment_ref($1) AS provider_id`,
      ref,
    );
    const providerId = rows[0]?.provider_id;
    if (!providerId) throw new AppError('NOT_FOUND', 'Unknown checkout');
    const found = await this.tenantTx.run(providerId, (tx) => tx.payment.findUnique({where: {checkoutRef: ref}}));
    if (!found) throw new AppError('NOT_FOUND', 'Unknown checkout');
    return found;
  }

  private render(found: Payment): string {
    const amount = `${money(found.amount)} ${found.currency}`;
    const summary = `<dl><dt>Amount</dt><dd>${escapeHtml(amount)}</dd><dt>Reservation</dt><dd>${escapeHtml(found.reservationId)}</dd></dl>`;
    // A cancelled (expired) checkout still shows the buttons: paying it is the "late payment" demo.
    const payable = found.status === 'PENDING' || found.status === 'CANCELLED';
    const note =
      found.status === 'CANCELLED' ? '<p class="warn">This checkout was closed. A payment now is refunded automatically.</p>' : '';
    const actions = payable
      ? `${note}<form method="post" action="${escapeHtml(found.checkoutRef!)}/pay"><button class="pay" type="submit">Pay</button></form>
         <form method="post" action="${escapeHtml(found.checkoutRef!)}/decline"><button type="submit">Decline</button></form>`
      : `<p>This payment is <strong>${escapeHtml(found.status)}</strong>.</p>`;
    return this.shell('MockPay checkout', `${summary}${actions}`);
  }

  private shell(title: string, content: string): string {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1rem}dt{color:#666;font-size:.85rem}dd{margin:0 0 .75rem;font-size:1.1rem}
button{padding:.6rem 1.2rem;font-size:1rem;margin-right:.5rem;cursor:pointer}.pay{background:#1a7f37;color:#fff;border:0}.warn{color:#9a6700}small{color:#888}</style></head>
<body><h1>${escapeHtml(title)}</h1>${content}<p><small>MockPay is a simulated payment provider. No real money moves.</small></p></body></html>`;
  }
}
