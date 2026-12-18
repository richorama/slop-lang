# slop-lang 0.6.0 · coding agent specification

Target the implemented Stage 2 preview, not a proposed language draft. The
installed compiler is `slop` (alias `slop-lang`). Run `slop guide` to read
this document anywhere. `slop guide --json` also gives the compiler version
and absolute `examplesDir` for working programs. No registry install needed.

## Task protocol

1. Write the requested logic in `.slop`, not JavaScript. Prefer one module.
   For replayable pure state machines, use `slop simulate` (below). For
   a single exported function, `slop build --app` generates a browser UI
   and a Node HTTP endpoint (below). Otherwise add a thin browser or Node 24
   `.mjs` host for I/O only. There is no `main`, `print`, import from npm, adapter,
   network, mutation, `run` command or REPL in this preview.
2. State ambiguous units, rounding, limits and error precedence. Write named
   `example` assertions for ordinary, boundary and invalid inputs. Do not
   weaken existing examples, public signatures, IDs or contracts to get green.
3. Run `slop check FILE --json`, then `slop test FILE --json`. Fix the first
   error and repeat. Check `passed` is nonzero and `failed` is zero. `check`
   and `build` do **not** run examples. Build into a fresh directory. Exercise
   the actual host if you wrote one. Never edit generated JS as the solution.
4. Report changed files, exact commands, results and remaining limitations.
   Do not claim a proof from passing tests or generated samples.

## Changing existing programs

- Keep `"language": "0.5"` in `slop.json` with toolchain 0.6.0. The bundled
  `fixed.slop` in `examplesDir` is optional: copy it into your package, list
  `"fixed": "fixed.slop"` under `modules`, and `use fixed [round-ratio scale-by]`.
  `scale-by 1999 1750 10000` returns `Some 350`. Round once, ties to even;
  zero denominator gives `None`. Intermediate products must fit the Int limit.
- For ongoing edits, `slop watch FILE_OR_DIR --test --json` streams one JSON
  object per observed snapshot until interrupted. Inspect `diagnostics`,
  `reused` (module names), `tests.passed` and `tests.failed`. No `tests`
  means tests were not run. Use one-shot `check` and `test` for final evidence.
  Editors can start `slop lsp --stdio` for diagnostics and formatting, not tests.

- `slop fmt FILE` prints formatted Slop without modifying the file. Review
  the output separately; never redirect over the input. `slop fmt FILE --check
  --json` reports `changed: true` and exits 1 on style drift. Syntax errors
  have diagnostics instead. Formatting does not check types or run examples.
  Apply formatting before collecting revision-bound edit handles.
- Start with `slop context FILE FUNCTION` or `slop context DIR MODULE.FUNCTION`.
  Read `target.source`, signature `types`, `callers`, dependency interfaces
  and potentially affected `examples`. To include an assertion, repeat with
  `--example "exact label"`. Follow a caller by querying its qualified name.
- `--depth 1` requests direct dependency bodies and the next interfaces.
  Check `truncated` and each dependency's `form`; if necessary narrow the
  target or raise `--max-bytes 16384` (default). A pinned example and target
  are never clipped. Re-query if the project `revision` changes.
- `slop metrics FILE_OR_DIR --summary` gives source and decision counts.
  Omit `--summary` for per-function locations, scores and reference counts.
  Both commands are static JSON reports, not test results. Run `slop test`.

## Complete program: tickets.slop

```slop
module tickets
export Order OrderError price

record Order
  id "018f0000-0000-7000-8000-000000000601"
  people: Int
  member: Bool

enum OrderError
  id "018f0000-0000-7000-8000-000000000602"
  EmptyGroup
  TooMany

defn price [order: Order] -> Result<Int, OrderError> ! pure
  id "018f0000-0000-7000-8000-000000000603"
  ensures
    match result
      case Ok pennies
        >= pennies 0
      case Err _
        true
  reject OrderError.EmptyGroup when <= order.people 0
  reject OrderError.TooMany when > order.people 10
  accept
    let rate =
      if order.member
        800
        1000
      * rate order.people

example "two members"
  = (price (Order :people 2 :member true)) (Ok 1600)

example "upper limit included"
  = (price (Order :people 10 :member false)) (Ok 10000)

example "empty group"
  = (price (Order :people 0 :member true)) (Err OrderError.EmptyGroup)

example "above the limit"
  = (price (Order :people 11 :member false)) (Err OrderError.TooMany)
```

Save this host as `main.mjs` beside `tickets.slop`:

```js
import { slop } from './out/tickets.mjs';
const answer = await slop.price({ people: 2n, member: true });
console.log(answer.tag === 'Ok' ? `${answer.value}p` : answer.error.tag);
```

