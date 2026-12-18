# Self-hosting field notes

Keep a record of what writing the compiler in Slop teaches us about **Slop**.
For each change, record the workload and revision, the failure or friction,
what we tried (including failed attempts), the result and the next question.
Prefer a library or algorithm change before adding a primitive. Keep small
regressions executable and compare unchanged inputs, not just the changing
compiler's self-build.

## 2026-12-17 · First fixed point (`d45b416`)

The [seed](seed.slop) compiles its own text. `string-split s ""` let us
inspect Unicode scalars without a host lexer. Non-recursive `Part {code, next}`
records were enough for recursive descent *and immediate emission*, not
necessarily for typechecking a persistent syntax tree. We don't yet have
evidence that recursive data types are essential. Three identical generations
and a mutation of the emitter are tested by `npm run bootstrap`.

### Finding 1: character count became stack depth

`node bootstrap/measure.mjs` appends temporary examples and uses the
same tracing path as `slop test --fuel`. The input is a **literal** in each
example, not a facade argument. Each probe gets a fresh default budget. These
are work units for entire assertions, not timings or exact phase accounting.

On the original 11,376-byte seed, the compile probe used 965,477/1,000,000
ticks. Mapping the tokenizer over the same lines used 650,597 ticks, about
67% of that total. Scanning a quoted run of 300 `a`s failed with `R_DEPTH`
after only 42,931 ticks. The 256-frame limit was meant to bound recursion;
`scan` used a call for every character in a flat line. The largest individual
site on that probe was appending the quoted prefix (32,637 ticks).

**Experiment:** remove character recursion without raising any limits. Keep
all three probes, including the failure. Pin the input for comparisons:

```sh
npm run build
git show d45b416:bootstrap/seed.slop > dist/original-seed.slop
node bootstrap/measure.mjs dist/original-seed.slop
node bootstrap/measure.mjs  # current self-build
```

For the original numbers, run the measurement script with the seed source
from `d45b416` as both compiler and input. Historical revisions require Git;
the current self-build probe also works in the extracted source archive.

### Finding 2: changing recursion to a fold was not enough

Same 11,376-byte input in each row. The first attempt replaced the recursive
scanner with `fold` and a `Scan` accumulator over `string-split text ""`.
It fixed depth but processed every scalar through a user callback and built
records repeatedly. This was a **regression** on the compiler workload.

| Scanner | Compile input | Tokenize input | 300-character literal |
| --- | ---: | ---: | ---: |
| Original recursive scanner | 965,477 | 650,597 | `R_DEPTH` after 42,931 |
| Experimental scalar fold | `R_FUEL` after 999,697 | 702,055 | 60,892 |
| Segment fold, before angle handling | 612,046 | 296,833 | 1,351 |

**Decision:** add `string-segments text delimiters`. It preserves each
delimiter scalar and returns maximal nonempty text runs between them. The
runtime knows nothing of quotes, comments, types or syntax. Those decisions
stay in Slop. On the fixed input this cut tokenization work by **54%** and
full compile work by **37%**. Compiling the updated 11,601-byte seed itself
used 612,102 ticks. No limits changed. `bootstrap/verify.mjs` now checks the
long literal through both the bounded and standalone compilers.

**Limit:** a literal with many delimiters still requires repeated prefix
copies, and `vec-push` still copies the accumulated tokens. Don't generalize
these measurements to every input or claim a corresponding wall-time speedup.

### Finding 3: self-compilation missed a token boundary

The first comparison of raw tokens against `src/lexer.ts` reported 29 lines
with disagreements in 699 physical lines (3,522 reference tokens) across the
seed, probe and bundled `.slop` examples. For instance `Vec<Int>` was one
word rather than four. Erasing type annotations hid this discrepancy from
all three generations. Compare intermediate representations, not just outputs.

**Fix:** split unquoted words on `<` and `>`, preserving standalone `->`,
`<=` and `>=`. Select parameter names by their `name:` annotation, not by
position after a comma: the old rule turned the `String` in `Result<Int,
String>` into an extra JS parameter. The `offset` probe passes a second
argument after such a type to catch that error at execution time.

On the same original input this extra work raised tokenization to 355,759
and compilation to 673,344 ticks. The 12,147-byte seed self-build took
691,895 ticks. The [scanner check](scanner.mjs) found zero raw-token or
indentation mismatches across 3,623 tokens in 11 files plus targeted cases.
These are **not** full lexer equivalence checks: spacing conventions still
matter, and we have not compared token kinds, spans, trivia or diagnostics.

