# Handoff for the web app and README

## Start it

    npm run setup
    npm run dev:mock

`setup` installs packages and Chromium and checks the computer. `dev:mock` serves fictional data on every endpoint at http://127.0.0.1:4620. The real server is `npm run dev`. `PORT=5000 npm run dev` uses another port.

## Where your code goes

- Your source goes in `/web`. Nothing there exists yet and nothing else in the repository touches it.
- Build into `/web/dist`. When `web/dist/index.html` exists as the server starts, it is served at `/`. Unknown page addresses also get it, so client-side routes work.
- If `/web` gets its own `package.json`, keep its scripts separate. The root `tsconfig.json` does not include `/web`.

### Working with your own development server

Either proxy `/api` to `http://127.0.0.1:4620`, or call it directly. With Vite's proxy, keep `changeOrigin: true`, because the server checks the Host header:

```ts
server: { proxy: { '/api': { target: 'http://127.0.0.1:4620', changeOrigin: true } } }
```

The browser still sends your page's Origin through a proxy, so that origin must be allowed too. Mock mode already allows `http://localhost:5173` and `http://127.0.0.1:5173`. For the real server, or for another port:

    DEV_ORIGIN=http://localhost:5173 npm run dev

## Types

`src/shared/index.ts` exports every Zod schema and its type under the same name, and has no Node code, so the web app can import it:

```ts
import { LeadDetail, RunEvent, type RunSummary } from '../../src/shared/index.ts';
```

Imports end in `.ts`. Set `allowImportingTsExtensions` in your `tsconfig.json`, and make sure `zod` resolves (it is in the root `node_modules`).

`docs/API.md` describes every endpoint, error and event.

## Sample data

`fixtures/sample` holds two fictional runs that `dev:mock` copies to `data/mock` at each start, so edits reset on restart:

- a finished run with six leads (four website reports, one with no website found, one with only a social page) and two skipped businesses
- a run that hit the usage limit and kept one lead

Starting a run in mock mode plays about one step a second. To see an error state, type `fail:` and a code as the city:

    fail:CLAUDE_USAGE_LIMIT     starts, saves one lead, then fails
    fail:NO_LEADS_FOUND         finds nothing
    fail:CLAUDE_NOT_INSTALLED   refused at once with 503

Any run error code in `docs/API.md` works.

## Things to get right in the interface

- **Treat all lead text as plain text.** Names, evidence and links can come from strangers' websites. Never insert them as HTML, and only link to `http` and `https` addresses.
- Show `© OpenStreetMap contributors`, linked to `attribution.url`, wherever leads are listed. This is a licence requirement.
- Say "we couldn't find a website", never "no website".
- Show `unknown` checks as "not checked", not as faults, and label speed numbers as a lab test.
- Show `place` near the start of a run, so a wrong city is easy to spot.
- Offer a choice between all businesses and only those without a website (`leadType`).
- There is no send button on purpose. Offer "copy message" and let the user set the status.
- Names can be long, right to left, or in any alphabet. `dir="auto"` helps.

## What the README should mention

**Requirements:** Node 22.19 or newer, Claude Code installed and signed in on the same computer, a Claude plan or API access with room for the work, an internet connection, and about 1 GB of disk space for packages and Chromium.

**Setup:** `npm run setup`, then `npm run dev`. On Linux, Chromium may also need `npx playwright install-deps chromium`.

**Two ways to use it:** through the local web app, or inside Claude Code by typing `/leadproof` in this folder.

**Limits:**
- 10 leads by default, 25 at most, one run at a time. A run takes several minutes per lead and uses the owner's Claude allowance.
- OpenStreetMap does not list every business. Claude adds more through web search.
- Some websites block automated visits. Those checks come out as "unknown".
- Speed numbers are lab tests, not real visitor data.
- "We couldn't find a website" can be wrong. People should check before they send anything.
- It drafts messages and never sends them. Rules on contacting businesses differ by country, and following them is up to the user.
- Everything stays on the user's computer in `/data`, except what Claude Code sends to Anthropic and the requests to OpenStreetMap and the websites being checked.

**OpenStreetMap credit:** "Business data © OpenStreetMap contributors, available under the Open Database License", linked to https://www.openstreetmap.org/copyright.

**OpenStreetMap usage policy, please make this easy to see.** The public Nominatim service asks tools like this one to point their users to its policy: https://operations.osmfoundation.org/policies/nominatim/. In short: at most one request a second, a User-Agent that identifies the app, cached results, visible credit, and no bulk use. The code already does this. Anyone who publishes a fork or runs it a lot should set `contactUrl` in `src/shared/app.config.ts`, so OpenStreetMap can reach them, and use their own Nominatim or Overpass server for heavy use.

## Google Maps suggestions (optional)

Users can copy `.env.example` to `.env` and add their own Google key. The README should say:

- It needs a Google Cloud project with billing on and "Places API (New)" enabled. Restrict the key to that API and set a daily quota.
- Each run makes up to 3 requests, billed at Google's Text Search Enterprise rate after the free monthly amount.
- Google forbids saving or reusing its Maps content, and using it in a listings or directory service: https://cloud.google.com/maps-platform/terms. The tool uses the results only as hints for a separate web search. Whether that use is allowed is for each user to decide.

The API reports only whether a key is set. Never ask for the key in the web app.

## If Claude Code's sandbox is on

Inside Claude Code, the sandbox stops the website checks: they start Chromium, open a local port and visit arbitrary websites. The user can let only this tool's commands run outside it, by adding this to `.claude/settings.local.json` in the project (git ignores that file):

```json
{ "sandbox": { "excludedCommands": ["npm run -s lp -- *"] } }
```

This is the user's choice, so the project does not ship it. Runs started through `npm run dev` do not load the user's personal settings, so a sandbox turned on there does not affect them.

## Renaming the tool

npm and Claude Code need a fixed name, so change it in these places:

1. `name` in `src/shared/app.config.ts` (used everywhere in the code, the reports and the User-Agent)
2. `name` in `package.json`, then run `npm install`
3. The folder `.claude/skills/leadproof` and `name:` inside its `SKILL.md`

LICENSE, CONTRIBUTING.md and these docs mention the name in text.

## Good to know

- `npm run check -- https://shop.example.com` checks one website without Claude and writes a PDF to `data/checks`.
- `npm run lp -- doctor` shows what is missing on a computer.
- Keep the data folder inside the project. Claude works from a folder in it and finds the project's commands that way.
- Runs started inside Claude Code also show up in the API, with `source: "terminal"`.
