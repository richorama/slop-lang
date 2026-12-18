# What writing a compiler taught us about Slop

**Design review, not a new language version.** The [field notes](../bootstrap/FINDINGS.md)
record experiments as they happened. This document turns that evidence into
priorities. Sections 1 and 3 include implemented experiments; section 2 proposes a checker trial.

The most useful question is not “what syntax would make a parser shorter?”
It is “what should an agent be able to get right on the first try?” Two
unrelated workloads, simulation and compilation, made the same innocent
mistake: express a growing result as a fold of immutable appends. The code
is correct on small examples and runs out of fuel on larger ones.

## Keep: pure transformations and small, general operations

- `string-segments` lets the runtime find runs of characters while the
  language decides what they mean. On the original 11,376-byte input the
  first segment scanner cut tokenization fuel by 54%. After correcting
  angle-bracket handling it still used 355,759 ticks versus 650,597 for the
  original. These are controlled work counts, not timings.
- `string-utf8-length` and `string-length` answer different questions. Both
  are necessary for accurate diagnostics and for non-compiler byte limits.
- `vec-scan` fits one updated state per input, e.g. running balances. A
  1,400-row location probe went from exhausting its budget to 96,996 ticks
  at introduction. Do not retain a growing output vector in each state:
  that keeps all its prefixes alive.
- A flat postorder table with child indices was enough to rebuild the
  compiler. Recursive data types might still improve ergonomics; this
  experiment does not establish that we need them for expressiveness.

## 1. Make immutable output predictable (first experiment)

Run `npm run build && node bootstrap/measure.mjs`. The `parse N siblings`
probe builds N name tokens, parses one flat application and checks its root.
It includes token construction, not source scanning or facade validation.
The `slop test --fuel` [copy counter](reference.md#example-fuel) shows the
trade-off between the original fold and the batched parser:

| Name tokens | Old fuel | New fuel | Old copies | New copies |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 2,467 | 2,811 | 64 | 26 |
| 32 | 9,595 | 9,891 | 1,024 | 98 |
| 64 | 20,891 | 19,331 | 4,096 | 194 |
| 128 | 49,627 | 38,211 | 16,384 | 386 |
| 256 | 131,675 | 75,971 | 65,536 | 770 |
| 512 | 394,075 | 151,491 | 262,144 | 1,538 |
| 1,024 | R_FUEL | 302,531 | incomplete | 3,074 |

Previously the child-ID list and node table each copied `0 + … + (N−1)`
slots. Appending one final call node copied another N. Total: **N²**.
The new parser tracks a next ID and emits small batches, then resolves
child IDs from the finished table. This costs more fuel for short calls,
but copies **3N + 2** slots in this probe. The counter measures logical
slot copies, not bytes, retained memory or elapsed time.

**Implemented:** `vec-flatten` joins `Vec<Vec<T>>` in order. `vec-slice`
selects a clamped half-open range. Layout now uses `vec-flatten (vec-slice
rows first next)` in place of a recursive balanced join. At 2,048 continued
lines the same assertion fell from 434,810 ticks and 26,652 copies to
328,233 ticks and 8,198 copies. This includes constructing the fixture.

`npm run bench:builders` also compares transaction pages. With 2,048 pages
alternating empty and two IDs, a left fold ran out of fuel, a balanced join
used 120,815 ticks and 22,528 copies, and `vec-flatten` used 20,486 ticks and
2,048 copies. Each complete run checks the entire ordered result.

**Decision:** use batches for finished chunks. Do not change `vec-push`
semantics or add public mutation. Flattening alone does not fix a growing
accumulator: the parser also had to stop collecting child IDs as it read.
The [field notes](../bootstrap/FINDINGS.md) explain the second pass and
its costs. Regression probes bound copies **and** fuel so moving work to
an uncounted traversal is not enough. The default limits are unchanged.

**Next experiment:** try a general reverse operation and indexed iteration
on the mixed-sibling path. Compare against supporting closures in the seed
before expanding the language. Recheck short calls and measure retained
storage, since `vec-scan` keeps state snapshots even when copying is cheap.

## 2. Prefer types over sentinels (try in Slop first)

[types.slop](../bootstrap/types.slop) currently passes `"Int"`, `"?"` and
`"E_TYPE"` along the same string channel. The parser also uses `-1` for
missing IDs. That makes propagating an error an easy step to forget.

**Experiment:** in a checker branch use `Result<TypeId, Diagnostic>` and
separate `NodeId` and `TypeId` records around integers, with an indexed
array of type entries. Use `Option` for absence. These are existing Slop
features. Start with one pass, measure the extra matches, fuel and source
size, and deliberately swap two IDs. The checker should reject the swap;
a missing field should retain the original error and source span through a
nested call. Only propose new syntax for propagation or nominal wrappers
if this experiment demonstrates recurring friction.

A related package rule: distinguish a type's defining module from the name
used to refer to it. Reading a field of an exported return value should
not require importing its type just to make the field visible. Test two
modules exporting identically named, structurally equal records. They must
not become interchangeable. The reference checker already knows more about
this than the self-hosted checker; close that gap before changing the spec.

## 3. Treat failures and costs as part of an edit's evidence

A fixed point missed an incorrect token boundary. A passing internal probe
failed when returning data through the public API. Neither is solved by
adding more happy-path examples. The bootstrap now compares intermediate
trees and rejects a deliberate semantic error in every compiler module.

**Implemented:** [`slop costs`](reference.md#compare-example-costs) matches
unchanged assertions across two revisions, reports ticks, copies and hotspots,
and accepts optional per-example percentage limits. A [`.change` request](changes.md#put-a-budget-on-an-edit)
can now opt into those limits for affected examples. Keep the two kinds of
evidence separate in the report: whole assertions for cost, paired function
inputs for behaviour. Without a limit, higher cost alone never blocks review.

**What the delivery exercise taught us:** moving a Boolean check ahead of an
integer comparison saved three ticks on the ordinary order and none on the
large one. Both versions met every value clause. Conversely, removing the
call from a helper could look like a great optimisation while leaving an
assertion untouched. Losing a reference path now counts as losing that
baseline. Static references still don't establish which branches ran; include
small *and* large workloads before drawing conclusions about scaling.

**Next tooling experiments:**

1. Profile the exported invocation, separating input validation, function
   work and output conversion. Do not imply `test --fuel` already measures
   that path. Use the same checked budget and report denied charges.
2. Make negative fixtures reusable outside the compiler: start from a
   passing file, apply one edit in a temporary copy, require the intended
   diagnostic code and location. Keep ill-typed code out of ordinary
   `example` blocks so a module always has one well-defined meaning.

**Defer:** a larger fuel limit, public mutable collections, compiler-specific
builtins and a new tree syntax. None addresses the clearest measured failure
as directly as better collection construction and visible costs.
