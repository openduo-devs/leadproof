# API

Base address: `http://127.0.0.1:4620`. Everything is JSON unless noted. Times are ISO 8601 in UTC.

The exact shapes are Zod schemas in `src/shared/schemas.ts`. If this page and the schemas ever differ, the schemas are right.

Run `npm run dev:mock` to get every answer below from fictional data, without Claude or internet.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Is everything installed and ready |
| GET, PUT | `/api/settings` | Who is sending the reports |
| POST, GET | `/api/runs` | Start a run, list runs |
| GET | `/api/runs/:id` | One run with its leads |
| GET | `/api/runs/:id/events` | Live progress |
| POST | `/api/runs/:id/cancel` | Stop a run |
| GET, PATCH | `/api/leads/:id` | One lead, change status or message |
| GET | `/api/leads/:id/report.pdf` | The report |
| GET | `/api/leads/:id/screenshots/:name` | A picture |
| GET | `/api/stats` | Counts |

## Errors

Every error has the same shape. `details` is present for `VALIDATION`.

```json
{ "error": { "code": "VALIDATION", "message": "Some of the values are not valid.", "details": ["limit: Too big: expected number to be <=25"] } }
```

`message` can be shown to the user. Decide what to do by `code`.

| Code | HTTP | Meaning |
| --- | --- | --- |
| `VALIDATION` | 400 | A value is missing or wrong, or the body is not JSON |
| `FORBIDDEN` | 403 | The request came from another website or host name |
| `NOT_FOUND` | 404 | No such run, lead, file or address |
| `RUN_IN_PROGRESS` | 409 | Only one run at a time |
| `RUN_NOT_ACTIVE` | 409 | Cancel was called on a run that already ended |
| `CLAUDE_NOT_INSTALLED` | 503 | The `claude` command was not found |
| `CLAUDE_NOT_SIGNED_IN` | 503 | The user must run `claude` in a terminal and sign in |
| `BROWSER_NOT_READY` | 503 | Chromium is missing, run `npm run setup` |
| `INTERNAL` | 500 | A bug or a full disk |

A run that has already started reports its error on the run and in the last event, not as an HTTP status:

| Code | Meaning |
| --- | --- |
| `CLAUDE_NOT_SIGNED_IN` | The sign-in expired during the run |
| `CLAUDE_USAGE_LIMIT` | The user's Claude usage limit was reached |
| `NO_INTERNET` | Claude could not be reached |
| `NO_LEADS_FOUND` | Nothing worth reporting was found |
| `TURN_LIMIT`, `TIME_LIMIT` | The run hit its step or time limit |
| `INTERRUPTED` | The server was stopped during the run |
| `CLAUDE_FAILED` | Claude stopped for another reason |

Leads saved before the error are kept. `partial` is then `true`.

## GET /api/health

```json
{
  "app": "leadproof", "version": "0.1.0", "mock": false, "ready": true,
  "node": { "ok": true, "detail": "Version 22.24.0" },
  "claudeInstalled": { "ok": true, "detail": "Version 2.1.358" },
  "claudeSignedIn": { "ok": true, "detail": "Signed in" },
  "browser": { "ok": true, "detail": "Chromium 159.0.8154.112" },
  "googleMaps": { "ok": null, "detail": "Optional, not set up." },
  "activeRunId": null
}
```

`ok` can be `null`, which means it could not be detected. A run may still work then. `googleMaps` is an optional extra and never blocks a run. `activeRunId` lets a reloaded page find the run in progress.

## GET and PUT /api/settings

```json
{ "name": "Robin Vale", "business": "Vale Web Studio", "service": "Websites for local businesses", "contact": "hello@valeweb.example.com, (555) 010-0190" }
```

PUT replaces all four fields, so send all of them. Use `""` to clear one. It returns the saved settings. `contact` is one line of up to 200 characters and appears in reports.

After a change, each report is rebuilt the next time it is opened, which takes a few seconds. Messages already written are not changed.

Errors: `VALIDATION`.

## POST /api/runs

```json
{ "city": "Harborview", "businessType": "plumbers", "service": "Websites", "limit": 10, "leadType": "any" }
```

- `city` and `businessType` are required. A country or region helps with common names: `"Newport, Wales"`.
- `service` falls back to the saved setting. If both are empty the answer is `VALIDATION`.
- `limit` is 1 to 25, and 10 if left out.
- `leadType` is `any` (the default) or `no_website`, which returns only businesses for which no website could be found.