```sh
slop check tickets.slop --json
slop test tickets.slop --json
slop challenge tickets.slop price --limit 64
slop build tickets.slop --out-dir out --json
node main.mjs  # 1600p
```

`out` **must not exist**. On repeat builds choose a new destination and update
imports, or move the previous generated directory aside. Keep emitted files
together (including `slop-runtime.mjs`). No compiler needed at runtime.

## Browser and server deployment

For the tickets example run `slop build tickets.slop --app price --out-dir app`.
Use `--app MODULE.FUNCTION` for package directories. Choose a new output path.

- Serve **only** `app/public/` as static files over HTTP (`.mjs` as JavaScript).
  The browser executes locally. Enter `[{"people":2,"member":true}]` and run.
  All shipped logic is visible. Do not use client results as authoritative.
- Or keep the whole output together and run `node app/server.mjs` (Node 24).
  POST the same array to `http://127.0.0.1:3000/invoke` as `application/json`.
  `HOST` and `PORT` override the loopback defaults. The server serves no UI.
- Send positional arguments, not parameter names. Use decimal safe integers
  or `{"$int":"..."}` for Int. This example returns HTTP 200 and
  `{"ok":true,"value":{"tag":"Ok","value":{"$int":"1600"}}}`.
  A business `Err` is also HTTP 200; check the inner tag. Failed calls return
  `{"ok":false,"code":"..."}`. Input limit 1 MiB. For trusted use only.
- For a custom host use ordinary `build` without `--app` and import the same
  `.mjs` facade in the browser or on the server. No HTTP or DOM APIs in Slop.

## Source grammar and semantics

- UTF-8, two spaces per indent, no tabs. `;` starts a line comment outside
  strings. Write `module name` first, optional `use` lines, one optional
  `export` line of space-separated names, then top-level declarations.
  Prefer ASCII lower-case names for modules and values, UpperCamelCase for
  types and variants. Hyphens can be part of names: subtraction is `- x y`.
- Every exported `defn`, `record` and `enum` needs a unique lower-case UUID
  as its first child. Generate new IDs with `node -p 'crypto.randomUUID()'`;
  keep IDs stable across edits. Private declarations may omit IDs. Export
  the data types used by public functions too. Functions can refer forward.
- Function header (one line): `defn name [p: T, q: U] -> R ! pure`. Then
  optional `id`, zero or more `requires` and `ensures`, then either `body`
  with one child expression of type R, or the decision form shown above.
  No statements or `return`. A bare function name is a value. `(f)` calls
  a zero-argument function. `(x)` is a call, **not** parentheses for grouping.
- Prefix calls: `+ a (* b c)`, not `a + b * c` or `f(a, b)`. Spaces separate
  arguments; commas separate typed parameters and vector elements. In an
  ordinary call each indented child supplies another argument. Use inline
  parentheses for nested calls; use layout for multi-line special forms.
- `let x = EXPR` has one indented child: the expression using x. For `let x =`
  with no inline initializer, put **two** children at the same indent: the
  initializer, then the body (see `rate`). Nest lets. No rebinding, shadowing
  or unused locals. Use `let xs: Vec<Int> = []` when inference lacks context.
- `if BOOL` has two indented children, then and else, of the same type. Only
  one runs. `cond` has ordered `case BOOL` children and a final `else`, each
  with one further-indented result. `match EXPR` has `case PATTERN` children
  with one result each. Cover every variant, no unreachable arms. Bind a
  payload by name or ignore it with `_`. No truthiness or implicit casts.
- `example "label"` has one indented Bool expression. It runs with `test`,
  not on import. `=` means structural equality, not assignment.

## Types and operations

