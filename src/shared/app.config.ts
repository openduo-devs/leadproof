/**
 * The one place that holds the product name and tunable limits.
 * To rename the tool see "Renaming" in docs/HANDOFF.md.
 * This file must stay free of Node imports so /web can import it.
 */
export const APP = {
  name: 'leadproof',
  version: '0.1.0',
  /** Optional public URL or email sent in the User-Agent so OpenStreetMap can reach whoever runs this. */
  contactUrl: '',
  port: 4620,
  leads: { default: 10, max: 25 },
  claude: {
    /** Turn limit = base + perLead * leads. */
    turnsBase: 30,
    turnsPerLead: 14,
    /** Time limit in minutes = base + perLead * leads, never above max. */
    minutesBase: 12,
    minutesPerLead: 5,
    minutesMax: 150,
  },
  checks: {
    extraPages: 3,
    maxLinks: 10,
    navigationTimeoutMs: 25_000,
    requestTimeoutMs: 12_000,
    /** Minimum gap between requests this tool starts to one host. */
    hostGapMs: 700,
  },
  google: {
    searchUrl: 'https://places.googleapis.com/v1/places:searchText',
    /** Each request can cost the user money once Google's free monthly amount is used. */
    maxRequestsPerRun: 3,
  },
  osm: {
    nominatimUrl: 'https://nominatim.openstreetmap.org/search',
    /** Public servers, tried in order. The next one is used only when a server cannot be reached. */
    overpassUrls: ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'],
    attribution: '© OpenStreetMap contributors',
    attributionUrl: 'https://www.openstreetmap.org/copyright',
  },
} as const;

export const userAgent = (): string =>
  `${APP.name}/${APP.version}${APP.contactUrl ? ` (+${APP.contactUrl})` : ''}`;
