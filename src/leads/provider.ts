import type { Business, SourceRef } from '../shared/index.ts';

export interface FoundBusiness extends Business {
  websiteUrl?: string;
  socialUrls?: string[];
  source: SourceRef;
  /** Set when the source marks the business as part of a chain or as closed. */
  chain?: boolean;
  closed?: boolean;
}

export interface SearchQuery {
  city: string;
  businessType: string;
  /** Optional provider hints, such as OpenStreetMap tags. */
  tags?: string[];
}

export interface SearchResult {
  /** How the provider understood the city. */
  place: string;
  businesses: FoundBusiness[];
}

/** Implement this to add another source of businesses, then list it in providers.ts. */
export interface LeadProvider {
  id: string;
  label: string;
  search(query: SearchQuery): Promise<SearchResult>;
}

export type ProviderErrorCode = 'NO_INTERNET' | 'BUSY' | 'PLACE_NOT_FOUND' | 'UNKNOWN_TYPE' | 'BAD_ANSWER';
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  constructor(code: ProviderErrorCode, message: string) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
  }
}