| Type | Forms and rules |
| --- | --- |
| `Int` | Signed integers, bounded by runtime limits. Binary `+ - *`, unary `-`, comparisons `< <= > >=`. `div a b` and `rem a b` return `Option<Int>`; quotient truncates toward zero, zero divisor gives `None`. `int-abs x`, `int-min a b`, `int-max a b`. `int-sqrt n` returns `Some` of the floor root or `None` for negatives. No floats, `/` or `%`. |
| `Bool` | `true`, `false`, unary `not`, short-circuit `and`/`or` (at least two operands). `=` and `!=` compare like-typed data, not functions. |
| `String`, `Unit` | JSON-style double quotes. `string-append a b`, `string-length s` counts Unicode scalars, `string-utf8-length s` counts UTF-8 bytes. `unit` is the Unit literal. `int-to-string n` formats signed decimal. `string-join parts sep` takes `Vec<String>` then `String`. `string-split s sep` splits on a literal separator and keeps empty fields; `string-split s ""` returns Unicode scalars as `Vec<String>`. `string-segments s cuts` keeps each delimiter scalar in `cuts` as its own element alongside nonempty runs, e.g. `"ab,,c"` with `","` → `["ab", ",", ",", "c"]`. No interpolation. |
| `Vec<T>` | Homogeneous `[1, 2]`; `length xs`, `at xs i` (zero-based, returns `Option<T>`), `vec-push xs x`, `vec-concat xs ys`. `vec-slice xs first next` copies the half-open range, clamped to valid indices (negative bounds start at zero). `vec-flatten batches` joins one level in order, e.g. `[[1], [], [2]]` → `[1, 2]`. Operations produce new values. |
| `Option<T>` | `Some x` or `None`. Use `case Some x` and `case None`. No null. |
| `Result<T, E>` | `Ok value` or `Err reason`. Match both. Expected failures are values, not exceptions. |
| Records | Nominal, immutable. Supply all fields exactly once: `Order :people 3 :member false`. Read `order.people` or `field order :people`. Copy with `with order :member true`. No recursive data types. |
| Enums | One variant per line, e.g. `Free` or `Paid Int` inside `enum Ticket`. Construct `Ticket.Free` or `Ticket.Paid 500`. Match with `case Ticket.Free` and `case Ticket.Paid amount`. |
| Functions | Internal `Fn<[Int], Int>` etc. Pure closures may capture values. `map xs f`, `filter xs predicate` (Bool), `filter-map xs f` (keep each `Some` payload, skip `None`), but `fold f init xs`, accumulator first. `vec-scan f init xs` returns the successive accumulators, excluding `init` (running totals, offsets). No callbacks across the JS boundary. |

Use `filter` or `filter-map` rather than rebuilding a vector with `fold` and
`vec-push`: each push copies its prefix. Selection visits each item once in
order. For zero or more outputs per item,
use `vec-flatten (map xs expand)` rather than folding `vec-concat`.
Use `string-join chunks ""` rather than folding `string-append`. If the
fragments already exist, track the range and join once with
`string-join (vec-slice chunks first next) ""`. Avoid storing a growing
prefix in `vec-scan`: it retains every intermediate accumulator.
Built-ins are not first-class: wrap `int-to-string` in a named function or
lambda to pass it to `map`. See `examplesDir/alerts.slop` for a complete example.

`slop test FILE --fuel --json` adds `results[].fuel` with `used`, `limit`,
`maxVectorLength`, `maxStringScalars` and `hotspots` (locations and ticks).
`vectorCopies` counts slots copied by `vec-push`, `vec-concat`, `vec-slice` and `vec-flatten` in total
and at each reported hotspot. Compare two input sizes: doubling the input
but quadrupling copies suggests repeated prefix copying.
On `R_FUEL`, `denied` gives the first unaffordable charge, not the total
cost of completing the program. Each example gets a fresh 1,000,000 ticks.

`slop profile FILE FUNCTION SAMPLES.json` measures an exported call per sample
(package: `slop profile DIR MODULE.FUNCTION SAMPLES.json`). Use the same samples
as `compare`, or `--generated` without preconditions. Inspect `results[].fuel.phases`
for `input`, `execution` and `output` ticks sharing one budget. Check `failedPhase`
and `failureCode` on failures. `Err` is a rejection, not a failed call.

`slop costs BEFORE AFTER --summary` compares the same named examples in two
files or packages under one profile. For a CI limit, add e.g.
`--max-fuel-increase 10 --max-copy-increase 0` (whole percentages, per example).
Without limits increases are reported, not rejected. Keep baseline examples
unchanged: missing, edited or failing examples and zero comparisons fail the
check. New examples must pass. Omit `--summary` for hotspots and denied charges.
This measures complete assertions, not time or behavioural equivalence.

## Complete program: totals.slop

```slop
module totals

defn add [acc: Int, item: Int] -> Int ! pure
  body
    + acc item

defn sum [xs: Vec<Int>] -> Int ! pure
  body
    fold add 0 xs

defn mean [xs: Vec<Int>] -> Option<Int> ! pure
  body
    div (sum xs) (length xs)

example "doubled values"
  = [2, 4]
    map [1, 2]
      fn [x: Int] -> Int ! pure
        * x 2

example "empty input has no mean"
  = (mean []) None

example "integer mean"
  match mean [2, 3]
    case Some n
      = n 2
    case None
      false
```

## Decisions, contracts and changes

- Ordinary `body` returning `Result` constructs `Ok`/`Err` explicitly. In a
  decision **instead of body**, list exactly one `reject E.Case when BOOL`
  per variant of a payload-free error enum. First true rule wins. `accept`
  takes a T, not `Ok T`; the compiler wraps it. Never mix the two forms.
- `requires` checks inputs at invocation. `ensures` sees the actual `result`
  including the Result wrapper. Predicate failures abort the call; use `Err`
  for routine bad input. Predicates can use data, primitives, `let`, `if`,
  `match`, etc., not user functions, closures, `map`, `filter`, `filter-map`
  or `fold` or `vec-scan`. Recursive
  calls, data sizes and operations have finite runtime budgets.