### Finding 4: scalar counts cannot recover byte offsets

The reference lexer reports half-open, zero-based UTF-8 byte ranges, but
one-based Unicode scalar columns. The raw string literal `"🌍"` occupies
three columns and six bytes. With scalar splitting and equality but no
numeric scalar value, Slop could not cheaply distinguish UTF-8 widths.

**Decision:** add `string-utf8-length` rather than expose host encodings or
change `string-length`. The checked runtime counts without allocating the
encoded bytes; the standalone seed uses `TextEncoder` (Node and browsers).
Tests compare boundary values for all four widths with Node's byte count,
including decomposed text, and check the fuel and integer limits. This is
also useful for byte-limited fields and message framing outside compilers.

The Slop `locate` pass reuses the scanner, retaining inter-token spaces and
advancing the byte base by the full line (including comments and CR) plus
LF. Blank lines remain in the index. The emitter doesn't pay for this pass.
On the 14,092-byte seed, the checked compile and location probes used 777,697
and 791,889 ticks **separately**. The scanner check verified raw tokens and
spans for all 3,937 tokens across 775 lines, plus Unicode and CRLF cases.

### Finding 5: a nearly empty source can exhaust the location budget

`locate-line` used `vec-push` to append each row to the previous index. That
site alone used 78,605 ticks for the seed. To isolate row count, use a file
containing `module lines` and N−1 LF characters, and pass its path to
`node bootstrap/measure.mjs`. Each row still needs its own index entry.

| Rows | Location ticks | Of which: copying the row vector |
| ---: | ---: | ---: |
| 200 | 34,095 | 20,300 |
| 400 | 107,795 | 80,600 |
| 800 | 375,195 | 321,200 |
| 1,400 | `R_FUEL` | 909,225 before exhaustion |

The cost is quadratic, not a lexical problem. `map` can build a vector in
one pass but cannot carry the next byte offset. `fold` can carry the offset
but has to build the output by hand. Try a prefix scan before changing the
representation of every immutable vector.

**Decision:** `vec-scan f init xs` keeps every updated accumulator, unlike
`fold` which keeps only the last. We reuse `map`'s private output builder,
with no visible mutation. In `locate`, each step now returns the next byte
base and one row of tokens. A final map projects the rows.

| Rows | Location ticks with `vec-scan` |
| ---: | ---: |
| 200 | 14,196 |
| 400 | 27,996 |
| 800 | 55,596 |
| 1,400 | 96,996 |

The fixed 14,092-byte source from `b7e135a` fell from 791,889 to 714,075
location ticks. The expanded 14,200-byte seed used 720,253 for locations and
783,789 to compile. `npm test` now runs the measurement probes, including the
1,400-row case. All default limits are unchanged.

This addresses one-output-per-input computations like byte offsets, account
balances and time series. It **doesn't** fix arbitrary `vec-push` loops or
repeated string concatenation. The next question is whether token kinds and
useful diagnostics can be generated within the same budget, without running
two full scanning passes per compilation.

### Finding 6: classify by spelling without splitting every name into scalars

A straightforward `cond` comparing each token to every punctuation mark,
then splitting into characters to inspect the first one, matched the reference
lexer but exhausted the default budget even on the 14,200-byte input from
`d4f527d`. Standalone success alone would have hidden this regression.

**Decision:** separate single characters from longer words. Use
`string-segments` to find significant punctuation and digits without splitting
ordinary names into characters. Append the angle-bracket pieces in one
`vec-concat` rather than folding `vec-push`. Handle indentation directly in
the space-preserving scanner. No new language feature or budget increase.

Classification and locations together used 826,248 on the pinned input,
versus 720,253 for locations alone before these changes. The 15,718-byte
seed used 911,746 for the combined pass and 858,734 to compile. On 4,167
corpus tokens the checked fields now include `kind`, not just raw spellings
and offsets. Targeted cases cover all 17 kinds, including number-like names,
`unit`, the wildcard, and every operator. This does not verify decoded string
or integer values, or make the emitter a validating parser.

### Finding 7: test the exported path, not just the function body

