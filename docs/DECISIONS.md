# Decisions

Choices made while building, with the reason. Newest sections are at the bottom.

## Setup and naming
- **Name lives in `src/shared/app.config.ts`.** npm and Claude Code also need a fixed name in `package.json` and in the skill folder, so renaming touches three places. HANDOFF.md lists them.
- **Node 22.19 or newer.** Lighthouse 13 needs it. Node 22 and 24 are both LTS.
- **Playwright is pinned to 1.63.0** because that is the version every test here ran on.
- **Commands run with `tsx`, no build needed.** `npm run build` and `npm start` exist for people who want compiled output.

## Phase 1: checks
- **One network guard for everything.** Chromium, Lighthouse and our own requests all go through a small proxy in our process (`src/checks/guard.ts`). It resolves the name once, refuses private addresses and connects to the exact address it checked. This covers redirects, images, frames, scripts and DNS rebinding in one place.
- **Only ports 80, 443, 8080 and 8443** can be reached.
- **Localhost is allowed only through a constructor option that tests pass.** No flag, setting or environment variable turns it on.
- **Behind a company proxy (`HTTPS_PROXY`)** connections go through that proxy. It resolves names we cannot, so for those names the private address check is limited to what local DNS shows. Certificate checks are "unknown" there, because such proxies replace certificates.
- **Chromium keeps its sandbox on**, since it opens untrusted pages. It is off only for root, or with a printed warning where Linux does not allow it.
- **"Site down" needs two failed tries and proof that this computer is online.** Timeouts are "unknown", because firewalls often drop automated visits.
- **robots.txt server errors mean "stay out"** (RFC 9309), except for the single home page visit that tells us whether the site works.
- **The visit identifies itself**: the tool name is added to a normal phone or desktop User-Agent.
- **"Not found" is a problem only if every useful page was read.** Address, hours and booking also need a language the text rules know (English, Spanish, French, German, Italian, Portuguese, Dutch). Otherwise the result is "unknown".
- **A plain-text phone number is worded carefully**, because some phones make such numbers tappable on their own.
- **Slow means over 4 seconds** for the main content in the lab test, the "poor" line used by Google's web.dev.
- **Login, cart, delete and similar links are never opened**, even to test whether they work.

## Phase 2: finding and ranking leads
- **OpenStreetMap requests go out one at a time**, at most one a second, with an identifying User-Agent. Places are cached for 30 days and business lists for a day. After a "too busy" answer the tool waits 30 seconds and tries once more.
- **Common business words map to OpenStreetMap tags** in `src/leads/osm-tags.ts`. For anything else Claude passes tags with `--tags`.
- **`contactUrl` is empty by default.** Adding someone's address without asking would be wrong. HANDOFF.md says when to set it.
- **Duplicates** share a name within a short distance, a phone number or a website. The same name far apart is kept.
- **Chains** are businesses with a brand tag, names on a short list, or names that appear three or more times. Small local groups can be removed by mistake.
- **Emails that look like a person's private address are dropped.** Only addresses at the business's own domain, or that contain the business name or a general word such as "info", are saved.
- **"No website found" needs a recorded web search**, so the claim can be shown with its proof.
- **Score out of 100:** 50 for problems, 20 for ways to reach the business, 30 for fit. Businesses where no website was found get up to 12 extra points within the problem part, because one finding covers the whole need. From 65 is high, from 40 is medium.
- **Severity comes from code**, not from Claude.
- **Nearby competitors are chosen by code** from the same run, so every name has a source link.

## Phase 3: skill and commands
- **The save command is the gate.** It rejects evidence IDs that do not exist, IDs that do not fit the type of problem, `unknown` results, numbers missing from the cited evidence, and banned wording. The lead counts as saved only after its PDF exists.
- **Claude can write only in the `work` folder of the run**, not in the whole run folder. Otherwise it could edit the evidence file and get past the gate.
- **The wording check is a list of patterns.** It catches jargon, scare words, "will" about impact and em dashes. It cannot judge every sentence.

## Phase 4: reports
- **Fonts are embedded and the page is printed offline with JavaScript off**, so text from a website cannot load or run anything.
- **Long text gets a tighter layout** instead of a third page.
- **Alphabets outside Latin, Greek and Cyrillic use the computer's own fonts.** They looked right here. A computer without such fonts would show boxes.

## Phase 5: server and running Claude
- **City, business type and service are not in the prompt.** Claude reads them through the `info` command, and the prompt goes in through standard input, so nothing passes through a shell.
- **`--permission-mode dontAsk` with a short allow list.** Everything else is refused without asking. Tested with the real command: reading outside the run folder, `curl`, chained commands and editing the evidence file were all refused.
- **`--setting-sources project`** keeps the user's personal hooks, plugins and permissions out of a run. A sign-in that depends on an `apiKeyHelper` in personal settings is not loaded, so those users need another sign-in method.
- **The sign-in check uses `claude auth status`** and keeps only yes or no.
- **Limits:** 30 turns plus 14 per lead, and 12 minutes plus 5 per lead with a ceiling of 150 minutes. These are estimates, in `app.config.ts`.
- **Live progress is read from the run's event file**, so a reload or reconnect misses nothing and runs started in a terminal can be followed too.
- **A terminal run with no activity for two hours counts as interrupted** when the server starts.
- **Host and Origin checks replace a login.** Other programs on the same computer can still call the API.
- **Screenshots and PDFs are served only if the lead's evidence lists them.**

## Phase 6: mock mode
- **The sample data comes from the real pipeline** run on the local test sites, then stored under fictional names. Coordinates are in the open ocean and links use `example.com`.
