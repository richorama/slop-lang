# ChangeBench: two consecutive checkout changes

Can a maintenance edit deliver a new offer **and** preserve existing behaviour?
The tasks pair a [slop-lang package](../examples/commerce) with a
[strict TypeScript application](typescript). Both use `bigint` pence and the
same public `quote` inputs and results. Start with [premium delivery](task.md), then [promotional discounts](promotion/task.md) on top of the completed first task.

## Calibrate the scorer

From the repository root with Node 24 and `npm ci`:

```sh
npm run changebench
```

This runs 5 + 7 **hand-written controls** in both languages, in disposable
workspaces. The command succeeds when correct edits pass, faulty ones fail
as expected and the two implementations return identical results on every
input for each paired control. An `ok: false` row is expected for a bad edit.
No model, credentials or network access are needed to run the benchmark.

## Commerce 001 — premium delivery

| Control (same scores in both languages) | Required changes missed / 68 | Regressions / 1,180 | Local `fee` | Package `checkout.quote` |
| --- | ---: | ---: | --- | --- |
| Original | 68 | 0 | Fail | Fail |
| Exclusive £30 threshold | 12 | 0 | Fail | Fail |
| Also waive the remote surcharge | 34 | 12 | Fail | Fail |
| Pass pre-discount premium spend from checkout | 0 | 16 | Pass | Fail |
| Correct implementation | 0 | 0 | Pass | Pass |

All ten builds pass the same five public examples. The independent
[scorer](score.mjs) computes both the old and intended answers from raw
orders. It compares **the entire result**, including errors, net, delivery
and total. The grid crosses 13 subtotals × 4 discounts × 3 taxes × 8 flag
combinations. A wrong answer on a case that should change counts as a miss;
a wrong answer on any other case counts as a regression. A thrown exception
also counts as a wrong answer. A trial passes only with zero of both and
passing compilation and public checks.

The pre-discount control deliberately edits the **caller** after the
[correct fee expression](premium.expr) has been reviewed and applied on a
copy. A £30 basket with a 1p voucher is only £29.99 eligible spend. The
faulty checkout sends £30 to the pricing rule, so it charges £0 instead of
£2.99 for standard premium delivery. The [change contract](premium.change)
correctly describes `fee` given its arguments, but says nothing about where
`net` came from. The [checkout request](checkout.change) derives eligibility
from the raw order and detects four violations in 256 generated orders. The
16 regressions come from the separate scoring grid, not those 256 orders.

`local` and `checkout` are slop-lang-only diagnostics. Neither comparison
issues an approval or contributes to the independent score. The two reviews
use different contracts, input shapes and sample sets. The checkout contract
was written after discovering the caller fault, so this is a regression
check, not blind evidence of general detection rates. See the
[package review walkthrough](../design/package-review.md).

## Commerce 002 — best discount

The [second request](promotion/task.md) starts from the **correct** Commerce
001 edit in each language. Floor 15% of premium subtotal to whole pence,
cap it at £20, take the better of that and a fixed voucher, then recompute
delivery. The seven public checks include both sides of the existing £30
shipping threshold. All fourteen builds pass them.

| Paired control | Required changes missed / 260 | Regressions / 4,156 | Generated (256) | Named (8) |
| --- | ---: | ---: | --- | --- |
| No promotion | 260 | 0 | Fail | Fail |
| Round to nearest penny | 68 | 12 | Fail | Fail |
| Omit £20 cap | 60 | 20 | **Pass** | Fail |
| Stack discounts | 188 | 184 | Fail | Fail |
| Ignore the fixed voucher for premium | 0 | 160 | Fail | Fail |
| Send the old net to delivery | 24 | 0 | Fail | Fail |
| Correct | 0 | 0 | Pass | Pass |

The [independent grid](promotion/score.mjs) crosses 23 subtotals × 8
vouchers × 3 taxes × 8 flag combinations, including ties, rounding edges
and a value beyond JS safe integers. It computes two prices and takes the
lower one. The [request](promotion/checkout.change) independently picks a
discount. Both review columns run this same request on slop-lang, not on
TypeScript. Neither supplies inputs to the scorer or contributes to `ok`.
The runner asserts equality of all paired results, not just the counts.