Answer, 202:

```json
{
  "id": "r20260105-k3x9ab",
  "input": { "city": "Harborview", "businessType": "plumbers", "service": "Websites", "limit": 10, "leadType": "any" },
  "source": "server", "status": "running", "partial": false,
  "startedAt": "2026-01-05T09:00:00.000Z",
  "attribution": { "text": "© OpenStreetMap contributors", "url": "https://www.openstreetmap.org/copyright" },
  "leadCount": 0, "skippedCount": 0
}
```

Errors: `VALIDATION`, `RUN_IN_PROGRESS`, `CLAUDE_NOT_INSTALLED`, `CLAUDE_NOT_SIGNED_IN`, `BROWSER_NOT_READY`.

## GET /api/runs

`{ "runs": [ ... ] }`, newest first, each in the shape above. More fields can appear:

- `status`: `running`, `completed`, `failed` or `cancelled`
- `error`: `{ code, message }` when it failed
- `place`: where OpenStreetMap placed the city. Show it, so a wrong match is easy to spot.
- `finishedAt`
- `source`: `server`, `terminal` (started inside Claude Code) or `mock`

## GET /api/runs/:id

The same fields plus `leads` and `skipped`. Leads are sorted, best first.

```json
{
  "id": "r20260105-k3x9ab", "status": "completed", "leadCount": 6, "skippedCount": 1, "place": "Harborview, Example County",
  "leads": [
    {
      "id": "r20260105-k3x9ab-05", "runId": "r20260105-k3x9ab",
      "name": "Maris Upholstery", "city": "Harborview", "businessType": "independent shops and trades", "phone": "(555) 010-0112",
      "status": "not_sent", "updatedAt": "2026-01-05T09:12:31.684Z",
      "websiteStatus": "none_found",
      "rank": { "level": "high", "score": 82, "reasons": ["Serious problem: We couldn't find a website", "Can be reached by phone.", "A first website is exactly what this service offers."] },
      "problems": [{ "type": "no_website_found", "title": "We couldn't find a website", "severity": 5 }]
    }
  ],
  "skipped": [{ "id": "r20260105-k3x9ab-04", "name": "Alder & Finch Bakery", "reason": "The website works well and no problems were found." }]
}
```

(Shortened: the fields shown under POST are here too.)

`websiteStatus` is `has_website`, `social_only`, `none_found` or `unknown`. For `none_found`, say "we couldn't find a website", never "has no website".

Errors: `NOT_FOUND`.

## GET /api/runs/:id/events

Server-sent events. Use `EventSource`. The stream starts with everything that already happened, then continues live, and ends after `run_finished`.

    id: 6
    event: lead_saved
    data: {"type":"lead_saved","at":"2026-01-05T09:03:12.000Z","lead":{ ... },"saved":1,"target":10}

| Event | Fields besides `type` and `at` |
| --- | --- |
| `run_started` | `input` |
| `progress` | `message`, a sentence that can be shown |
| `businesses_found` | `count`, `provider`. Can happen more than once |
| `website_verified` | `leadId`, `name`, `status` |
| `check_started` | `leadId`, `name` |
| `check_finished` | `leadId`, `name`, `problems`, `unknown` |
| `lead_saved` | `lead` (as in the list above), `saved`, `target` |
| `lead_skipped` | `leadId`, `name`, `reason` |
| `run_finished` | `status`, `partial`, `leadCount`, `error` if it failed |

```ts
const source = new EventSource(`/api/runs/${id}/events`);
source.addEventListener('lead_saved', (e) => addLead(JSON.parse(e.data).lead));
source.addEventListener('run_finished', (e) => { source.close(); finish(JSON.parse(e.data)); });
```

Reconnecting is automatic and misses nothing. To resume by hand, add `?after=6` with the last `id` you saw. The answer is 204 when the run is over and there is nothing left to send.

Errors: `NOT_FOUND`.

## POST /api/runs/:id/cancel

No body. Stops Claude and the browser, which can take a few seconds, then returns the run with `"status": "cancelled"`. Saved leads are kept.

Errors: `NOT_FOUND`, `RUN_NOT_ACTIVE`.

## GET /api/leads/:id

