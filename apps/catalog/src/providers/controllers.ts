import {GrpcMethod} from '@nestjs/microservices';
import {type catalog, type common} from '@rd/proto';
import {assertActsAsProvider} from '@rd/service-kit';
import {GrpcController} from '@rd/service-kit/nest';
import {DirectoryService} from './directory.service.js';
import {ExceptionsService} from './exceptions.service.js';
import {ProviderCatalogService} from './provider-catalog.service.js';
import {ProviderServicesService} from './provider-services.service.js';
import {ProviderSettingsService} from './provider-settings.service.js';
import {ScheduleService} from './schedule.service.js';

const SERVICE = 'CatalogService';

/**
 * Public / internal RPCs (no actor needed): provider creation (auth), lookups, the public directory, the fee and the
 * booking context (reservation).
 */
@GrpcController()
export class DirectoryGrpcController {
  constructor(
    private readonly settings: ProviderSettingsService,
    private readonly directory: DirectoryService,
    private readonly catalogService: ProviderCatalogService,
  ) {}

  @GrpcMethod(SERVICE, 'createProvider')
  createProvider(req: catalog.CreateProviderRequest) {
    return this.settings.create(req);
  }

  @GrpcMethod(SERVICE, 'getProvider')
  getProvider(req: catalog.GetProviderRequest) {
    return this.settings.get(req.providerId);
  }

  @GrpcMethod(SERVICE, 'getProviderBySlug')
  getProviderBySlug(req: catalog.GetProviderBySlugRequest) {
    return this.settings.getBySlug(req.slug);
  }

  @GrpcMethod(SERVICE, 'getPublicProvider')
  getPublicProvider(req: catalog.GetProviderBySlugRequest) {
    return this.directory.getBySlug(req.slug);
  }

  @GrpcMethod(SERVICE, 'listProviders')
  listProviders(req: catalog.ListProvidersRequest) {
    return this.directory.list(req);
  }

  @GrpcMethod(SERVICE, 'getFee')
  getFee(req: catalog.GetFeeRequest) {
    return this.catalogService.getFee(req.providerId);
  }

  @GrpcMethod(SERVICE, 'getBookingContext')
  getBookingContext(req: catalog.GetBookingContextRequest) {
    return this.catalogService.getBookingContext(req.providerId, req.serviceIds);
  }
}

/** Provider-management RPCs: the caller must be the PROVIDER whose id is `provider_id`, else FORBIDDEN. */
@GrpcController()
export class ProviderManagementGrpcController {
  constructor(
    private readonly settings: ProviderSettingsService,
    private readonly services: ProviderServicesService,
    private readonly schedule: ScheduleService,
    private readonly exceptions: ExceptionsService,
  ) {}

  // ---- settings
  @GrpcMethod(SERVICE, 'getSettings')
  getSettings(req: catalog.GetSettingsRequest) {
    assertActsAsProvider(req.providerId);
    return this.settings.getSettings(req.providerId);
  }

  @GrpcMethod(SERVICE, 'updateSettings')
  updateSettings(req: catalog.UpdateSettingsRequest) {
    assertActsAsProvider(req.providerId);
    return this.settings.update(req);
  }

  // ---- services
  @GrpcMethod(SERVICE, 'listServices')
  async listServices(req: catalog.ListServicesRequest): Promise<catalog.ListServicesResponse> {
    assertActsAsProvider(req.providerId);
    return {items: await this.services.list(req.providerId, req.includeArchived)};
  }

  @GrpcMethod(SERVICE, 'createService')
  createService(req: catalog.CreateServiceRequest) {
    assertActsAsProvider(req.providerId);
    return this.services.create(req);
  }

  @GrpcMethod(SERVICE, 'updateService')
  updateService(req: catalog.UpdateServiceRequest) {
    assertActsAsProvider(req.providerId);
    return this.services.update(req);
  }

  @GrpcMethod(SERVICE, 'archiveService')
  archiveService(req: catalog.ArchiveServiceRequest) {
    assertActsAsProvider(req.providerId);
    return this.services.archive(req.providerId, req.id);
  }

  // ---- schedule
  @GrpcMethod(SERVICE, 'getSchedule')
  getSchedule(req: catalog.GetScheduleRequest) {
    assertActsAsProvider(req.providerId);
    return this.schedule.get(req.providerId);
  }

  @GrpcMethod(SERVICE, 'replaceSchedule')
  replaceSchedule(req: catalog.ReplaceScheduleRequest) {
    assertActsAsProvider(req.providerId);
    return this.schedule.replace(req.providerId, req.intervals);
  }

  // ---- exceptions
  @GrpcMethod(SERVICE, 'listExceptions')
  async listExceptions(req: catalog.ListExceptionsRequest): Promise<catalog.ListExceptionsResponse> {
    assertActsAsProvider(req.providerId);
    return {items: await this.exceptions.list(req)};
  }

  @GrpcMethod(SERVICE, 'createException')
  createException(req: catalog.CreateExceptionRequest) {
    assertActsAsProvider(req.providerId);
    return this.exceptions.create(req);
  }

  @GrpcMethod(SERVICE, 'deleteException')
  async deleteException(req: catalog.DeleteExceptionRequest): Promise<common.Empty> {
    assertActsAsProvider(req.providerId);
    await this.exceptions.remove(req.providerId, req.id);
    return {};
  }
}
