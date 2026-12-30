import { z } from 'zod';
import { APP } from './app.config.ts';

/* ---------- ids and small helpers ---------- */

export const RunId = z.string().regex(/^r\d{8}-[a-z0-9]{6}$/, 'Not a valid run id');
export const LeadId = z.string().regex(/^r\d{8}-[a-z0-9]{6}-\d{2,3}$/, 'Not a valid lead id');
export const EvidenceId = z.string().regex(/^E\d{2,4}$/, 'Evidence ids look like E01');
export const ScreenshotName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,60}\.jpg$/, 'Not a valid screenshot name');
export const IsoDate = z.iso.datetime();
/** Only http and https. Blocks javascript: and data: links from reaching the UI or a report. */
export const HttpUrl = z.url({ protocol: /^https?$/ }).max(2000);

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;
const line = (max: number) =>
  z.string().trim().min(1).max(max).refine((s) => !CONTROL.test(s), 'Must be a single line without control characters');

/* ---------- settings ---------- */

export const Settings = z.object({
  name: z.string().trim().max(100).default(''),
  business: z.string().trim().max(120).default(''),
  service: z.string().trim().max(160).default(''),
  contact: z.string().trim().max(200).default(''),
});
export type Settings = z.infer<typeof Settings>;
/** PUT /api/settings replaces everything, so all four fields are required. Use "" to clear one. */
export const SettingsInput = z.strictObject({
  name: z.string().trim().max(100),
  business: z.string().trim().max(120),
  service: z.string().trim().max(160),
  contact: z.string().trim().max(200),
});

/* ---------- evidence ---------- */

export const CheckName = z.enum([
  'reachable', 'https', 'certificate', 'robots',
  'screenshot_mobile', 'screenshot_desktop',
  'viewport', 'sideways_scroll', 'text_size',
  'phone_link', 'contact_form', 'address', 'directions', 'opening_hours', 'booking_link',
  'broken_links', 'page_title', 'meta_description',
  'performance_score', 'main_content_time', 'first_content_time', 'blocking_time', 'layout_shift', 'speed_index',
  'website_search',
]);
export type CheckName = z.infer<typeof CheckName>;

/** "unknown" means the check could not be completed. It is never a problem. */
export const EvidenceStatus = z.enum(['ok', 'problem', 'info', 'unknown']);
export type EvidenceStatus = z.infer<typeof EvidenceStatus>;

export const Evidence = z.object({
  id: EvidenceId,
  check: CheckName,
  status: EvidenceStatus,
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  unit: z.string().optional(),
  /** One plain sentence that can be shown to a business owner. */
  display: z.string(),
  method: z.enum(['browser', 'http', 'lab_test', 'web_search']),
  url: z.string().optional(),
  screenshot: ScreenshotName.optional(),
  details: z.array(z.string()).optional(),
  capturedAt: IsoDate,
});
export type Evidence = z.infer<typeof Evidence>;

/* ---------- problems ---------- */

export const ProblemType = z.enum([
  'site_down', 'certificate_error', 'not_secure', 'slow_load',
  'no_mobile_layout', 'sideways_scroll', 'tiny_text',
  'phone_not_tappable', 'no_phone', 'no_contact_form', 'no_address', 'no_directions', 'no_hours', 'no_booking',
  'broken_links', 'missing_title', 'missing_description', 'visual_issue',
  'no_website_found', 'social_only',
]);
export type ProblemType = z.infer<typeof ProblemType>;

export const Problem = z.object({
  type: ProblemType,
  title: line(90),
  problem: line(320),
  why: line(320),
  fix: line(320),
  /** 1 (minor) to 5 (serious). Set by code, never by the model. */
  severity: z.number().int().min(1).max(5),
  evidenceIds: z.array(EvidenceId).min(1).max(6),
});
export type Problem = z.infer<typeof Problem>;

/* ---------- leads ---------- */

export const WebsiteStatus = z.enum(['has_website', 'social_only', 'none_found', 'unknown']);
export type WebsiteStatus = z.infer<typeof WebsiteStatus>;

export const SourceRef = z.object({
  provider: z.string().max(40),
  url: HttpUrl,
  retrievedAt: IsoDate,
  attribution: z.string().optional(),
});
export type SourceRef = z.infer<typeof SourceRef>;

export const WebSearchNote = z.object({
  query: line(200),
  /** What came back, in one plain sentence. */
  found: line(300),
  urls: z.array(HttpUrl).max(8).default([]),
});
export type WebSearchNote = z.infer<typeof WebSearchNote>;

