import {Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Res, UseGuards} from '@nestjs/common';
import type {Response} from 'express';
import {cardOutcome, expiryInFuture} from './cards.js';
import {CONFIG, type Config} from './config.js';
import {DeliveryService, type Delivery} from './delivery.service.js';
import {ApiError, ApiKeyGuard} from './errors.js';
import {ProviderService, parseBody, payOptionsSchema, type Session} from './provider.service.js';
import {renderCheckout, renderDashboard, renderDashboardBody} from './views.js';

/** Provider API (Stripe-like). Bearer-authenticated. */
@Controller('v1')
@UseGuards(ApiKeyGuard)
export class ProviderController {
  constructor(private readonly provider: ProviderService) {}

  @Post('checkout/sessions')
  create(@Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res() res: Response) {
    const {session, created} = this.provider.createSession(key, body);
    res.status(created ? 201 : 200).json(this.provider.publicView(session));
  }

  @Get('checkout/sessions/:id')
  get(@Param('id') id: string) {
    return this.provider.publicView(this.provider.getSession(id));
  }

  @Post('checkout/sessions/:id/expire')
  @HttpCode(200)
  expire(@Param('id') id: string) {
    return this.provider.publicView(this.provider.expire(id));
  }

  @Post('refunds')
  refund(@Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res() res: Response) {
    const {refund, created} = this.provider.createRefund(key, body);
    res.status(created ? 201 : 200).json(this.provider.refundView(refund));
  }
}

const deliveryView = (d: Delivery) => ({
  eventId: d.eventId,
  type: d.type,
  status: d.status,
  attempts: d.attempts,
  nextAttemptAt: d.nextAttemptAt,
});

/** Demo JSON API for scripts. Off (404) with MOCKPAY_DEMO_CONTROLS=false. No auth: this is a simulator. */
@Controller('demo')
export class DemoController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly provider: ProviderService,
    private readonly deliveries: DeliveryService,
  ) {}

  private enabled() {
    if (!this.config.MOCKPAY_DEMO_CONTROLS) throw new ApiError(404, 'NOT_FOUND');
  }

  @Post('sessions/:id/pay')
  @HttpCode(200)
  pay(@Param('id') id: string, @Body() body: unknown) {
    this.enabled();
    const {outcome, eventId} = this.provider.pay(id, parseBody(payOptionsSchema, body));
    return {outcome, eventId};
  }

  @Get('sessions/:id')
  session(@Param('id') id: string) {
    this.enabled();
    const s = this.provider.getSession(id);
    return {
      ...this.provider.publicView(s),
      paymentId: s.paymentId,
      failureCode: s.failureCode,
      deliveries: this.deliveries.forSession(id).map(deliveryView),
      refunds: this.provider.listRefunds(id).map((r) => ({id: r.id, amount: r.amount, currency: r.currency, status: r.status})),
    };
  }

  @Get('state')
  state() {
    this.enabled();
    return {
      sessions: this.provider.listSessions().map((s) => ({...this.provider.publicView(s), paymentId: s.paymentId, failureCode: s.failureCode})),
      deliveries: this.deliveries.list().map((d) => ({...deliveryView(d), sessionId: d.sessionId})),
      refunds: this.provider.listRefunds(),
    };
  }
}

/** Server-rendered pages and health. */
@Controller()
export class PagesController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly provider: ProviderService,
    private readonly deliveries: DeliveryService,
  ) {}

  @Get('health')
  health() {
    return {
      status: 'ok',
      service: this.config.SERVICE_NAME,
      details: {
        sessions: this.provider.listSessions().length,
        pendingDeliveries: this.deliveries.list().filter((d) => d.status === 'pending').length,
        failedDeliveries: this.deliveries.list().filter((d) => d.status === 'failed').length,
      },
    };
  }

  @Get()
  index(@Res() res: Response) {
    res.redirect(302, '/dashboard');
  }

  @Get('dashboard')
  dashboard(@Query('fragment') fragment: string | undefined, @Res() res: Response) {
    const state = {sessions: this.provider.listSessions(), deliveries: this.deliveries.list(), refunds: this.provider.listRefunds()};
    res.type('html').send(fragment ? renderDashboardBody(state) : renderDashboard(state));
  }

  @Get('checkout/:id')
  checkout(@Param('id') id: string, @Res() res: Response) {
    res.type('html').send(this.page(this.provider.getSession(id)));
  }

  @Post('checkout/:id')
  submit(@Param('id') id: string, @Body() body: Record<string, string> | undefined, @Res() res: Response) {
    const s = this.provider.getSession(id);
    const form = body ?? {};
    const card = String(form.card ?? '');
    const values = {card, exp: String(form.exp ?? '')};
    const reject = (status: number, error: string) => res.status(status).type('html').send(this.page(s, error, values));

    if (s.status !== 'open') return reject(409, 'This checkout is closed.');
    if (cardOutcome(card).kind === 'unknown') return reject(422, 'Unknown test card. Use one from the table below.');
    if (!expiryInFuture(values.exp)) return reject(422, 'The expiry date must be in the future (MM/YY).');
    if (!/^\d{3,4}$/.test(String(form.cvc ?? '').trim())) return reject(422, 'The CVC must have 3 or 4 digits.');

    const demo = this.config.MOCKPAY_DEMO_CONTROLS;
    const {redirectTo} = this.provider.pay(id, {
      card,
      duplicate: demo && form.duplicate === '1',
      outOfOrder: demo && form.outOfOrder === '1',
      delaySeconds: demo ? Math.min(3600, Math.max(0, Number(form.delaySeconds) || 0)) : 0,
    });
    res.redirect(303, redirectTo);
  }

  private page(session: Session, error?: string, values?: {card?: string; exp?: string}) {
    return renderCheckout({session, error, values, demoControls: this.config.MOCKPAY_DEMO_CONTROLS, slowDelayS: this.config.MOCKPAY_SLOW_DELAY_S});
  }
}
