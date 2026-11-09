import {Inject, Injectable, type OnApplicationShutdown} from '@nestjs/common';
import type {auth, catalog, health, payment, reservation} from '@rd/proto';
import {createGrpcClient, type GrpcClient} from '@rd/service-kit';
import {CONFIG, type Config} from './config.js';

export type ServiceName = 'auth' | 'catalog' | 'reservation' | 'payment';

/** The four internal services as typed promise clients (2 s deadline, request context forwarded as metadata). */
@Injectable()
export class Clients implements OnApplicationShutdown {
  readonly auth: GrpcClient<auth.AuthServiceClient>;
  readonly catalog: GrpcClient<catalog.CatalogServiceClient>;
  readonly reservation: GrpcClient<reservation.ReservationServiceClient>;
  readonly payment: GrpcClient<payment.PaymentServiceClient>;
  private readonly healthClients: Record<ServiceName, GrpcClient<health.HealthClient>>;

  constructor(@Inject(CONFIG) config: Config) {
    this.auth = createGrpcClient<auth.AuthServiceClient>('auth', config.AUTH_GRPC_URL);
    this.catalog = createGrpcClient<catalog.CatalogServiceClient>('catalog', config.CATALOG_GRPC_URL);
    this.reservation = createGrpcClient<reservation.ReservationServiceClient>('reservation', config.RESERVATION_GRPC_URL);
    this.payment = createGrpcClient<payment.PaymentServiceClient>('payment', config.PAYMENT_GRPC_URL);
    const h = (url: string) => createGrpcClient<health.HealthClient>('health', url);
    this.healthClients = {
      auth: h(config.AUTH_GRPC_URL),
      catalog: h(config.CATALOG_GRPC_URL),
      reservation: h(config.RESERVATION_GRPC_URL),
      payment: h(config.PAYMENT_GRPC_URL),
    };
  }

  /** `grpc.health.v1.Health/Check` of one service. */
  async healthOf(name: ServiceName): Promise<boolean> {
    const res = await this.healthClients[name].check({service: ''}, {timeoutMs: 1500});
    return res.status === 'SERVING';
  }

  onApplicationShutdown() {
    for (const c of [this.auth, this.catalog, this.reservation, this.payment, ...Object.values(this.healthClients)]) c.close();
  }
}
