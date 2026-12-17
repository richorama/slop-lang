# Paired transfer mutation benchmark

Run `npm run bench:mutations` at the repository root with dependencies installed.
No external services or models are required. The benchmark prints the first flag
for each edit and cumulative counts. The question is **which accidental changes
would be noticed during a behaviour-preserving refactor, and when?**

## Method

- [The harness](mutations.mjs) makes 50 single faulty edits and two equivalent
  edits, each independently from the original. Run the same changes through
  `tsc --strict` with conventional `if` branches, `tsc --strict` with an ordered
  `satisfies Record<Reason, ...>` table, and [slop-lang decisions](../examples/banking.slop).
  The branches are generated from [the table](banking.mts) before compilation;
  both keep the same success type and postcondition. All three receive valid
  immutable-domain inputs using `bigint`, not malformed host values.
- Each baseline must compile. All runnable versions of each edit must agree on
  full return values or a failed postcondition across the entire input set.
  A missing rule may be rejected before execution. The branch version must
  compile even then, so the behavioural effect of the omission can be checked.
- Score static rejection first, then compare with the original on the two
  tutorial example **inputs** and [seven named probes](../examples/transfers.json).
  The harness compares complete results, not just embedded example assertions.
  Failed postconditions count as differences. Unrelated errors abort the run.
- Next, flag changed policy: the compiler's `inspect` fingerprint in slop-lang,
  or a source comparison of the isolated `decide` function for TypeScript.
  The latter is extra harness tooling, not a `tsc` feature, and is sensitive
  to formatting. A flag is a request for review, not necessarily a defect or
  a blocked publication. A logically equivalent policy rewrite can flag too.
- Add one of three equal-budget input sets from the [challenge generator](../src/generate-samples.ts):
  **generic** uses just types and common constants; **guided** also collects
  literals and adjacent integers from the candidate function; **relations** mixes
  in boundaries derived from [linear comparisons](../src/relations.ts). When a missing rule
  prevents checking, use the original IR. Replay exactly the same 64 inputs per
  strategy on all runnable implementations and their originals. The columns
  `generic #`, `guided #` and `relations #` are one-based indices of the first differing
  result, or `-` for no observed difference. This tests the generator's value,
  not the availability of a native TypeScript generator. The CLI's single-file
  `challenge` alone has no original for comparison and cannot automatically
  label a changed but contract-valid outcome as a defect.
- Separately, confirm each faulty edit changes behaviour on a 210-case grid:
  five source balances, the same account or five destination balances, seven
  amounts. The grid overlaps the probes and is public, **not a hidden test set**.
  It verifies the hand-authored labels; its observations never trigger flags.
  The unit of measurement is one edit, not one grid input.

## Expanded result

Node 24.15.0, TypeScript 7.0.2, slop-lang 0.5.0-stage2.1. Faulty edits flagged
out of 50. The first four columns are cumulative. Each of the next three starts
from **+ policy**, not from the other generators’ results.

| Workflow | Static | + examples | + probes | + policy | + 64 generic | + 64 guided | + 64 relations | Controls flagged |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| TS branches | 0 | 19 | 39 | 44 | 46 | 48 | 50 | 1/2 |
| TS typed table | 4 | 22 | 39 | 44 | 46 | 48 | 50 | 1/2 |
| slop-lang | 4 | 22 | 39 | 44 | 46 | 48 | 50 | 1/2 |

The four static detections were missing rules. The equivalent rewrite from
`amount <= 0` to `amount < 1` triggered policy review but no behavioural flag.
The guided generator caught the skipped credit at amount three on input 32
and the skipped credit when the destination balance plus amount was six on
input 39. Those two escaped the generic inputs. The first two strategies missed a
skipped credit when one unit remains or the transfer is half the source balance.
The relationship strategy caught each on input 12. These are the two known
misses that motivated its design, not unseen validation cases.

For an **input-only** comparison, use the branch version (all 50 edits run),
without static flags, example inputs or policy comparisons:

| Input budget | Hand-picked probes | Generic | Guided | Relations |
|---|---:|---:|---:|---:|
| 7 | 38 | 29 | 29 | 29 |
| 64 | — | 44 | 46 | 48 |

At 64 inputs, relationships alone missed two rule transpositions. One was
caught by a manual probe, the other by policy comparison. The 50/50 total
therefore includes review flags; it is not the generator's detection rate.

