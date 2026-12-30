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