We added a first set of lexical errors. `locate` emits an error marker with
raw text and a span, in place of the bad token. This avoids a second vector
of diagnostics and lets callers keep valid tokens on either side. The
reference sometimes retains an unfinished string *and* a diagnostic; the
comparison accounts for this difference explicitly.

One prototype kept spaces in every scan, then filtered them out before code
generation. Its compile example **passed at 988,994 ticks** but the same
source through the checked public facade **failed with `R_FUEL`**. Source
validation and output conversion are real work that literal inputs and a
Boolean assertion don't measure. The earlier example-only budget would
have been misleading. Keeping spaces only when the location pass requests
them fixed the regression without raising any limits.

**Decision:** make `locate` a public function in both builds. This forced
the emitter to distinguish record type exports from function exports, and
preserve field names like `start-byte` rather than exposing an internal JS
identifier. The checked and standalone results are compared directly, not
translated by the host. `npm test` now checks both public entry points on
the seed itself. The 16,537-byte seed used 883,776 ticks for the compile
example and 940,025 for locations; both exported calls also passed.

The corpus covered 4,277 tokens across 860 lines. Nine additional errors
check layout, syntax and unfinished strings, including recovery on the same
line and after CRLF. These are a starting set, **not** an independent
implementation of all reference diagnostics. The next constraint is the
small headroom for a larger compiler: consider a separately checked parser
stage consuming these public records instead of growing one giant function
invocation.

### Finding 8: syntax depth and parser call depth are different things

Starting from `72320b1`, the first standalone parser used recursive descent
and returned a flat vector of nodes. A function call with 128 arguments and
**no nested delimiters** failed with `R_DEPTH` in the checked build. The
loop consumed two call frames per sibling, even though the result was flat.

**Decision:** fold over tokens. Save unfinished groups in a second vector,
with an index back to the parent frame. Closing a group appends its node to
the output and resumes the saved frame, without popping or copying the
stack. The nodes themselves form a postorder table with integer child IDs.
Both builds handle a 512-argument call, accept 128 nested calls and report
`E_LIMIT` on opening the 129th. No runtime limits changed. The first corpus
check compared 2,491 nodes in 702 inline expressions including compiler code.

| Name tokens in a flat call | Ticks, first fold implementation |
| ---: | ---: |
| 64 | 17,024 |
| 128 | 42,112 |
| 256 | 116,864 |
| 512 | 364,672 |

These probes include generating the token vector and checking the root ID,
not scanning or facade validation. The fold fixes depth, **not** quadratic
copying. At 512 siblings the `vec-push` site for child IDs alone accounts
for 131,840 ticks; the node vector also grows by repeated append. `vec-scan`
works well for one output per input, but here some tokens emit no nodes.
The next question is how to build variable-length immutable outputs cheaply.

### Finding 9: one token of lookahead avoids rewriting the arena

After `1005820`, adding record syntax raised a question: is `P` in `P :x 1`
a callee? Emitting a `RefExpr` as soon as we see the name would leave an
unreachable node or require a table edit when the `:x` arrives. Instead the
fold holds one token until it sees its neighbour. A pending field key stays
in the parent frame while a nested value is parsed. Once the value closes,
we can append the value, then its `FieldInit`, in final order.

