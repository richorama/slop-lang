# What writing a compiler taught us about Slop

**Design review, not a new language version.** The [field notes](../bootstrap/FINDINGS.md)
record experiments as they happened. This document turns that evidence into
priorities. The copy counter and batch operations in section 1 are implemented.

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
The new `slop test --fuel` [copy counter](reference.md#example-fuel) reports:

| Name tokens | Fuel used | Existing vector slots copied |
| ---: | ---: | ---: |
| 64 | 20,891 | 4,096 |
| 128 | 49,627 | 16,384 |
| 256 | 131,675 | 65,536 |
| 512 | 394,075 | 262,144 |

The child-ID list and node table each copy `0 + … + (N−1)` slots. Appending
one final call node copies another N. Total: **N²**, even without recursion.
This is why a stack-safe fold alone is not the fix. The counter measures
logical slot copies, not bytes, retained memory or elapsed time.

**Implemented:** `vec-flatten` joins `Vec<Vec<T>>` in order. `vec-slice`
selects a clamped half-open range. Layout now uses `vec-flatten (vec-slice
rows first next)` in place of a recursive balanced join. At 2,048 continued
lines the same assertion fell from 434,810 ticks and 26,652 copies to
328,233 ticks and 8,198 copies. This includes constructing the fixture.

`npm run bench:builders` also compares transaction pages. With 2,048 pages
alternating empty and two IDs, a left fold ran out of fuel, a balanced join
used 120,815 ticks and 22,528 copies, and `vec-flatten` used 20,486 ticks and
2,048 copies. Each complete run checks the entire ordered result.

**Important limitation:** flattening fixes an output made of finished chunks.
It does not fix the two growing tables above. Test a second approach there:
keep a running next ID and emit small per-token node batches, then flatten
once. Measure child-ID appends separately. If that still grows quadratically,
compare a persistent vector representation with a private, scoped builder.
Do not silently mutate a vector just because the local binding looks dead:
older versions can be captured in closures or saved parser frames.

**Decision gate:** compare 64–1,024 siblings, 2,048 continuations and a
non-compiler batch workload. Preserve old snapshots, order, exact results,
size failures, browser/Node agreement and the compiler fixed point. Require
linear work for chunk joining, not merely a smaller fuel constant. Account
for new copy paths in profiling; a lower counter from moving work outside
its scope is not a speedup. Do not raise the default budget.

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

**Tooling proposals, in order:**

1. Compare the same named example on two revisions with the same profile.
   Report fuel, copies and the most expensive locations separately from
   behavioural changes. A cost regression is evidence, not automatically
   a broken business rule.
2. Profile the exported invocation, separating input validation, function
   work and output conversion. Do not imply `test --fuel` already measures
   that path. Use the same checked budget and report denied charges.
3. Make negative fixtures reusable outside the compiler: start from a
   passing file, apply one edit in a temporary copy, require the intended
   diagnostic code and location. Keep ill-typed code out of ordinary
   `example` blocks so a module always has one well-defined meaning.

**Defer:** a larger fuel limit, public mutable collections, compiler-specific
builtins and a new tree syntax. None addresses the clearest measured failure
as directly as better collection construction and visible costs.
