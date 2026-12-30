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
- **Two public Overpass servers are listed.** The second is used only when the first cannot be reached. A "too busy" answer is respected and never worked around.
- **Common business words map to OpenStreetMap tags** in `src/leads/osm-tags.ts`. For anything else Claude passes tags with `--tags`.
- **`contactUrl` is empty by default.** Adding someone's address without asking would be wrong. HANDOFF.md says when to set it.
- **Duplicates** share a name within a short distance, a phone number or a website. The same name far apart is kept.
- **Chains** are businesses with a brand tag, names on a short list, or names that appear three or more times. Small local groups can be removed by mistake.
- **Emails that look like a person's private address are dropped.** Only general ones such as info@, or ones that contain the business name, are saved.
- **"No website found" needs a recorded web search**, so the claim can be shown with its proof.
- **Score out of 100:** 50 for problems, 20 for ways to reach the business, 30 for fit. Businesses where no website was found get up to 12 extra points within the problem part, because one finding covers the whole need. From 65 is high, from 40 is medium.
- **Severity comes from code**, not from Claude.
- **Nearby competitors are chosen by code** from the same run, so every name has a source link.

## Phase 3: skill and commands
- **The save command is the gate.** It rejects evidence IDs that do not exist, IDs that do not fit the type of problem, `unknown` results, numbers missing from the cited evidence, and banned wording. The lead counts as saved only after its PDF exists.
- **Claude can write only in the `work` folder of the run**, not in the whole run folder. Otherwise it could edit the evidence file and get past the gate.
- **Searches must be real.** During a server run the server records every search result from Claude's output, and the commands refuse queries and links that are not in that record. This was added after a real run cited a link nobody could trace. Runs started inside Claude Code have no such record, so there the links are only as good as Claude's copying.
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
- **A screenshot is served only if the lead's evidence lists it.**

## Phase 6: mock mode
- **The sample data comes from the real pipeline** run on the local test sites, then stored under fictional names. Coordinates are in the open ocean and links use `example.com`.

## Phase 7: what was tested, 30 December 2026
All of this ran on Linux with Node 22.24, Claude Code 2.1.358 and Chromium 159.

- **Automatic tests** cover schemas, ranking, duplicates, the evidence rule, address blocking, local test sites, reports, the commands, every endpoint, cancel, errors and partial results.
- **Real websites** checked from the command line: three, each with a PDF.
- **Real server runs with Claude:** two finished with 2 leads each, for cafes in Whitby, England, with live OpenStreetMap data. One more was cancelled partway and left no processes behind.
- **Real run of the skill inside Claude Code**, without a person answering, on one website.
- **PDFs** of both types were looked at, including long names, Japanese, Arabic and Cyrillic.

Not tested:
- Windows and macOS.
- The Chromium download in `npm run setup`. The test computer already had the browser. The other parts of `setup` were run on their own.
- A real run that writes a website report for a local business. The test network blocked those websites, so Claude skipped them, as it should.
- A real usage limit, a real expired sign-in, and runs with more than 2 leads. The first two were played by a stand-in for the `claude` command.
- A question and answer session with the skill, where it has to ask for missing input.

## After the first install on a Mac
- **`npm run setup` is a small script** that removes `npm_config_allow_scripts` from the environment before installing. Recent npm versions stop with `EALLOWSCRIPTS` when that variable is set. npm then uses `package.json` and `.npmrc`, so no extra install scripts are allowed.
- **Commands start with `node --import tsx`** instead of the `tsx` program, which opens a local pipe that Claude Code's sandbox refuses on a Mac.

## No-website mode and Google Maps
- **`leadType: "no_website"`** saves only businesses for which no website was found. Up to ten with a listed website stay in the run as possible competitors for the report.
- **Google Maps is never scraped.** The official Places API is used, only with the user's own key.
- **Google's results are never written to disk.** Its terms forbid saving names and addresses and creating content from them. The `suggest` command only prints hints. Claude then searches the web, and a business is saved only with what that other source shows. Google links are refused as a source.
- **This is a cautious reading of the terms, not legal advice.** The names Claude searches for still show up in the run's search record, and Google also restricts use in listings or directory services. So the feature is off unless a key is set.
- **The key is read only from `.env`** by the command itself. It is removed from the environment that Claude gets and never returned by the API.
- **Three requests per run at most**, because each one can cost money.
- **Tested:** one real server run in no-website mode saved 2 leads. Google was reached with a made-up key and refused it, as expected. Not tested: Google suggestions with a working key.