The comparison now requires all single-line expression shapes rather than
falling back to subexpressions for records. This reduced the number of
separate inputs while increasing coverage to 3,220 nodes across 542 trees
(including the parser's own examples). The 512-name probe rose from 364,672
to 394,075 ticks. The hotspot is still appending to the output, not deciding
what the leading name means. TypeScript still supplies expression boundaries
for the corpus comparison; parsing complete modules independently will need
a layout pass.

### Finding 10: `vec-scan` retains intermediate values, including growing ones

Starting at `7bfdcb0`, the new layout stage takes `locate` rows from a whole
file. Parents are earlier line IDs, not nested records. The active ancestor
path changes only on an indent or dedent. The default syntax nesting limit
bounds the path, independent of file length. `vec-scan` emits a state for each
nonempty physical row; filtering closed states gives logical lines. Both
builds matched the reference layout function on 1,131 logical lines across
13 files, plus 1,400 short rows and nesting boundaries. Only one logical line
in that corpus crossed physical rows, so agreement alone says little about
how this design scales with long continuations.

`node bootstrap/measure.mjs` builds one-token rows and checks either the
number of roots or the size of a single parenthesized group. The latter adds
two delimiter rows. Neither workload includes scanning or facade conversion.

| Names | Separate lines | One group |
| ---: | ---: | ---: |
| 128 | 29,529 | 30,805 |
| 256 | 58,969 | 77,461 |
| 512 | 117,849 | 219,925 |
| 1,024 | 235,609 | 701,461 |

At 1,024 rows, `vec-concat` alone accounts for 527,875 ticks. Worse, the
scan retains **all** growing prefixes until projection. This is a problem of
what we put in the accumulator, not the cost of `vec-scan` itself. Next:
store row boundaries instead and join only completed spans. A useful tooling
improvement would be to report cumulative copied elements alongside fuel at
vector hotspots. Fuel does not measure retained memory.

### Finding 11: join once per range, not once per row

**Experiment:** replace the growing prefix in `e83fd9e` with a half-open
range of active rows. The cursor shares the immutable input. When a logical
line is complete, return its first row directly if possible; otherwise split
the range at its midpoint and `vec-concat` the joined halves. For *r* rows
and *t* tokens, the join copies at most O(*t* log *r*) elements and uses
O(log *r*) call depth. No new primitive or limit increase was necessary.
The seed only needed to implement Slop's existing `div` for `match` on
`Some` / `None`. The probe covers large integers, signed and zero divisors.

| Names | Old group | Balanced group | Old roots | New roots |
| ---: | ---: | ---: | ---: | ---: |
| 128 | 30,805 | 27,250 | 29,529 | 29,274 |
| 256 | 77,461 | 54,132 | 58,969 | 58,458 |
| 512 | 219,925 | 108,150 | 117,849 | 116,826 |
| 1,024 | 701,461 | 216,696 | 235,609 | 233,562 |
| 2,048 | `R_FUEL` | 434,810 | 471,129 | 467,034 |

The first version joined **every** line, including singletons: 288,855
ticks for 1,024 roots, a 23% regression. Keeping the first row and removing
redundant delimiter checks brought that workload just below baseline. The
1,024-row group's concatenation site fell from 527,875 to 11,289 ticks.
The old 2,048-row group failed after 998,897 ticks when replayed with the
same probe. These are fuel comparisons, not timings. The 2,048-row case is
now exercised in both `measure.mjs` and the public layout check. This does
not fix the scanner's dense rows or the expression parser's sibling appends.

**Language and tooling follow-ups:**

- Consider a general `vec-flatten` or range join if other workloads also
  assemble vectors of chunks. It should preflight the total size and charge
  for elements copied. Do not add a layout-specific builtin.
- Make `slop test --fuel` comparisons easier to automate: compare the same
  named examples across revisions, showing both totals and changes at hot
  sites. Include an ordinary input alongside each stress case.
- The seed subset still repeats the exported `Token` schema in three files.
  Module imports (or a check of the exported types across stages) would make
  changes safer. Current integration tests compare the actual records.

**Next boundary:** the Slop stages now agree on line membership and parse
inline expressions spanning physical rows. The reference tree still selects
expression boundaries inside declarations and blocks in the corpus check.
Replace that dependency with Slop declaration and clause parsing next.

### Finding 12: make the compiler a package, measure the public call too

A `use` clause is enough to share `seed.Token` instead of maintaining three
copies. `slop test bootstrap` now checks the actual dependency graph and
record identity. The seed emits sibling ESM imports for the explicit list;
types are erased and only imported functions are used at runtime. This is
not a manifest resolver: the host must still supply the named modules.

The first implementation passed the internal `locate` example (977,483
fuel) but **failed** the public call on the same source. Exporting the
nested token vectors also costs fuel. Moving the short unquoted path into
`step` left 961,351 ticks internally and passed the public call, without a
profile change. These are self-input measurements, so source sizes also
changed. Keep both checks. A boundary breakdown in the profiler would be
more actionable than an internal total alone.

### Finding 13: a line is a useful unit of syntax, not a unit of validation

The inline test on the first 14 files counted 5,182 nodes. Walking each
module from its first line found **5,185**: a call with both same-line and
indented arguments also needs its leading application. Matching all the
subtrees selected by an oracle was not sufficient. The independent program
check now compares every root, header, line range, child index and inline
node with a projection of the reference CST. An unknown form or an extra
line fails the check. Signatures and patterns are token lists here, not
independently typed syntax trees.

A declaration-local table keeps IDs small and bounds immutable prefix
copying to one declaration. The standalone parser reads the whole file;
the checked comparison calls `read-decl` on the same logical lines at each
successive cursor. That repeats input validation. A checked handle for
reusing validated immutable data across calls, or a bulk API with explicit
budgets per item, would help tools on larger inputs.

### Finding 14: prove which backend actually ran

The new tree backend first rebuilt 7 compiler modules and compiled all 17
sources in the corpus, with 30 runnable examples in each of three identical
generations. That could still mask a fallback to `seed.compile`. A separate
negative control now alters **only** `target.slop` and observes `double(7)`
change from 14 to 9, including the contract. The new path needs `seed.locate`
but not the seed's direct emitter. This is a source-level dependency; dead
code elimination could remove the unused seed backend from deployments.

A second trap: `= x` followed by an indented argument must extend the open
application, not call the result of `= x`. The callee and application share
a start byte only for an unparenthesized call. Retaining a `parenthesized`
flag would make that distinction explicit. Header spelling and byte offsets
are already sufficient for the corpus, but not an ideal semantic IR.

### Finding 15: successful compilation alone barely tests the checker

The first static pass rejected four compiler files. The reference allows
access to some types through imported signatures, but the new checker
needs their definitions in scope to resolve field access. Explicit imports
of `Tree`, `Layout` and `Type` made that dependency visible. This is a
limitation of our checker, not a new rule for Slop. A real package checker
needs a distinction between *names available in source* and *type definitions
reachable through public interfaces*, keyed by their module of origin.

After adding those imports every positive fixture passed. To rule out an
ineffective checker we now break each compiler module independently: bad
field types, a missing branch, arity errors, a wrong predicate and other
semantic edits. The first run exposed `E_NAME` instead of `E_TYPE` for a
missing dotted field. The checked build now agrees with the reference on
all 12 mutations. This does not imply identical spans or diagnostic order.
The next tooling opportunity is a first-class diagnostic fixture format:
source edit, expected code, byte range and owner, with the original source
required to pass before the mutation.

### Finding 16: define 100% by a reproducible denominator

The package-level fixed point covers **12/12 compiler modules**, the probe
and nine example modules. The complete-tree oracle compared 376 roots,
2,696 forms and 10,060 expression nodes at this milestone. Three independent
output directories contained byte-identical JS for 22/22 inputs, and each
ran all 34 named examples. Reversing the compiler manifest and excluding
all unrelated examples produced the same compiler. `compile-package` now
accepts source strings directly; the host no longer assembles a symbol pool.
The original seed still only compiles a small subset. Its bootstrap and
the self-hosted compiler's fixed point are separate tests.

The checked runtime's default limits apply to the initial seed and ordinary
reference tests. They do **not** apply to the generated standalone stages.
The result says nothing about matching the reference's resource failures,
complete diagnostics, malformed-input recovery, deployment facade, change
contracts or CLI. Next: extend negative coverage to these boundaries before
considering any switch of the default compiler. In particular the current
checker uses strings for types and errors, and only checks simple pattern
coverage. An interned type table and distinct error values would avoid
string collisions, repeated parsing and ambiguous missing type information.

### Finding 17: the flat parser copies exactly N² slots

The new opt-in `fuel.vectorCopies` counter counts existing slots copied by
successful `vec-push` and `vec-concat` operations, both globally and at
reported sites. `node bootstrap/measure.mjs` measured 4,096, 16,384, 65,536
and 262,144 copies for 64, 128, 256 and 512 name tokens, respectively. The
512-token probe still used 394,075 ticks. Count the old slots in two growing
lists plus the final root append: `2 × N(N−1)/2 + N`. This is a precise
baseline for testing alternatives, not an estimate of JS heap usage.

See the [design review](../design/self-hosting.md) for priorities, acceptance
criteria and why a flatten operation alone would not solve this case.

### Finding 18: select the rows, then flatten once

`vec-flatten` alone would join *all* rows. Layout knows the start and end
of a logical line, not a ready-made subvector. A clamped half-open
`vec-slice` also replaced the recursive prefix builder for dedents.
The 2,048-continuation probe now copies 8,198 slots: 4,098 to construct
the input, 2,050 row references and 2,050 token references. The previous
balanced join copied 26,652 including setup. At 1,024 continuations it's
4,102 now. No mutation, special parser operations or higher limits.

The non-compiler [transaction benchmark](../bench/builders.mjs) confirms
one copy per ID even when half the pages are empty. Empty pages still cost
one tick each. The 2,048-page fold exhausts fuel; flatten takes 20,486 ticks
including the complete assertion. This is not a wall-clock comparison.

A separate regression: adding the runtime definitions to the seed made
`locate` run out of fuel during output validation even though its internal
probe passed at 968,442. A multi-character spelling that segments into just
one part after handling operators and literals must be a name. Checking that
before fetching and comparing the first part brought the internal probe to
950,568 on the revised seed and the public call passed again. Keep testing
both; the boundary cost is real even when all tokens have already been built.

### Finding 19: storing a subtree boundary beats storing every prefix

The old parser appended to two lists per name. In the new parser, frames
remember a subtree's starting ID and a child count. A token emits zero to
two drafts. For `P :x 1`, the integer and its `FieldInit` come out together.
Finishing the top-level call adds one last node. Once flattened, the last
child of node `i` is `i-1`; the previous sibling of child `c` is just before
`c`'s subtree start. This walks mixed siblings without rescanning descendants.
For contiguous children the IDs already lie in order in one slice. Closing
a group also drops the saved parent, so stack copies depend on active depth
(up to 128), not on how many groups appeared earlier in the file.

The flat probe now copies **3N + 2** slots: N batch references to attach
the tail, one draft when adding the root to the tail, N+1 flattened drafts
and N slots to select the child range. This excludes new slots written by
map/scan, so also check fuel. At 512 names fuel fell from 394,075 to 151,491;
at 1,024, the old parser exhausted fuel, the new one used 302,531. The
[full table](../design/self-hosting.md) includes short inputs. At eight
names the extra pass **increases** ticks from 2,467 to 2,811. These are
bounded internal probes. The tree oracle separately compares all ordered
children, kinds, spellings and spans for 1,024 flat tokens and a mixture
of calls, vectors, fields and atoms in both checked and standalone builds.

**Language feedback:** `Walk` and `Forward` are a lot of ceremony to say
“walk back this many steps, then reverse”. The first few drafts supply
zero-based indices solely because the seed lacks indexed iteration.
`Built` threads a read-only table through a scan because the seed cannot
capture it in a callback. Try closure support and a small reusable reverse
operation before inventing a builder API. A scan keeps intermediate records
alive; the copy counter is not a measurement of peak memory.

### Finding 20: a small seed extension has two costs

The seed now lowers `Ok value` / `Err problem` matches, evaluating the
subject once. The probe uses distinct payload types and compares both arms
with the checked compiler. No new Slop syntax was needed.

The first version passed the internal `locate` probe at 972,419 ticks but
failed while exporting tokens. Replacing ten digit comparisons with a
single-character guard and a split of the ten distinct digits reduced the
same 17,469-byte probe to 967,472 ticks. It also shortened the seed and
removed a long expression with many tokens. Scanning the revised seed now
uses 957,059 internal ticks and passes through the public API. These are
separate effects: the compiler is also the benchmark input. Keep a fixed
input when comparing changes, and check the moving target independently.

### Finding 21: an aggregate conceals changes in opposite directions

Running `slop costs` on the `bootstrap/` packages at `6175abb` and `d9a47d2`
compared 13 unchanged assertions. Nine had identical tick and copy counts.
Two got cheaper (−16 and −15 ticks), two more expensive (+2 and +26).
The net saving of three ticks hides both increases. A zero-percent fuel
limit rejects this edit; a one-percent limit accepts it. Use per-example
limits and review the reason for a cost increase before choosing a threshold.

The package manifest excludes `probe.slop`; 13 is not the number of examples
in the full self-hosting corpus. The full trace occupied 62,073 bytes versus
2,822 for `--summary`. Start with the latter, then request source locations
when investigating. Matching the assertion body catches changes such as
shrinking an inline fixture; it cannot detect changes in an input builder
called by that assertion. Keep input builders stable when benchmarking.

### Finding 22: measure the exported call, then remove redundant work

At `c6377fe` the internal `locate` assertion on the 17,431-byte seed used
957,059 ticks. The public call only had **5,065 ticks left**. The first
profile separated the shared budget into three phases:

| `locate` via the checked facade | Input | Execution | Output | Total | Copied slots |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original scanner and seed | 17,423 | 957,053 | 20,459 | 994,935 | 61,484 |
| Revised scanner, original seed | 17,423 | 863,370 | 20,459 | 901,252 | 51,616 |
| Revised scanner, revised seed | 17,877 | 880,202 | 20,888 | 918,967 | 52,536 |

The hottest original location was the `vec-push` in `emit`. On ordinary
lines we were rebuilding the segments, including spaces, before walking
them again to track locations. Fold `advance` over the segments directly
unless quotes, comments, angle brackets or CR need special handling. The
first attempt added overhead to blank lines; returning an empty row directly
cut the 1,400-row assertion from 108,333 to 35,403 ticks. A one-character
delimiter *also* produces a single segment. A lone `"` must still report
`E_STRING`; the differential scanner test now checks that case explicitly.

The tradeoff: the revised seed is 17,885 bytes. Its public `compile` call
now takes 966,042 ticks (previously 943,283), making it the tighter budget.
`node bootstrap/measure.mjs` now checks both public calls and doubles two
separate line patterns from 32 to 1,024 rows. To repeat the fixed-input
comparison, save `git show c6377fe:bootstrap/seed.slop` to a file and pass
its path to the script. This is evidence for those shapes, not for arbitrarily
wide lines. The extra delimiter scan allocates a vector to answer a Boolean
question. Before adding a `string-contains-any` primitive, measure other
callers that need this query and check the cost on delimiter-heavy inputs.

### Finding 23: double the width, not just the height

At `f6b665b`, `locate` passed both line-count series. Doubling a **single
line** instead exposed two separate growing prefixes. On plain text,
`scaling.points[].growth` identified the `vec-push` in `mark` at line 179
(the token cursor). For repeated quoted words the largest excess came
from `emit` at line 45, earlier in the scanner. Neither was a whole-body
identity fold, so the tool correctly offered no replacement expression.

| `locate` on one line, 256 repeats including the trailing space | Execution ticks, before → after | Slots copied, before → after |
| --- | ---: | ---: |
| `x ` | 77,270 → 46,196 | 32,640 → 0 |
| `x "hello" ` | 824,178 → 168,074 | 654,592 → 1,024 |

The first fix made each token carry the next byte and column positions.
`vec-scan` now produces one position per piece. Spaces advance the cursor
before `filter` removes them. This alone left the quoted case at **523,776
copies**. The second fix makes each scanner step emit only its own chunk,
then uses `vec-flatten` once. It also shares the simple-line path with
`tokenize`. The differential oracle checks tokens, ranges and indentation
on both wide inputs. `node bootstrap/measure.mjs` checks execution growth
and a copy ceiling from 16 through 256 repeats.

**Costs move in both directions.** With the same 17,885-byte input from
`git show f6b665b:bootstrap/seed.slop`, public `compile` went from 966,042
to 956,112 ticks. Public `locate` went **up** from 918,967 to 950,064 ticks
(+3.4%), while copies fell from 52,536 to 4,774. On the new 18,056-byte
seed the calls use 957,203 and 954,600 ticks respectively. No budget was
raised. Copies count moved vector slots, not allocation or peak memory.

**Design lesson:** profile multiple shapes before adding a new primitive.
The existing scan and flatten operations removed both growing vectors, but
`vec-scan` retains intermediate states, including partial strings. A single
quoted literal containing many separators still builds a growing string via
`string-append`. Test that shape independently before claiming linear cost
for the scanner or choosing between a string builder and a streaming scan.

### Finding 24: count the pieces inside one token

The wide-row benchmarks from finding 23 doubled the **number** of literals.
They missed an expensive case inside a **single** literal. At `0709e04`,
`step` appended every segment to `s.quoted`. For 256 repeats of `a `,
that line alone spent 132,867 of 159,850 execution ticks. Replacing spaces
with letters left the length unchanged but reduced the number of segments.

`node bootstrap/measure.mjs` now holds the two quotes fixed and doubles the
payload from 64 to 2,048 Unicode scalars. This deliberately isn't
`--linear source`: repeating the entire argument would repeat the quotes too. At the
largest size, `locate` measured these **execution ticks** under the default
budget (`R_FUEL` means the original call did not finish):

| Payload repeated 1,024 times | Before | After (`2813f2e`) |
| --- | ---: | ---: |
| `aa` | 16,794 | 12,723 |
| `a ` | `R_FUEL` | 12,723 |
| `\"` | `R_FUEL` | 119,163 |
| `🌍;` | `R_FUEL` | 125,308 |

The first prototype stored indices and joined a `vec-slice` once per
literal. That fixed growth but made both public self-compilation probes
exceed one million ticks. The important second change was **where to split**:
first recognise quotes, escapes, comments and CR; split punctuation and
angle brackets only outside literals. The scanner now skips most state
transitions entirely. Differential tests check raw spelling, location and
recovery, including an unclosed quote before CRLF.

On the same 18,056-byte input (`git show 0709e04:bootstrap/seed.slop`),
public `compile` fell from 957,203 to 759,055 ticks and `locate` from
954,600 to 757,064. The tradeoff is more vector slots copied: 6,725 → 7,646
and 4,807 → 5,728 respectively. On the new 18,864-byte seed, both calls
still have over 210,000 ticks left. These are work counts, not timings.

**Design decision:** no new string builder for this case. When the fragments
already exist, keep their boundaries and join once. A useful tooling extension
would be to express a fixed prefix and suffix around a doubling payload;
currently the benchmark checks those ratios explicitly.

### Finding 25: a formatter can work on gaps instead of strings

The first production CLI tool using Slop for its layout rules is
[`tools/formatter.slop`](../tools/formatter.slop). The existing parser knows
whether `<` opens a type or compares two values. It already retains comments
and token spellings. Instead of parsing again in Slop, the host passes only
the token **roles** to `plan`. Slop returns one gap width per token. A string
literal longer than the normal 65,536-scalar runtime limit can pass through
unchanged because the planner never receives it. The host also reparses the
result and checks the original token spellings, comments and block structure.
This is a shared formatter, not a claim that the entire CLI is self-hosted.

**Linear does not mean unbounded.** At `1a8ff27` the planner consumed
421,902 total ticks for 4,096 `word` roles and 843,790 for 8,192, with zero
vector slots copied. 16,384 hit `R_FUEL`. An actual 8,192-element vector of
zeroes on a single source line reproduced it in just 16,420 source bytes.
Passing the previous role and carrying delimiter depth lets us split at any
token without treating the batch boundary as a line break. With batches of
4,096 identical roles, the new planner used 262,207–446,485 ticks across the
seven roles (synthetic probes, not an upper bound). Use `slop profile
tools/formatter.slop plan samples.json` with `args` of `[0, 0, 4, "", kinds]`,
where `kinds` is the repeated string vector. The wide-vector regression
in `test/format.test.ts` checks the exact result twice, under normal limits.

**Look outside the fuel meter too.** The host was measuring each token's
columns by rescanning the whole line prefix. The lexer paid that cost twice
per token and `fmt` parses twice. `LineIndex` now keeps a scalar and UTF-16
checkpoint every 128 UTF-8 bytes. On this machine a single pass constructing
16,384 one-byte spans over `"0,".repeat(8192)` took about 673 ms before and
7 ms after (Node 24, one local observation, not end-to-end timings). The
regression tests assert exact positions, not wall time. This benefits normal
compiler diagnostics as well as formatting.

**Design lesson:** keep exact text at the host boundary and pass just enough
state to resume a pure scan. A future scan operation returning both final
state and mapped outputs could avoid retaining the entire `Vec<Cursor>`.
Measure that separately before adding a primitive.

## Incremental checking: edit location matters

`npm run bench:incremental` alternates clean and cached checks of the same
comment edits, comparing diagnostics and IR. On Node 24.15.0 (Linux arm64),
medians of seven after two warmups: editing `compiler.slop` reused 11/12
module checks (27.8 → 7.6 ms); editing `seed.slop` reused 0/12 (21.9 → 14.5
ms), though unchanged parses were still useful. These are checker timings,
not save-to-display latency. `watch` also polls every 300 ms and `--test`
executes all examples in a fresh worker so Node can reclaim the generated ES
modules. A future interface cache would need to preserve imported type
registries and locations, not merely compare exported function names.

## 0.6: test real tools as well as the compiler

The same three generations now build the formatter planner and run its four
examples, including the batch boundary. This checks the Slop planner, not
host trivia preservation or runtime limits. `examples/fixed.slop` also works
without a new primitive: `div` and `rem` suffice for signed nearest-even
rounding. Comparing the remainder magnitude with the remaining distance
avoids doubling it at the integer limit. Multiplication before division can
still exceed that limit. Keeping the rounding policy in a module makes it
reviewable and avoids reserving more names in existing programs.