- For maintenance, keep the original and candidate separate. Example request
  `offer.change`: discount **only groups of five or more members** to 700p
  per person. Compare against the original tickets module, not a moved baseline.

```change
change price
  define eligible
    and order.member (>= order.people 5)
  preserve rejection-policy
  preserve when not eligible
  ensure when eligible
    = after (* order.people 700)
  ensure <= after before
```

`slop compare tickets.slop candidate.slop price --generated --change offer.change`
prints JSON. Keep module, IDs, schemas and signature identical. Put definitions before all obligations.
Definitions and `when` guards use inputs; `before` and `after` are successful payloads. Changed
rejections, unexercised clauses or runtime failures block acceptance. For
`requires` or unsupported generator types use a samples JSON file instead of
`--generated`, e.g. `[{"label":"five","args":[{"people":5,"member":true}]}]`.
Add cases for every guard. Use synthetic data; reports include actual values.

Optional `.change` lines `limit fuel-increase 15%` and `limit copy-increase 0%`
apply per affected named example, not per generated input. Put them after any
`define` blocks and keep at least one value clause. Inspect `contract.costs`
for lost baselines and exceeded limits. Keep original example assertions intact;
add representative workloads **before** starting the edit. For a runnable pair,
review `premium-slow.expr` then `premium.expr` against `delivery.slop` with
`--change premium-budget.change` (all in `examplesDir`).

For growth checks, add `expect scaling linear by pages` alongside `preserve`
(or other value clauses). Use at least three explicit samples: start with a
nonempty vector or string parameter named `pages`, then repeat the preceding
value twice at each step. Keep other arguments fixed. The candidate must
succeed on every call and use at most twice the previous execution ticks.
Inspect `contract.scaling.points[].growth` for the candidate location with
most excess work. If `contract.scaling.suggestion` is present, its `expression`
is a candidate **whole body**. Re-run review with the original samples and
request; the hint is not an approval. This is sampled evidence, not a proof.
Try `slop profile pages.slop collect pages.json --linear pages` in `examplesDir`
(expected exit 1), then review `pages.expr` with `pages.json --change pages.change`.

## Headless state machines

Export `init [] -> State`, `update [state: State, event: Event] -> State` and
`view [state: State] -> Output` in one module (ordinary `defn` headers with
`! pure` and IDs). State, Event and Output stand for your own data types.
Run `slop simulate FILE_OR_PACKAGE events.json` (add `--module NAME` if needed).
Try `alerts.slop` with `alerts.json` from `examplesDir`. No custom host needed.

Input is an array of events in facade form. Use JSON integer literals within
JS safe range or `{"$int":"9007199254740993"}`. Emit time as explicit events
rather than relying on a clock. Read stdout as JSON **lines**: `{step,view}`
for the initial state at 0 and after each event, then a final status. Require
`ok: true` and exit 0. Outputs encode Int as `{"$int":"..."}`. A runtime
failure stops replay and names the failing `step`, `phase` and `failureCode`.
This does not run examples; still use `slop test`.

## Host, packages and diagnostics

- Generated exports are async: `await slop.price(...)` or `await slop["a-b"](...)`.
  Int ↔ JS `bigint`, not `number`; Bool/String ↔ boolean/string, Vec ↔ array,
  records ↔ exact plain objects. Tagged values: `{tag:"Some",value:...}`,
  `{tag:"None"}`, `{tag:"Ok",value:...}`, `{tag:"Err",error:...}`,
  `{tag:"EmptyGroup"}`, `{tag:"Unit"}`. Inspect generated declarations for
  exact shapes. Invalid host types or broken contracts reject the Promise.
  Convert bigint explicitly for JSON, e.g. to decimal strings.
- Multiple modules: put `{"language":"0.5","modules":{"orders":"orders.slop","app":"app.slop"}}`
  in `slop.json`, with matching module declarations. In `app`, put
  `use orders [Order price]` before exports and call `price order` unqualified.
  Use only exported names; no import cycles. Check, test and build the package
  **directory**, not an importing file. See `examplesDir/commerce`.
- `slop --help` lists commands. `slop sexp-view FILE` shows parsed structure;
  `slop inspect FILE NAME` shows an exported function's interface. `challenge`
  explores bounded inputs; it is not an assertion of correctness. Read JSON
  `diagnostics[].code`, `message`, `span.startLine`, `span.startColumn` (1-based
  when present). Exit 0 success, 1 program/review failure, 2 usage or I/O,
  3 internal compiler error. Fix layout before types. Report unsupported
  features instead of inventing syntax or silently switching languages.
