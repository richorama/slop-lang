# Check the intent of an edit

A `.change` file describes a maintenance request, **not** a permanent postcondition
or part of the shipped application. The compiler checks it against the original
function. The reviewer runs it against both revisions on the same inputs. This is
an experimental extension to the [single-file editing protocol](review.md).

## Example: premium delivery

Delivery currently costs 499 pence below £50 and is free otherwise. Lower the
threshold to £30 for premium customers only. Keep ordinary prices, smaller
orders and the ordered rejection rules unchanged. Never increase a fee.

[The request](../examples/premium.change):

```slop
change fee
  preserve rejection-policy
  preserve when not premium
  preserve when < subtotal 3000
  ensure when and premium (>= subtotal 3000)
    = after 0
  ensure <= after before
```

Run from the repository root in Bash. First compare the original with itself.
This **should exit 1**: changing nothing would not implement the request.

```bash
npm run build
slop() { node dist/src/cli.js "$@"; }
request=examples/premium.change
slop compare examples/delivery.slop examples/delivery.slop fee --generated --change "$request"
```

The ordinary diff is empty. In `contract.clauses`, the obligation on line 5
has status `violated`. The first witness is a premium basket of 3000 pence:
`before` and `after` are both 499, but `after` must be zero. The threshold
comes from the **request** even though neither implementation mentions it.

Now review [the proposed expression](../examples/premium.expr) on a copy:

```bash
work=$(mktemp -d)
file="$work/delivery.slop"
cp examples/delivery.slop "$file"
slop inspect "$file" fee > "$work/task.json"
handle=$(node -p 'require(process.argv[1]).handle' "$work/task.json")
edit=("$file" fee "$handle" examples/premium.expr --generated)
slop review "${edit[@]}" --change "$request" > "$work/review.json"
cat "$work/review.json"
```

Expect `contract.ok: true`, all four value clauses `passed`, and a preserved
policy. Three of 32 sampled outputs change. Inspect `diff` and the witnesses.
**Only if you approve the change**, publish it to the disposable copy:

```bash
approval=$(node -p 'require(process.argv[1]).approval' "$work/review.json")
slop apply "${edit[@]}" "$approval" --change "$request"
slop test "$file"
```

Try replacing `>= subtotal 3000` with `> subtotal 3000` in a copy of the
expression and running a fresh review against the **original** module. Both
examples pass but the equality boundary violates the request. No approval is
issued. To replay a witness, put its `label` and `args` into a one-element
JSON array and supply the file instead of `--generated`. Other guards may be
unexercised on the smaller sample.

## Put a budget on an edit

The [budgeted delivery request](../examples/premium-budget.change) adds two
optional obligations to `premium.change`:

```change
  limit fuel-increase 15%
  limit copy-increase 0%
```

Try two edits against the same original file. Neither command writes to it:

```bash
file=examples/delivery.slop
handle=$(node dist/src/cli.js inspect "$file" fee | node -p 'JSON.parse(require("fs").readFileSync(0)).handle')
request=examples/premium-budget.change
node dist/src/cli.js review "$file" fee "$handle" examples/premium-slow.expr --generated --change "$request"
node dist/src/cli.js review "$file" fee "$handle" examples/premium.expr --generated --change "$request"
```

Both versions pass every value clause and both examples. The first checks the
subtotal before premium status. The second checks `premium` first, so `and`
skips the comparison for ordinary customers. With the current compiler:

| Whole example | Original fuel | Subtotal first | Premium first |
| --- | ---: | ---: | ---: |
| ordinary delivery | 21 | 27 | 24 |
| free for large orders | 21 | 22 | 22 |

The first review exits 1 without an approval. In `contract.costs.results`,
`ordinary delivery` lists `fuel` in `exceeded`. The second passes: 24 is
within 15% of 21. A 14% allowance would fail. These are operation counts,
not timings or a promise about all baskets.

- Specify each limit at most once after any definitions. Use a non-negative
  whole percentage with a `%` suffix. `0%` allows no increase. From zero
  copied slots, **any** positive count exceeds a relative limit. Limits do
  not replace the required value clauses or change the runtime fuel budget.
