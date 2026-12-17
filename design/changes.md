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

- One `change <function>` root, optional definitions, optionally `preserve rejection-policy` and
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
