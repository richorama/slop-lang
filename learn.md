# Learn Graft in Y Minutes

Graft is a proposed typed, functional Lisp targeting Node—not an installed
language. This walkthrough uses draft 0.3 of the
[specification](spec.md). There is no compiler yet, so examples are
design illustrations, not compiler-checked programs.

The source style is intentionally light on brackets. It still reads into Lisp
syntax trees: code has a regular data representation for static analysis and
structural edits. That does not mean programs can evaluate arbitrary source.

## Prefix calls, with indentation for structure

```graft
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
another argument to its parent, so the final tree is equivalent to:

```text
(map items (fn [x: Int] -> Int ! pure (* x 2)))
```

That tree is a compiler/tool representation, not a second style you must write.
Use parentheses for a small inline group, as in the example's `= (...) [...]`.
Otherwise, indentation shows the structure. Two spaces make one block level;
the formatter can keep it canonical.

Functions are expressions. They have one body expression, and may use pure
closures. Values are immutable; higher-order built-ins such as `map` and `fold`
accept pure callbacks.

## Typed records and explicit absence

```graft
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

## Contracts are checked, not magically proved

```graft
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

`cond` picks the first true test; its final `else` is mandatory:

```graft
cond
  case < balance price
    Err PurchaseError.InsufficientFunds
  else
    Ok (- balance price)
```

## A complete module: transfer between immutable accounts

```graft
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

Nothing mutates or writes to a database. Persisting the result safely still
requires concurrency and transaction design.

## JavaScript and npm are first-class boundaries

Graft compiles to JavaScript modules, with source maps and generated
TypeScript declarations. Existing Node applications should be able to call an
Graft module without rewriting the rest of the application:

```javascript
import { graft } from "./generated/banking.mjs";

const result = await graft.transfer(
  { id: "A", pence: 1000n },
  { id: "B", pence: 250n },
  300n
);
```

This is proposed generated output, not something runnable today. The boundary
validates/copies data, preserves `bigint`, and returns expected business
`Result` values. Type or contract failures are not business errors.

An npm package connects through a typed adapter interface with explicit effects.
The host provides its capability; writing an effect name does not grant
authority. The first profile trusts Node packages and adapter code. A typed
wrapper is **not** a sandbox, and Graft cannot promise that foreign code is
pure or harmless.

## Code as data, and agent edits

The layout reader produces one syntax tree with source spans. The compiler,
formatter, static analysis and structural editor share that tree. An agent can
inspect a focused function interface, replace an expression by a revision-bound
tree edit and get exact diagnostics—rather than regenerate and resend an entire
file. Parenthesized tree output remains useful for inspection and interchange.

There are no user macros or runtime `eval` in the first version. This keeps
ordinary syntax inspectable without opening an unrestricted code-execution
escape hatch.

The real test is not whether this has fewer brackets. Compare total tokens,
retries and regressions per successfully validated change against TypeScript
and an existing Lisp, with correctness held constant.