- `compare`, `review` and `apply` use the [same comparison as `slop costs`](reference.md#compare-example-costs),
  restricted to named examples that reference the target directly or through
  callers in each revision. `slop costs` itself covers the entire project.
  Reference analysis is static: a branch might never call the target at
  runtime. Write examples that exercise the work you care about.
- At least one affected assertion must pass unchanged on both sides. Removing
  one, disconnecting its caller, editing its expression or failing it blocks
  approval. A new passing example cannot replace a baseline. Limits apply to
  **each** comparable example, not an average. All candidate examples still
  have to pass, including unrelated ones.
- `contract.costs` is separate from sampled value evidence. It measures
  complete example assertions, not generated inputs, `.change` predicates or
  exported JS calls. Without `limit` it is absent. For hotspot locations use
  `slop test FILE --fuel --json` or `slop costs BEFORE AFTER`.

## Check how work grows

The [page collector](../examples/pages.slop) joins pages in order. Its fold
copies every previous page at each step. The [change request](../examples/pages.change)
asks for the same values and checks how much work the **candidate** does as
we double the input:

```slop
change collect
  preserve
  expect scaling linear by pages
```

```sh
file=examples/pages.slop
# Exits 1 on purpose: all calls succeed, but the second takes more than twice the work.
node dist/src/cli.js profile "$file" collect examples/pages.json --linear pages
# Review the replacement without modifying the file.
handle=$(node dist/src/cli.js inspect "$file" collect | node -p 'JSON.parse(require("fs").readFileSync(0)).handle')
node dist/src/cli.js review "$file" collect "$handle" examples/pages.expr examples/pages.json --change examples/pages.change
```

| Pages | Fold execution ticks | `vec-flatten` execution ticks | Copied slots, fold → flatten |
| ---: | ---: | ---: | ---: |
| 4 | 45 | 15 | 20 → 8 |
| 8 | 117 | 27 | 72 → 16 |
| 16 | 357 | 51 | 272 → 32 |
| 32 | 1,221 | 99 | 1,056 → 64 |

- Supply at least three [explicit samples](../examples/pages.json), in order.
  Start with a nonempty `Vec` or `String`. Each next input must concatenate
  the previous one with itself, keeping all other arguments equal. Sizes count
  top-level vector elements or Unicode scalars. `--generated` is not a series.
- Specify at most one `expect scaling linear` after definitions. Omit `by`
  only if exactly one parameter is a vector or string. Keep at least one
  value clause: returning a constant could pass the doubling check alone.
- `compare`, `review` and `apply` check `contract.scaling` on the same calls
  used to compare outputs. Every candidate call must succeed (no `Err` or
  runtime failure). After the first, execution ticks must be **at most 2×**
  the preceding point's ticks. Boundary costs still count against the
  [invocation budget](reference.md#profile-exported-calls); they cannot dilute
  the ratio. Copies are reported, not used for this ceiling.
- When two successful calls exceed that ratio, `points[i].growth` locates
  the candidate site with the largest positive `excess`: its execution ticks
  minus twice its previous ticks (zero for a new site). Ties go to the first
  site charged. This considers every location, not just the three whole-call
  hotspots. In the 4 → 8 step, `pages.slop:6:5` goes from 24 to 80 ticks and
  20 to 72 copied slots. Its excess is 32 ticks; the **whole call** exceeds
  its ceiling by only 27, because other sites grow more slowly. Investigate
  the location; it needn't be the only cause. No attribution is made for
  rejections, incomplete runs or a missing successful baseline.
- If all calls succeed, `scaling.suggestion` may point to the **fold to
  edit**, not the expensive helper. It appears only for a whole-body fold
  from `[]` over the measured parameter when a growth location matches its
  reducer. A direct `vec-concat accumulator chunk` suggests `vec-flatten`;
  `vec-push accumulator item` suggests returning the immutable input.
  The checker must resolve the arguments in that order, with no transforms or
  reducer contracts. This works across modules. Nothing is rewritten: review
  the proposed `expression` against the same inputs and change request.
- This is a strict test on specific workloads, **not a complexity proof**.
  A threshold branch can cross the ceiling once; expensive fixed work can
  hide growth. Test multiple shapes and sizes and keep absolute costs in view.

## Name an input calculation

[Checkout](../changebench/checkout.change) can define eligibility from the
customer's original order, independently of what the caller passes to shipping:

```slop
change checkout.quote
  define net
    - order.subtotal order.discount
  define eligible
    and order.premium (>= net 3000)
  preserve when not eligible
  ensure when and eligible order.remote
    = after.delivery 250
```

This excerpt leaves standard eligible deliveries unconstrained. The full
request also specifies those, net, total and a price ceiling.

- Put up to 32 `define <name>` blocks **before** all obligations. Each has
  one indented expression. Its type must be inferable from the inputs and
  earlier definitions. Definitions may not shadow names, call application
  functions, read `before` or `after`, refer forward or go unused.
- Guards and predicates can reuse definitions. Each probe evaluates just its
  referenced definitions and their dependencies, as ordinary eager `let`s.
  A false guard skips the predicate and definitions needed only by it.
  A definition used in both probes runs separately in each. Definitions are
  private to the request and do not become application code.
- `order.subtotal` is shorthand for `(field order :subtotal)` in application
  expressions as well as requests. A path starts at a local value (or `result`
  in `ensures`) and may traverse nested records. It does not unwrap options,
  invoke methods or read arbitrary JS properties. `Enum.Case` is unchanged.
  Use `field` for projections from other expressions.

## What is checked

- One `change <function>` root, optional definitions, optional limits and scaling, optional
  `preserve rejection-policy` and
  1–32 value clauses. The target must match the exported function selected by
  `compare`, `review` or `apply`. Put `--change <request>` last, after the
  approval on `apply`. Without it, ordinary review semantics are unchanged.
- `preserve rejection-policy` requires a decision and compares the ordered
  error names and checked rejection expressions structurally. Even an equivalent
  predicate rewrite can fail. This is **not** sampled. `review` already locks
  the full interface; this clause also lets `compare` check policy across files.
- Value clauses run on **every paired success**, including unchanged outcomes.
  For `Result<T, E>`, `before` and `after` are the two `Ok` payloads of type `T`;
  otherwise they are the two return values. These names must not collide with
  parameters or module declarations. Matching rejections skip value clauses.
  Any observed change of rejection, acceptance, or runtime failure blocks the
  request even when `preserve rejection-policy` is absent. This first version
  does not support intentional changes to which callers are accepted.
- `preserve` requires equal successful values (structural equality). Add
  `when <inline Bool>` to restrict it. `ensure <Bool>` takes an inline predicate
  or one indented expression. `ensure when <inline Bool>` requires one indented
  predicate. Guards have only the original input bindings. Predicates can also
  use `before` and `after`. Both use the normal restricted contract checker,
  not arbitrary application functions. A clause constrains only what it says:
  **there is no implicit equality outside a guard**. Add explicit `preserve`
  clauses for unaffected cases. All applicable clauses must hold.
- The temporary predicates use the normal generated JS and runtime budgets.
  Each clause reports checks, violations, runtime errors and the first witness.
  Any `violated`, `error` or `unexercised` clause blocks approval. A predicate
  which is always true is still a weak specification.
- Generated input hints include the checked request and both revisions. Output
  bindings aren't input axes. Exploration is bounded, **not proof**. For functions
  with `requires`, supply explicit in-domain samples. Use only synthetic data:
  witnesses expose values. See the [benchmark](../bench/README.md#change-request-benchmark)
  for a concrete missed exception.
- Approval binds the exact request bytes (including comments and whitespace),
  sample digest, candidate and evidence. Omitting or changing the request on
  `apply` invalidates the old approval. This is not authentication. A host must
  control which request is required and who can publish; an unrestricted agent
  could start a new review without a request or write the file itself.
