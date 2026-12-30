import { OsmProvider } from './osm.ts';
import type { LeadProvider } from './provider.ts';

/** Every source used by "find". Add new providers here. */
export const createProviders = (cacheDir: string): LeadProvider[] => [new OsmProvider(cacheDir)];
