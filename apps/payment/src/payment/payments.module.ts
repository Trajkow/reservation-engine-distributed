import {Module} from '@nestjs/common';
import {WebhookController} from '../webhooks/webhook.controller.js';
import {WebhookService} from '../webhooks/webhook.service.js';
import {CheckoutWorker} from '../workers/checkout.worker.js';
import {RefundWorker} from '../workers/refund.worker.js';
import {MessagingLifecycle} from './lifecycle.js';
import {PaymentGrpcController} from './payment.grpc.js';
import {PaymentService} from './payment.service.js';

@Module({
  controllers: [PaymentGrpcController, WebhookController],
  providers: [PaymentService, WebhookService, MessagingLifecycle, CheckoutWorker, RefundWorker],
})
export class PaymentsModule {}