export const Website = z.object({
  status: WebsiteStatus,
  url: HttpUrl.optional(),
  socialUrls: z.array(HttpUrl).max(6).default([]),
  /** Website listed in the source data. Not verified until status is set. */
  listedUrl: HttpUrl.optional(),
  searches: z.array(WebSearchNote).default([]),
  verifiedAt: IsoDate.optional(),
});
export type Website = z.infer<typeof Website>;

export const RankLevel = z.enum(['high', 'medium', 'low']);
export type RankLevel = z.infer<typeof RankLevel>;

export const Rank = z.object({
  level: RankLevel,
  score: z.number().int().min(0).max(100),
  reasons: z.array(z.string()).min(1),
});
export type Rank = z.infer<typeof Rank>;

export const LeadStatus = z.enum(['not_sent', 'sent', 'replied', 'won', 'lost']);
export type LeadStatus = z.infer<typeof LeadStatus>;

export const Competitor = z.object({
  name: z.string(),
  distanceMeters: z.number().int().nonnegative().optional(),
  websiteUrl: HttpUrl,
  sourceUrl: HttpUrl,
});
export type Competitor = z.infer<typeof Competitor>;

export const OutlineSection = z.object({ section: line(60), purpose: line(200) });
export type OutlineSection = z.infer<typeof OutlineSection>;

export const Business = z.object({
  name: line(200),
  address: z.string().trim().max(300).optional(),
  phone: z.string().trim().max(60).optional(),
  email: z.email().max(200).optional(),
  location: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).optional(),
});
export type Business = z.infer<typeof Business>;

export const LeadStage = z.enum(['found', 'verified', 'checked', 'saved', 'skipped']);

