import {Global, Module} from '@nestjs/common';
import type {Config} from '../config.js';
import {CONFIG, PAYMENT_PROVIDER} from '../tokens.js';
import {MockPayProvider} from './mockpay.provider.js';
import type {PaymentProvider} from './provider.js';

/** Picks the provider implementation from `PAYMENT_PROVIDER` at boot. D9b adds `stripe` here. */
export function createProvider(config: Config): PaymentProvider {
  switch (config.PAYMENT_PROVIDER) {
    case 'mockpay':
      return new MockPayProvider({
        apiUrl: config.MOCKPAY_API_URL,
        apiKey: config.MOCKPAY_API_KEY,
        webhookSecret: config.MOCKPAY_WEBHOOK_SECRET,
        webPublicUrl: config.WEB_PUBLIC_URL,
        timeoutMs: config.PROVIDER_TIMEOUT_MS,
      });
  }
}

@Global()
@Module({
  providers: [{provide: PAYMENT_PROVIDER, inject: [CONFIG], useFactory: createProvider}],
  exports: [PAYMENT_PROVIDER],
})
export class ProvidersModule {}
