import {Inject, Injectable} from '@nestjs/common';
import {Clients} from './clients.js';
import {CONFIG, type Config} from './config.js';

/** slug -> provider id via `Catalog.GetProviderBySlug`, cached (slugs never change). Unknown slug -> 404 from catalog. */
@Injectable()
export class ProviderLookup {
  private readonly cache = new Map<string, {id: string; expiresAt: number}>();

  constructor(
    private readonly clients: Clients,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async idForSlug(slug: string): Promise<string> {
    const hit = this.cache.get(slug);
    if (hit && hit.expiresAt > Date.now()) return hit.id;
    const provider = await this.clients.catalog.getProviderBySlug({slug});
    if (this.config.SLUG_CACHE_TTL_MS > 0) {
      if (this.cache.size >= 5000) this.cache.clear();
      this.cache.set(slug, {id: provider.id, expiresAt: Date.now() + this.config.SLUG_CACHE_TTL_MS});
    }
    return provider.id;
  }
}