export const Lead = Business.extend({
  id: LeadId,
  runId: RunId,
  businessType: z.string(),
  city: z.string(),
  stage: LeadStage,
  skipReason: z.string().optional(),
  sources: z.array(SourceRef).min(1),
  website: Website,
  problems: z.array(Problem).max(3).default([]),
  fixFirst: z.string().optional(),
  noWebsite: z
    .object({ summary: z.string(), outline: z.array(OutlineSection), competitors: z.array(Competitor).max(3) })
    .optional(),
  rank: Rank.optional(),
  message: z.string().max(3000).default(''),
  messageEvidenceIds: z.array(EvidenceId).default([]),
  status: LeadStatus.default('not_sent'),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type Lead = z.infer<typeof Lead>;

/** Short form used in lists and SSE events. */
export const LeadSummary = Lead.pick({
  id: true, runId: true, name: true, city: true, businessType: true, phone: true, email: true, status: true, updatedAt: true,
}).extend({
  websiteStatus: WebsiteStatus,
  websiteUrl: HttpUrl.optional(),
  rank: Rank,
  problems: z.array(z.object({ type: ProblemType, title: z.string(), severity: z.number() })),
});
export type LeadSummary = z.infer<typeof LeadSummary>;

export const LeadDetail = Lead.extend({
  evidence: z.array(Evidence),
  reportUrl: z.string(),
  screenshots: z.array(z.object({ name: ScreenshotName, url: z.string(), evidenceId: EvidenceId })),
});
export type LeadDetail = z.infer<typeof LeadDetail>;

export const LeadPatch = z
  .strictObject({ status: LeadStatus.optional(), message: z.string().trim().min(1).max(3000).optional() })
  .refine((p) => p.status !== undefined || p.message !== undefined, 'Send a status, a message or both');
export type LeadPatch = z.infer<typeof LeadPatch>;

/* ---------- drafts written by Claude ---------- */

const DraftProblem = Problem.omit({ severity: true }).strict();
const Fit = z.strictObject({ level: RankLevel, reason: line(200) });
const DraftMessage = z.strictObject({ text: z.string().trim().min(1).max(900), evidenceIds: z.array(EvidenceId).min(1).max(6) });

export const WebsiteDraft = z.strictObject({
  type: z.literal('website'),
  problems: z.array(DraftProblem).min(1).max(3),
  fixFirst: line(320),
  fit: Fit,
  message: DraftMessage,
});
export const NoWebsiteDraft = z.strictObject({
  type: z.literal('no_website'),
  summary: line(400),
  outline: z.array(OutlineSection).min(3).max(6),
  fit: Fit,
  message: DraftMessage,
});
export const Draft = z.discriminatedUnion('type', [WebsiteDraft, NoWebsiteDraft]);
export type Draft = z.infer<typeof Draft>;

/** Businesses Claude found with web search. */
export const AddedBusinesses = z
  .array(z.strictObject({ ...Business.shape, sourceUrl: HttpUrl, websiteUrl: HttpUrl.optional() }))
  .min(1)
  .max(25);

/* ---------- runs ---------- */

export const RunInput = z.object({
  city: line(120),
  businessType: line(80),
  service: line(160),
  limit: z.number().int().min(1).max(APP.leads.max).default(APP.leads.default),
  /** "no_website" keeps only businesses for which no website could be found. */
  leadType: z.enum(['any', 'no_website']).default('any'),
});
export type RunInput = z.infer<typeof RunInput>;

/** POST /api/runs. service falls back to the saved setting. */
export const RunRequest = z.strictObject({ ...RunInput.shape, service: RunInput.shape.service.optional() });
export type RunRequest = z.input<typeof RunRequest>;

export const ErrorCode = z.enum([
  // start-up and run errors
  'CLAUDE_NOT_INSTALLED', 'CLAUDE_NOT_SIGNED_IN', 'CLAUDE_USAGE_LIMIT', 'CLAUDE_FAILED', 'NO_INTERNET', 'NO_LEADS_FOUND',
  'TURN_LIMIT', 'TIME_LIMIT', 'INTERRUPTED', 'BROWSER_NOT_READY',
  // request errors
  'RUN_IN_PROGRESS', 'RUN_NOT_ACTIVE', 'VALIDATION', 'NOT_FOUND', 'FORBIDDEN', 'INTERNAL',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ApiErrorBody = z.object({ code: ErrorCode, message: z.string(), details: z.array(z.string()).optional() });
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;
export const ApiError = z.object({ error: ApiErrorBody });
export type ApiError = z.infer<typeof ApiError>;

export const RunStatus = z.enum(['running', 'completed', 'failed', 'cancelled']);
export type RunStatus = z.infer<typeof RunStatus>;

export const Run = z.object({
  id: RunId,
  input: RunInput,
  source: z.enum(['server', 'terminal', 'mock']),
  status: RunStatus,
  /** True when the run did not finish but some leads were saved. */
  partial: z.boolean(),
  error: ApiErrorBody.optional(),
  /** Where OpenStreetMap placed the city, so the user can spot a wrong match. */
  place: z.string().optional(),
  attribution: z.object({ text: z.string(), url: z.string() }),
  startedAt: IsoDate,
  finishedAt: IsoDate.optional(),
});
export type Run = z.infer<typeof Run>;

export const RunSummary = Run.extend({ leadCount: z.number().int(), skippedCount: z.number().int() });
export type RunSummary = z.infer<typeof RunSummary>;

export const RunDetail = RunSummary.extend({
  leads: z.array(LeadSummary),
  skipped: z.array(z.object({ id: LeadId, name: z.string(), reason: z.string() })),
});
export type RunDetail = z.infer<typeof RunDetail>;

/* ---------- live events ---------- */

export const RunEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('run_started'), at: IsoDate, input: RunInput }),
  z.object({ type: z.literal('progress'), at: IsoDate, message: z.string() }),
  z.object({ type: z.literal('businesses_found'), at: IsoDate, count: z.number().int(), provider: z.string() }),
  z.object({ type: z.literal('website_verified'), at: IsoDate, leadId: LeadId, name: z.string(), status: WebsiteStatus }),
  z.object({ type: z.literal('check_started'), at: IsoDate, leadId: LeadId, name: z.string() }),
  z.object({ type: z.literal('check_finished'), at: IsoDate, leadId: LeadId, name: z.string(), problems: z.number().int(), unknown: z.number().int() }),
  z.object({ type: z.literal('lead_saved'), at: IsoDate, lead: LeadSummary, saved: z.number().int(), target: z.number().int() }),
  z.object({ type: z.literal('lead_skipped'), at: IsoDate, leadId: LeadId, name: z.string(), reason: z.string() }),
  z.object({ type: z.literal('run_finished'), at: IsoDate, status: RunStatus, partial: z.boolean(), leadCount: z.number().int(), error: ApiErrorBody.optional() }),
]);
export type RunEvent = z.infer<typeof RunEvent>;

/* ---------- health and stats ---------- */

const HealthItem = z.object({ ok: z.boolean().nullable(), detail: z.string() });
export const Health = z.object({
  app: z.string(),
  version: z.string(),
  mock: z.boolean(),
  ready: z.boolean(),
  node: HealthItem,
  claudeInstalled: HealthItem,
  /** ok is null when sign-in state could not be detected. */
  claudeSignedIn: HealthItem,
  browser: HealthItem,
  /** Optional extra source. ok is null when no key is set, which never blocks a run. */
  googleMaps: HealthItem,
  activeRunId: RunId.nullable(),
});
export type Health = z.infer<typeof Health>;

export const Stats = z.object({
  totalLeads: z.number().int(),
  byStatus: z.record(LeadStatus, z.number().int()),
  byProblemType: z.record(ProblemType, z.number().int()),
  byRank: z.record(RankLevel, z.number().int()),
});
export type Stats = z.infer<typeof Stats>;