At seven inputs the hand-picked cases win. Generated inputs complement them;
the experiment does not support replacing them. Only **40 distinct vectors of
outcomes** occurred across the 50 faulty edits on the scoring grid: several
arithmetic errors, for instance, produce identical postcondition failures.

These are deliberately selected edits to a single function, not a random sample
of production bugs. No agent wrote or repaired the edits. Do not infer language
superiority, productivity, or speed from these counts. A follow-up should use
fresh tasks and unseen acceptance tests, measure completion and total human
minutes per accepted change (including failures), and report model cost separately.
Compare both languages with and without equivalent structural editing support.


## Delivery-fee stress test

Run `npm run bench:quotes`. [This separate fixture](quotes.mjs) compares the
original fee to 12 slop-lang variants that waive it under different conditions.
A known reachable input checks each edit but isn't fed to the generator. Each
strategy gets 64 distinct inputs per candidate, with no manual or policy flags.
The metric is an observed difference from the original, not a failed contract.

| Strategy | Fee changes found |
|---|---:|
| Generic | 1/12 |
| Guided | 5/12 |
| Relations | 8/12 |

The three additional detections involve a net charge one over the allowance,
a net charge three times the allowance and a signed difference. The four
misses are the scaled discount, two compound conditions and a nonlinear band.
A variable product was hit by ordinary sampling, not by symbolic reasoning.
At a fixed budget, interleaving relations can delay other hits: the single
threshold moved from input 32 to 39. These cases were written before running
the new strategy, but are public and selected by the same author. This is
not a blind evaluation or another comparison against TypeScript.

## Change request benchmark

`npm run bench:changes` evaluates [13 candidate expressions](changes.mjs) for
[one premium shipping request](../design/changes.md). Unlike the refactoring
benchmark, differences are **required** on some inputs. Three implementations
agree with the expected fee across the scoring grid and ten do not.

| Automatic review gate | Incorrect edits blocked | Grid-correct edits accepted |
| --- | ---: | ---: |
| Ordinary generated review, no request | 1/10 | 3/3 |
| Request with five named inputs | 8/10 | 3/3 |
| Request with generated inputs | 9/10 | 3/3 |

The script checks each candidate separately against a JS pricing formula on
**12,006 inputs**: every integer subtotal from -1 through 6001 inclusive,
with and without membership. It verifies the negative case rejects and counts
wrong prices. Scoring calls do not supply examples or hints to review. The
script stops on unexpected static errors, runtime failures, unexercised clauses
or interface changes. `wrong` is the number of incorrect grid outcomes;
`ordinary`, `manual` and `generated` are booleans for whether review passed.

Ordinary review shows differences to a human but has no automatic reason to
reject a contract-valid price change. The two existing examples catch a fee
increase. The five manual probes miss extending premium eligibility to ordinary
customers and a nonlinear exception. The generated request review uses 32–38
inputs per candidate and misses the exception: a premium order is incorrectly
charged only when `subtotal * subtotal = 16000000` (4000 pence). Adding a
premium 4000-pence regression case would catch it. The automatic generator
doesn't solve products of two variables.

These are different budgets and hints, not a controlled comparison of search
algorithms. This is a small self-authored example of **automatic gating**, not
an evaluation of human review, developer productivity, language superiority,
or all possible inputs. Equivalent feature tests in other languages can also
state the rule. The scoring grid is independent of the checker, not blind.

## Builder fuel

`npm run bench:builders` runs [paired assertions](builders.mjs) in the actual
compiler with the default 1,000,000 fuel per example. Both vector paths must
retain every positive item in order. Both text paths must return one identical
string of non-BMP scalars. Fuel includes the input and equality assertion.
These are deterministic runtime charges, **not** timing or memory measurements.

| Items | Fold + push | Filter | Fold + append | Join |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 6,758 | 1,107 | 5,856 | 505 |
| 650 | 222,633 | 7,157 | 216,781 | 3,255 |
| 1,300 | 867,758 | 14,307 | 856,056 | 6,505 |
| 2,000 | R_FUEL | 22,007 | R_FUEL | 10,005 |

This isolates repeated prefix copying. It does not remove nested searches or
speed up existing folds automatically. Measurements: 0.5.0-stage2.2, Node 24.
