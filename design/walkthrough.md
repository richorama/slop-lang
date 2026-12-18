# Extended walkthrough: syntax, banking and host boundaries

slop-lang is a typed, functional Lisp targeting Node. This walkthrough uses draft
0.5 of the [specification](../spec.md). The preview supports the pure
examples, package imports and [single-file structural edits](review.md).
Adapters and effects remain design proposals.

The source style is intentionally light on brackets. It still reads into Lisp
syntax trees: code has a regular data representation for static analysis and
structural edits. That does not mean programs can evaluate arbitrary source.

## Prefix calls, with indentation for structure

```slop-lang
module basics

defn doubled [items: Vec<Int>] -> Vec<Int> ! pure
  body
    map items
      fn [x: Int] -> Int ! pure
        * x 2

example "double each item"
  = (doubled [1, 2, 3]) [2, 4, 6]
```

Function calls use Lisp's prefix order: `* x 2`. Each deeper form supplies
another argument to its parent for ordinary applications, so the canonical
`sexp-view` is:

```sexp-view
(call (primitive map) (ref items)
  (fn ((param x Int)) Int (effects)
    (call (primitive *) (ref x) (int 2))))
```

That view is a compiler/tool representation, not a second style you must write.
Use parentheses for a small inline group, as in the example's `= (...) [...]`.
Otherwise, indentation shows the structure. Two spaces make one block level;
[`slop fmt`](reference.md#format-one-module) preserves those levels and
normalizes spacing within each line.
Special forms have explicit block rules rather than behaving like ordinary
calls. Source parentheses enclose calls, not arbitrary layout blocks:
`doubled` names a function value, `(doubled [3])` calls it, and `(opening-account)`
calls a function with no arguments. `(3)` is an invalid call, not grouping.

Function bodies are expressions; pure functions can also be values and closures.
Values are immutable; higher-order built-ins such as `map` and `fold` accept
pure callbacks.

## Bindings and branches have explicit scope

Each `let` binds one name and has one body expression. The name is not in scope
in its own initializer. A block-valued initializer goes first, then the body:

```slop-lang
module choosing

defn absolute [value: Int] -> Int ! pure
  body
    let magnitude =
      if < value 0
        - value
        value
      magnitude
```

`if` evaluates exactly one of its two branches; both must have the same type.
There is no truthiness, implicit conversion, assignment or implicit return of
`undefined`. Shadowing a visible name is an error. An unused local binding is
also an error; if discarding a result is intentional, a wildcard match makes
that decision explicit.

## Typed records and explicit absence

```slop-lang
module data

record Account
  id: String
  pence: Int

defn opening-account [] -> Account ! pure
  body
    Account :id "A" :pence 1000

example "with makes a new value"
  let original = (opening-account)
    let updated = with original :pence 700
      and
        = (field original :pence) 1000
        = (field updated :pence) 700
```

Types are nominal: identical fields do not make two record types interchangeable.
`Int` is arbitrary precision and becomes JavaScript `bigint`, not `number`.
There is no null or implicit conversion. Use `Option<T>` for absence and
`Result<T, E>` for expected errors. The record type alone does not assert that
`pence` is nonnegative.
Constructors require all fields exactly once. For larger records, use indented
`:field expression` clauses; a `:field` line can instead have one child
expression. These are field syntax, not calls to a keyword. Ordinary functions
do not accept keyword arguments. `field` selects a statically known field;
`with` copies a record with named replacements and cannot change its type.

Vectors are homogeneous. `at items index` returns `Some value` or `None`,
including for negative indices; `vec-push` and `vec-concat` build new vectors
without mutating their inputs. Integer `div` and `rem` likewise return
`Option<Int>` (`None` on zero divisor). Matching must cover every possible
variant; missing and unreachable arms are errors. There is no unchecked indexing
or division.
For example:

```slop-lang
module lookup

defn first-or-zero [items: Vec<Int>] -> Int ! pure
  body
    match (at items 0)
      case Some value
        value
      case None
        0
```

Text uses Unicode scalars, not JavaScript UTF-16 code-unit counts. There is no
implicit normalisation or string/number conversion:

```slop-lang
module text

example "one scalar, two UTF-16 code units"
  = (string-length "\ud83d\ude00") 1

example "no implicit normalisation"
  != "\u00e9" "e\u0301"

example "explicit string concatenation"
  = (string-append "Hello, " "slop-lang") "Hello, slop-lang"
```

## Contracts are checked, not magically proved

```slop-lang
module contracts

defn maximum [left: Int, right: Int] -> Int ! pure
  ensures >= result left
  ensures >= result right
  ensures
    or
      = result left
      = result right
  body
    if >= left right
      left
      right

example "maximum"
  = (maximum 3 8) 8
```

`requires` predicates run before the body; `ensures` run on normal returns.
Both are runtime checks and pure expressions. They are not proofs for all
inputs. Expected invalid input should normally return `Err`, not trigger a
precondition failure.
Contracts use a fixed safe expression subset: data construction, local bindings,
conditionals, matching and total primitives. They cannot call even a pure user
helper, invoke a closure or use `map`/`fold`. This keeps obligations inspectable
without chasing arbitrary executable code. `result` exists only in
postconditions. Contracts apply to internal calls as well as host calls.

`cond` picks the first true test; its final `else` is mandatory. This fragment
assumes typed `balance`, `price` and `PurchaseError` definitions in its module:

```slop-lang
cond
  case < balance price
    Err PurchaseError.InsufficientFunds
  else
    Ok (- balance price)
```

## A complete module: transfer between immutable accounts

```slop-lang
module banking
export Account Transfer TransferError transfer

record Account
  id "018f0000-0000-7000-8000-000000000011"
  id: String
  pence: Int

record Transfer
  id "018f0000-0000-7000-8000-000000000012"
  source: Account
  destination: Account

enum TransferError
  id "018f0000-0000-7000-8000-000000000013"
  InvalidAmount
  InvalidBalance
  SameAccount
  InsufficientFunds

defn transfer [source: Account, destination: Account, amount: Int] -> Result<Transfer, TransferError> ! pure
  id "018f0000-0000-7000-8000-000000000014"
  ensures
    match result
      case Ok next
        let from = field next :source
          let to = field next :destination
            and
              = (field from :id) (field source :id)
              = (field to :id) (field destination :id)
              = (field from :pence) (- (field source :pence) amount)
              = (field to :pence) (+ (field destination :pence) amount)
              >= (field from :pence) 0
              >= (field to :pence) 0
              = (+ (field from :pence) (field to :pence))
                (+ (field source :pence) (field destination :pence))
      case Err _
        true
  body
    let available = field source :pence
      let target = field destination :pence
        cond
          case <= amount 0
            Err TransferError.InvalidAmount
          case or (< available 0) (< target 0)
            Err TransferError.InvalidBalance
          case = (field source :id) (field destination :id)
            Err TransferError.SameAccount
          case < available amount
            Err TransferError.InsufficientFunds
          else
            Ok
              Transfer
                :source (with source :pence (- available amount))
                :destination (with destination :pence (+ target amount))

example "successful transfer"
  let source = Account :id "A" :pence 1000
    let destination = Account :id "B" :pence 250
      match (transfer source destination 300)
        case Ok next
          and
            = (field (field next :source) :pence) 700
            = (field (field next :destination) :pence) 550
            = (field source :pence) 1000
        case Err _
          false

example "insufficient funds"
  = (transfer
      (Account :id "A" :pence 100)
      (Account :id "B" :pence 250)
      101)
    (Err TransferError.InsufficientFunds)
```

The postcondition checks identity, the precise balance changes, nonnegative
results and conservation. It says little about which error to return, so
examples pin down selected cases. Returning `Err` for everything would satisfy
the postcondition but fail the success example: a partial specification remains
partial.

What if the implementation accidentally drops the same-account check? Both
examples still pass. The [decision interface experiment](decisions.md)
makes that a visible policy change instead of a body edit. See the [native
version](../examples/banking.slop) and [try the review workflow](review.md).

Nothing mutates or writes to a database. Persisting the result safely still
requires concurrency and transaction design.

## JavaScript and npm are first-class boundaries

slop-lang compiles to JavaScript modules, with source maps and generated
TypeScript declarations. Existing Node applications should be able to call a
slop-lang module without rewriting the rest of the application:

```javascript
import { slop } from "./generated/banking.mjs";

const result = await slop.transfer(
  { id: "A", pence: 1000n },
  { id: "B", pence: 250n },
  300n
);
```

This host code uses the Stage 2 generated facade. The boundary
validates/copies data, preserves `bigint`, and returns expected business
`Result` values. Type or contract failures are not business errors.
For example, `Ok` is encoded as `{ tag: "Ok", value: ... }`, while `Err` is
`{ tag: "Err", error: ... }`. `None` is `{ tag: "None" }`, not `null`, and
`Unit` is `{ tag: "Unit" }`, not `undefined`. Every facade call returns a
Promise; invalid inputs reject it rather than throwing synchronously.

Host objects must have exactly the expected own data properties. Accessors,
class instances, cyclic objects, sparse arrays, extra fields and malformed
Unicode strings are rejected. Inputs and outputs are detached copies: mutating
a host object cannot change an existing slop-lang value. `42` is never converted
to `42n` automatically. Fractional-number APIs and JS callbacks are outside
the initial interop subset.

### Draft only: adapters (not implemented)

The design connects npm packages through typed adapters with explicit effects.
The host provides its capability; writing an effect name does not grant
authority. The first profile trusts Node packages and adapter code. A typed
wrapper is **not** a sandbox, and slop-lang cannot promise that foreign code is
pure or harmless.

For example, these are two separate modules:

```slop-lang
module adapters
export slugs

defadapter slugs
  id "018f0000-0000-7000-8000-000000000006"
  operation make [text: String] -> String
```

```slop-lang
module articles
use adapters [slugs]
export make-slug

defn make-slug [service: Cap<slugs>, text: String] -> Result<String, ForeignError> ! [slugs.make]
  id "018f0000-0000-7000-8000-000000000007"
  body
    slugs.make service text
```

The host explicitly loads trusted JavaScript and binds its operation table
to the generated interface descriptor. The specified `bindAdapter` runtime API
creates an opaque handle; source cannot construct one. Implementing this API
is deferred to the adapter milestone; no runtime package exists today.
The host supplies that handle as `service` to `slop["make-slug"]`.
An effect annotation does not grant authority. Handles cannot be put in
records, returned, locally aliased or captured by closures.

`slugs.make` returns `Ok text` for a valid result, or `Err ForeignError.Rejected`
for a thrown/rejected operation and `Err ForeignError.InvalidOutput` for bad
returned data. Business results stay nested: an operation returning
`Result<T, E>` has an effective result of `Result<Result<T, E>, ForeignError>`.
Neither foreign errors nor business errors absorb contract/resource failures.
Calls within one invocation run sequentially, with no automatic retries or
rollback. Separate host invocations may interleave; a handle is not a lock.
Bootstrap failures are host setup errors, not operation `Result` values.

## Safety is explicit, not unlimited

The checker covers all declarations, even unused ones, and all branches.
Calling a helper requires its declared effects, not just the effects its
current body happens to use. `check` and `build` do not execute source examples
or adapter initialisers; `test` runs pure examples separately.

Pure does not mean terminating or cheap. Every invocation shares finite fuel
and size/depth limits across calls, contracts and primitives. A huge integer
operation can fail a resource check before allocation. Fuel cannot stop trusted
JavaScript that loops forever; hard deadlines require supervised execution.
A postcondition failure cannot undo an already completed external action.

## Code as data, and agent edits

The layout reader produces a lossless concrete syntax tree with source spans.
The structural editor uses it; the checker lowers it to a typed
core IR with mappings back to source. An agent can inspect a focused function
interface, replace an expression by a revision-bound
tree edit and get exact diagnostics—rather than regenerate and resend an entire
file. The canonical `sexp-view` is useful for inspection, not as patch input.
An interface inspection includes the full contracts and effects, not a lossy
summary presented as the whole obligation. A body edit cannot quietly weaken
a contract. Stale revisions and failing examples prevent patch publication.

There are no user macros or runtime `eval` in the first version. This keeps
ordinary syntax inspectable without opening an unrestricted code-execution
escape hatch.

The real test is not whether this has fewer brackets. Compare total tokens,
retries and regressions per successfully validated change against TypeScript
with equivalent validation/structural tools and an existing typed Lisp, with
correctness held constant. None of those gains has been measured yet.
