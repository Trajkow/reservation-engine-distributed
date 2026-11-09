import {Module} from '@nestjs/common';
import {MockPayController, WebhookController} from '../mockpay/mockpay.controller.js';
import {WebhookService} from '../mockpay/webhook.service.js';
import {MessagingLifecycle} from './lifecycle.js';
import {PaymentGrpcController} from './payment.grpc.js';
import {PaymentService} from './payment.service.js';

@Module({
  controllers: [PaymentGrpcController, WebhookController, MockPayController],
  providers: [PaymentService, WebhookService, MessagingLifecycle],
})
export class PaymentsModule {}
