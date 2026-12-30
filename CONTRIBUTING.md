# Contributing

Thanks for helping. Small, focused changes are easiest to review.

## Set up

You need Node 22.19 or newer.

    npm run setup
    npm run dev:mock

`dev:mock` needs no Claude account and never contacts real businesses.

## Before you open a pull request

    npm run typecheck
    npm test
    npm run build

The tests use local websites and a stand-in for the `claude` command. They need the Chromium that `npm run setup` installs, but no internet and no Claude account.

## Where things are

| Folder | What it does |
| --- | --- |
| `.claude/skills/leadproof` | Instructions for Claude |
| `src/cli` | Commands the skill calls |
| `src/checks` | Website checks and the network guard |
| `src/leads` | Finding, cleaning, ranking and storing leads |
| `src/report` | The PDF |
| `src/server` | The local API |
| `src/shared` | Schemas, types and wording rules |
| `fixtures` | Local test sites, sample data and the fake `claude` |

`docs/DECISIONS.md` explains why things are the way they are.

## Rules that must not break

- A check that fails or is blocked is `unknown`, never a problem.
- Every claim in a report points at saved evidence. `src/shared/rules.ts` enforces this.
- All traffic to websites goes through `src/checks/guard.ts`. Private addresses stay blocked, and the localhost exception stays limited to tests.
- Forms are never submitted, messages are never sent, and Claude's sign-in data is never read.
- Claude never runs with permission checks skipped.
- OpenStreetMap: at most one request a second, cached results, visible credit.
- Test data is fictional: `example.com` addresses and 555 01xx phone numbers.

## Common changes

- **A new check:** add its name to `CheckName`, produce evidence in `src/checks/website.ts`, and add a rule in `src/shared/problems.ts` if it can be a problem. Add a fixture page that shows it.
- **A new source of businesses:** implement `LeadProvider` from `src/leads/provider.ts` and list it in `src/leads/providers.ts`. Check that its terms allow this use.
- **Changed report or sample data:** run `npm run fixtures` and look at the PDFs in `fixtures/sample`.
