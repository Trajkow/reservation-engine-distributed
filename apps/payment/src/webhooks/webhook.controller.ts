import {Controller, HttpCode, Inject, Param, Post, Req, UseFilters, type RawBodyRequest} from '@nestjs/common';
import {AppError} from '@rd/service-kit';
import {HttpAppErrorFilter} from '@rd/service-kit/nest';
import type {Request} from 'express';
import type {PaymentProvider} from '../providers/provider.js';
import {PAYMENT_PROVIDER} from '../tokens.js';
import {WebhookService} from './webhook.service.js';

/**
 * Where the payment provider posts its events: `POST /webhooks/:provider`. Only the configured provider is accepted
 * (any other name is a 404); the adapter verifies the signature (401) and parses the body (400).
 */
@Controller('webhooks')
@UseFilters(HttpAppErrorFilter)
export class WebhookController {
  constructor(
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly webhooks: WebhookService,
  ) {}

  @Post(':provider')
  @HttpCode(200)
  async receive(@Param('provider') name: string, @Req() req: RawBodyRequest<Request>) {
    if (name !== this.provider.name) throw new AppError('NOT_FOUND', `Unknown payment provider: ${name}`);
    if (!req.rawBody) throw new AppError('INVALID_JSON', 'Webhook body is empty');
    const event = this.provider.parseWebhook(req.rawBody, req.headers);
    const result = event ? await this.webhooks.handle(event) : 'ignored';
    return {status: 'ok', result};
  }
}
