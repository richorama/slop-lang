# slop-lang 0.6 proposal: make the decision part of the interface

**Experimental compiler extension, not part of [draft 0.5](../spec.md).**
The in-progress Stage 2 compiler parses and checks these clauses natively.
[Try the structural editing and behavioural review CLI](review.md).

> Change how a transfer is calculated without changing who gets refused.

slop-lang should be good at one job first: writing the parts of a Node application
where a small change in a rule has a large cost. Think transfers, refunds,
shipping eligibility and entitlements. Leave HTTP, storage and orchestration in
TypeScript. Give a reviewer two different questions to answer:

1. **Did we change the decision?** Read the ordered rules and the cases whose
   outcome changed.
2. **Did we change the calculation?** Review the success expression against its
   type, postconditions and examples. It cannot select an alternative rejection.

An ordinary `Result<T, E>` lists possible answers. It doesn't tell you **when**
each answer is allowed. Today the banking tutorial puts that knowledge inside
`body`. Delete the `SameAccount` branch: the signature, postcondition and both
examples still pass. Even a perfectly implemented body-only editor would allow
that edit. Another test would catch this instance. Moving the rules out of the
editable expression addresses the whole class of edits.

## One new form, no new runtime type

Keep the [banking module](walkthrough.md#a-complete-module-transfer-between-immutable-accounts),
including the signature `transfer : (Account, Account, Int) -> Result<Transfer,
TransferError>`, ID, postcondition and examples. Replace **only** its `body`
clause with this block:

```slop-lang-next
  reject TransferError.InvalidAmount when <= amount 0
  reject TransferError.InvalidBalance when or (< (field source :pence) 0) (< (field destination :pence) 0)
  reject TransferError.SameAccount when = (field source :id) (field destination :id)
  reject TransferError.InsufficientFunds when < (field source :pence) amount
  accept
    Transfer
      :source (with source :pence (- (field source :pence) amount))
      :destination (with destination :pence (+ (field destination :pence) amount))
```

The compiler, not the editable code, chooses `Err` or `Ok`. There is no second
copy of the rules in a contract. A new `TransferError` variant forces a
review of the decision. Reordering two lines can change the public answer,
even though the generated TypeScript call signature stays identical.

Here is a second use, with a scalar success value. A free-shipping threshold
is deliberately **not** protected by these rules:

```slop-lang-next
enum ShippingError
  UnsupportedRegion
  EmptyBasket

defn shipping [served: Bool, count: Int, subtotal: Int] -> Result<Int, ShippingError> ! pure
  reject ShippingError.UnsupportedRegion when not served
  reject ShippingError.EmptyBasket when <= count 0
  accept
    if >= subtotal 5000
      0
      499
```

Changing `5000` to `6000` can change a bill. It cannot turn a served, nonempty
order into `Err`. If the price itself is the policy, specify the price in an
`ensures` clause or use a different model. **Unchanged rejection rules do not
mean unchanged behaviour.**

## Proposed semantics

- An opt-in alternative to `body`, only on `! pure` functions returning
  `Result<T, E>` where `E` is a nominal enum of payload-free cases. Ordinary
  `body` remains legal, including for fallible computations that discover errors
  during execution. No implicit conversion of existing programs.
- After `id? requires* ensures*`, write one or more `reject E.Case when test`
  clauses, then exactly one `accept` with one indented expression. The test is
  one inline prefix expression or one child under `when`, like `requires`.
  These words are contextual, not new globally reserved names.
- Every case of `E` must occur **exactly once**, regardless of reachability.
  Combine multiple reasons for one case with `or`. Check tests as `Bool` in
  the `requires` environment, with the same contract whitelist. In particular,
  no call to a user helper whose edited body could silently change the rule.
  `accept` is checked against **`T`**, not `Result<T, E>`. All expressions are
  statically checked even if a previous test is the literal `true`.
- After successful preconditions, evaluate tests once in source order. First
  true wins; skip later tests and the success expression. If none matches,
  evaluate the success expression once. Run ordinary `ensures` on the wrapped
  result, including `Err`. No matching, copying or second run of the tests in
  the postcondition. Preserve ordinary terminal failures and shared budgets.
- Lower directly to `cond` with `case test` → `Err E.Case` and final `else` →
  `Ok <expression>`. Charge as that expansion, not as a helper call. Retain the
  original clauses for diagnostics and inspection; map synthetic constructors
  to the corresponding clause. The Node facade and caller exhaustiveness rules
  are unchanged.

For fixed validated inputs, unchanged rules and the same execution profile,
**any two normally returning implementations select the same outer result tag
and, on rejection, the same error case.** This follows from ordered evaluation
of the same parameter-only tests before either success expression can run.
Enumeration coverage is not logical completeness: `when false` can hide a
case, two rules can overlap, and a bad calculation can still fail a contract,
exhaust fuel or compute the wrong `T`. No claim of termination or proof of
business intent.

## What a reviewer gets

Use the [revision-bound editing protocol](../spec.md#11-structural-editing-and-token-efficiency)
with one new target, the expression under `accept`. A calculation edit sees
`expectedType: Transfer`, the parameters, exact ordered rules and contracts.
It cannot rewrite the rules, examples or signature. Recheck the **reparsed
candidate** and compare the interface fingerprint, not just the edited byte
range. Include the decision form, ordered resolved case identities and
canonical test trees in the versioned interface descriptor. Exclude the
success expression. Switching back to `body` is an interface change too.

A rule change requires an explicit interface diff and affected callers. For
pure functions with comparable schemas, also run the old and new versions on
**the same named, finite set of synthetic inputs** under identical profiles,
with fresh budgets. Example review for swapping the final two rules:

```text
transfer   INTERFACE CHANGE   precedence only
  before   SameAccount > InsufficientFunds
  after    InsufficientFunds > SameAccount
  sample   60 input tuples, 4 changed rejections, 0 changed successes
  witness  A:0 -> A:0, amount 1
           Err SameAccount -> Err InsufficientFunds
```

Compare full typed values, not just tags. Distinguish changed successful
payloads, changed errors, flips between success and error, and terminal
failures. Never count a failure as an unchanged decision. Report missing or
incompatible samples as **not compared**. A sample is not proof; show which
rules never won. Use explicit synthetic fixtures, not captured production
arguments. The [CLI walkthrough](review.md) describes the implemented subset
and its JSON output. The display above illustrates the result, not literal CLI text.

## Reproduce the experiment

From the repository root with dependencies installed and the Stage 2 sources:

```sh
node_modules/.bin/tsc -p design
node --test .tmp/decisions/design/decisions.test.js
```

[The experiment](decisions.test.ts) reads the banking example and the first
block above. It checks the [standalone fixture](../examples/banking.slop)
against the documented form and executes both native versions as generated
JavaScript. [Workflow tests](../test/decisions.test.ts) exercise the editor,
including the precedence change and stale approvals.
The sample uses balances `{-1, 0, 2}` and amounts `{-1, 0, 1, 2, 3}`. Each
source is paired with itself or one of three balances on a different account:
`3 × (1 + 3) × 5 = 60`. The tests compare against the original tutorial and
include a deliberately broken implementation.

## Decision to make before adoption

The cheaper alternative is to recognise a conventional `cond` with `Err` arms
and protect it in tooling. Try that as the control: give both versions the same
review UI, examples and hidden inputs. Ask maintainers to change only the
calculation, intentionally reorder overlapping errors, and add an error case.
Compare missed policy changes, correct results and review time, including the
cost of annotating existing code. Also compare a TypeScript implementation
with a typed ordered rule table, not just an unstructured `if` chain.

Keep the syntax only if the explicit payload type and enforced boundary buy
something beyond the tooling. If most decisions need computed error payloads,
shared helpers or I/O, keep those as ordinary functions rather than growing a
second general-purpose language inside `reject`.