**Two reasons to keep named cases:**

- At 15%, the first subtotal earning **more** than 2000p is 13340p. The
  generator sees `2000` but does not invert rounded division. The uncapped
  implementation passes the generated review and fails on 80 scoring orders.
  The [named set](promotion/orders.json) includes a £150 basket.
- A 3528p order with a 528p voucher used to qualify for free base delivery.
  Its 529p promotion leaves 2999p. Saving 1p adds 299p delivery. The Commerce
  001 rule that the total must not rise was a constraint on **that transition**,
  not a permanent invariant. Commerce 002 preserves the delivery policy, not
  the old price ceiling.

These inputs are curated for this task. The generator's multi-flag fallback
was added after the initial sample never exercised a winning promotion.
Neither result is blind. A passing sample cannot rule out other defects.

## Score your own edit

```sh
npm run build
trial=$(mktemp -d)
node changebench/run.mjs prepare slop "$trial/slop"
node changebench/run.mjs prepare typescript "$trial/ts"
# Read task.md in each directory, edit the source, run the public checks.
node changebench/run.mjs public slop "$trial/slop"
node changebench/run.mjs public typescript "$trial/ts"
# Score only the final submissions. Unedited workspaces should fail.
node changebench/run.mjs score slop "$trial/slop"
node changebench/run.mjs score typescript "$trial/ts"
```

For the second task, use `--task 002` **before** each command, for example:

```sh
trial=$(mktemp -d)
node changebench/run.mjs --task 002 prepare slop "$trial/base"
cp -r "$trial/base" "$trial/candidate"
# Edit candidate/pricing.slop inside the trial directory.
node changebench/run.mjs --task 002 public slop "$trial/candidate"
node dist/src/cli.js compare "$trial/base" "$trial/candidate" checkout.quote \
  changebench/promotion/orders.json --change changebench/promotion/checkout.change
node changebench/run.mjs --task 002 score slop "$trial/candidate"
```

Replace the JSON path with `--generated` to compare the other review. Use
`typescript` instead of `slop` with `prepare`, `public`, and `score` for the
paired language. Without `--task`, these commands default to 001.

`prepare` requires a new directory. It copies the request and baseline only,
not the reference edit, contract or scorer. `public` and `score` build in
fresh temporary directories. A passing submission exits 0; failures exit 1.
The grid report includes the first failing order; JSON uses decimal strings
for bigints. Do not feed that report back as public feedback in a blind trial.

**Limits:** this is an open calibration fixture, not a hidden evaluation,
proof, language ranking or agent study. The grid is public and deliberately
boundary-heavy. The runner executes trusted local code in Node, not in a
sandbox. It does not enforce a model budget, source-edit scope or full API
compatibility. A real agent trial needs isolated execution, held-out tasks
and cases, fixed tools and budgets, and separate records of attempts and
costs. The unit of success is one completed task, not 1,248 independent edits.

## Independent-agent protocol (not a result)

The public Commerce fixtures calibrate the scorer with known edits. To test
whether agents actually complete more changes, run a separate paired study:

1. Freeze new, unpublished tasks, equivalent starting programs, public checks
   and a shared held-out scorer before the first run. Validate each scorer
   against correct and deliberately incorrect controls. Exclude these controls
   from agent counts.
2. Pick the model build, sampling settings, repetitions, token and time limits,
   tool versions, allowed edits and documentation access up front. Randomize
   language order within each task. Give each attempt a fresh isolated workspace
   with only that language's baseline, brief, tools and public checks. Do not
   share conversations, solutions, scorer output or workspaces across attempts.
3. Freeze the final diff at submission or timeout. Check scope and signatures,
   then run the private scorer once outside the agent workspace. Count timeouts,
   invalid builds, regressions and missed requirements as failures. Log runner
   faults separately and apply a predetermined retry rule to both languages.
4. Record task ID, language, model, repetition, toolchain revision, final diff,
   public attempts, elapsed time, input/output tokens, cost and outcome. Report
   paired task wins, losses and ties, with denominators and failures included.
   Report resource costs separately. Never count grid rows as independent runs.