```json
{
  "id": "r20260105-k3x9ab-01", "runId": "r20260105-k3x9ab", "stage": "saved",
  "name": "Copper Kettle Plumbing", "businessType": "plumbers", "city": "Harborview",
  "address": "4 Quay Road, Harborview", "phone": "(555) 010-0177", "location": { "lat": 10.2, "lon": -30 },
  "sources": [{ "provider": "openstreetmap", "url": "https://map.example.com/node/1", "retrievedAt": "2026-01-05T09:00:04.000Z", "attribution": "© OpenStreetMap contributors" }],
  "website": {
    "status": "has_website", "url": "https://copperkettle.example.com/", "listedUrl": "https://copperkettle.example.com/",
    "socialUrls": [], "searches": [], "verifiedAt": "2026-01-05T09:00:20.000Z"
  },
  "problems": [
    {
      "type": "phone_not_tappable", "severity": 3, "evidenceIds": ["E10"],
      "title": "Your phone number does not start a call when tapped",
      "problem": "The number on the home page is plain text, not a link that starts a call.",
      "why": "On some phones people may have to copy the number by hand, and may try someone else.",
      "fix": "Turn the number into a link that starts a call, and put it at the top of the page."
    }
  ],
  "fixFirst": "Start with the phone number. It is a small change.",
  "rank": { "level": "high", "score": 70, "reasons": ["Noticeable problem: Your phone number does not start a call when tapped", "Can be reached by phone."] },
  "message": "Hello, I looked at the Copper Kettle Plumbing website on a phone and ...", "messageEvidenceIds": ["E10"],
  "status": "not_sent", "createdAt": "2026-01-05T09:00:04.000Z", "updatedAt": "2026-01-05T09:03:12.000Z",
  "evidence": [
    {
      "id": "E10", "check": "phone_link", "status": "problem", "value": "not_linked",
      "display": "A phone number is shown as plain text and is not set up to start a call when tapped.",
      "method": "browser", "url": "https://copperkettle.example.com/", "capturedAt": "2026-01-05T09:00:40.000Z"
    }
  ],
  "reportUrl": "/api/leads/r20260105-k3x9ab-01/report.pdf",
  "screenshots": [{ "name": "mobile.jpg", "url": "/api/leads/r20260105-k3x9ab-01/screenshots/mobile.jpg", "evidenceId": "E03" }]
}
```

- `problems` holds up to 3, most important first. `severity` goes from 1 to 5.
- `evidence[].status` is `ok`, `problem`, `info` or `unknown`. `unknown` means the check could not be completed. Do not show it as a fault.
- `evidence[].method` is `lab_test` for speed numbers. Label those as a lab test, not real visitor data.
- `address`, `phone`, `email`, `location`, `fixFirst` and `noWebsite` can be missing.

A lead with no website found has `noWebsite` instead of `fixFirst`:

```json
{
  "noWebsite": {
    "summary": "We searched for Maris Upholstery in Harborview and couldn't find a website.",
    "outline": [{ "section": "Services", "purpose": "The jobs you take on, with a short description of each." }],
    "competitors": [{ "name": "Old Town Barbers", "distanceMeters": 111, "websiteUrl": "https://oldtownbarbers.example.com/", "sourceUrl": "https://map.example.com/node/2" }]
  }
}
```

Errors: `NOT_FOUND`. Leads that are not finished yet, or were skipped, are also "not found".

## PATCH /api/leads/:id

Send either field or both. Returns the whole lead.

```json
{ "status": "sent", "message": "Hello, ..." }
```

`status` is `not_sent`, `sent`, `replied`, `won` or `lost`. `message` is 1 to 3000 characters. Setting `sent` only records it. This tool never sends anything.

Errors: `VALIDATION`, `NOT_FOUND`.

## GET /api/leads/:id/report.pdf

`application/pdf`, shown inline. Use `reportUrl` in a link or an `<iframe>`. Errors: `NOT_FOUND`.

## GET /api/leads/:id/screenshots/:name

`image/jpeg`. Use the `url` values in `screenshots`. Errors: `NOT_FOUND`.

## GET /api/stats

```json
{
  "totalLeads": 7,
  "byStatus": { "not_sent": 4, "sent": 1, "replied": 1, "won": 1, "lost": 0 },
  "byProblemType": { "site_down": 1, "slow_load": 1, "phone_not_tappable": 2 },
  "byRank": { "high": 5, "medium": 2, "low": 0 }
}
```

`byProblemType` always lists all 20 types, zeros included. A lead can count in several.

## Any other address

With `web/dist/index.html` present, the server serves that folder, and page addresses it does not know get `index.html` so client-side routes work. Without it, `GET /` returns one line of plain text.
