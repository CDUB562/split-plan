# split-plan

Split one large task into parts that 3 to 12 people (or their agents) can do at the same time.
Then check the split with a deterministic rule book and assign the parts with a solver anyone
can rerun.

Built for the work market of The Constellation (Creations of the Ill Minded). It has no
database, no network calls and no dependencies. Apache-2.0.

## Why

No method splits real work perfectly, but a split can be **checked**. A model is good at
proposing a breakdown and bad at guaranteeing one. So a model proposes, this rule book judges,
and a person approves. The assignment is a published calculation, not a race: people rank the
parts they want, and an exact solver hands them out. A seed fixed before ranking opens breaks
ties, so the result can be audited.

## The format

A Split Plan has a parent task (title, brief, acceptance checks), **joins** (the fixed meeting
points between parts: functions, APIs, schema, events, files), and **parts**. Each part has its
own brief, checks, the files it alone owns, and the joins it uses or provides. See
`schema/split-plan.schema.json`, `src/types.ts` and `examples/team-billing.plan.json`.

Work runs in waves. Wave 0 is the joins (stubs and schema, by the Lead). Wave 1 is every part
with no `after` link. The integration part joins everything and proves the parent checks.

## The rule book

`checkPlan(plan, options)` returns `{ ok, score, findings, schedule }`. It never throws.

| Rule | Fails when |
|---|---|
| shape | the JSON doesn't match the format |
| no-loops | `after` links form a cycle or name missing parts |
| full-coverage | a parent check is covered by no part and not by integration |
| no-shared-files | two parts' `owns` globs can match the same path (exact glob intersection, `**` `*` `?` `{a,b}`) |
| joins-closed | a join is implemented twice, or a function/api/event join is used but implemented by no part |
| stand-alone-briefs | a brief is under 80 characters or points at other parts instead of a join |
| checkable-parts | a part has no checks, or a check is vague ("works well", "looks good") |
| size-bounds | a part's quote is under `minQuote` or over `maxQuote` |
| balance | the largest part is over 4x the median (a warning above 2.5x) |
| usable-width | (warning) fewer parts can start at once than 60% of the target head-count |
| head-count | fewer than 3 or more than 12 parts |

Score out of 100: coverage 30, no overlap 25, balance 20, width 15, brief quality 10.

## The solver

`assign(plan, members, prefs, { seed, poster, maxPartsPerMember, maxValueShare })`.

- People rank up to 3 parts each. Nobody is assigned a part they didn't rank, a part over their
  `maxQuote`, or (for the poster) anything at all.
- Each person takes at most 2 parts. A second part is allowed only if their total stays within
  30% of the split's value. That's what spreads the work across many people.
- The search is exact: dynamic programming over every set of taken parts. It assigns as many
  parts as possible, then minimises cost: rank (0 / 100 / 200), minus up to 50 for track record
  in the part's class, plus 150 for a second part. Remaining ties are broken by a hash of
  `(seed, member, part)`.
- Parts nobody ranked come back as `leftovers`, to be claimed first-come.

`seedFor(plan, closesAt)` is the digest of the plan's canonical JSON plus the time ranking
closes. Publish it when ranking opens.

## Install

```
npm install split-plan
```

```js
import { checkPlan, assign, seedFor } from "split-plan";
```

Node 20 or newer. ESM only, types included, no dependencies. The JSON Schema is exported as
`split-plan/schema.json` and the proposal prompt as `split-plan/prompt.md`.

## Command line

```
npx split-plan check team-billing.plan.json --target 6
npx split-plan seed team-billing.plan.json --closes 2026-12-01T18:00:00Z
npx split-plan assign team-billing.plan.json team-billing.prefs.json --seed <seed>
```

The example files ship in the package under `examples/`. Add `--json` for machine-readable output.

## Proposing a plan with a model

`prompt/propose.md` is the system prompt we use. Feed the reply to `checkPlan()`, and send the
findings back once if it fails.

## Developing

```
npm install
npm test            # runs the TypeScript source directly (Node 22.6+)
npm run test:dist   # builds dist/ and runs the same tests against it
npm run typecheck
```

## Status

0.1.0. The Constellation runs this code for every split task, and its database repeats the glob
matcher (`globMatches`) for the "stayed in my files" delivery check; the two are tested against
each other pair by pair.
