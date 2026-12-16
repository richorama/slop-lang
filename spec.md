# Graft: a typed, layout-first Lisp for agent-maintained Node software

Status: proposed design, draft 0.3. No Graft compiler or runtime exists.
Date: 2026-12-16. Graft is a working name, not a checked product name.
Graft is the new name for the indentation-led Lisp formerly called Accord.
Companion: [Learn Graft in Y Minutes](learn.md).
Implementation entry point: [coding agent handover](HANDOVER.md).

## 1. The proposition

Graft combines a layout-first Lisp, static types, checked contracts and
explicit effects. It compiles to JavaScript and uses Node through typed adapters.
Its agent interface makes changes structural, revision-bound and reviewable.

The goal is fewer tokens and less human effort per correct change, not the
shortest source file. None of those benefits has been measured yet.

Borrow Lisp's regular structure, TypeScript's incremental adoption route,
ML-style data modelling and effect-system ideas. Do not promise JavaScript
compatibility, arbitrary npm safety or automatic proofs.

The useful distinction is:

| Layer | Responsibility |
| --- | --- |
| Graft core | Types, immutable values, contracts and effect checking |
| Compiler/runtime | Preserve those semantics in generated JavaScript |
| Adapter boundary | Validate foreign data and make trust explicit |
| Host | Supply capabilities, choose trusted code and enforce isolation |
| Agent tools | Expose focused context, structured changes and evidence |

MUST and MUST NOT describe requirements on a future implementation, not
features already available. This is a draft design, not a finished formal
grammar or a soundness proof.

## 2. The preferred source syntax: layout Lisp

```graft
module arithmetic
export double

defn double [value: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000001"
  ensures (= result (* value 2))
  body
    * value 2

example "double"
  = (double 21) 42
```

Core choices:

- Indentation-led source read into ordinary Lisp expression trees.
- Prefix calls, lexical scope and expression-oriented evaluation.
- Immutable records, vectors and tagged unions; pure lexical closures.
- Explicit function parameter/result types, inferred local types.
- Nominal user types and exhaustive pattern matching.
- Explicit effects and non-forgeable host capability handles.
- Runtime preconditions/postconditions; business errors are values.
- No implicit conversions, null, JavaScript escape hatch or hidden startup code.

No user macros, reader extensions, runtime `eval`, mutation, inheritance or
general reflection in the first version. Source has a uniform tree
representation, but that does not require allowing programs to execute
arbitrary trees. Hygienic, typed macros are a possible later feature, not a
prerequisite. An unrestricted macro ecosystem could undo local reasoning.

## 3. Reader, modules and identity

Source is UTF-8 in `.graft` files. Significant indentation is the primary
structuring syntax; `(` and `)` remain available for explicit inline grouping
and data forms. A canonical formatter emits layout style. `;` starts a
line comment. Indentation uses spaces, never tabs; each block increases by
exactly two spaces. Blank lines and comments do not affect block structure.
Unexpected indentation, dedentation or mixed tabs/spaces is an error.
Strings use JSON escapes and contain Unicode scalar values; unpaired
surrogates are rejected. There are no reader-time side effects.

Atoms include strings, decimal integers, `true`, `false`, `unit`, symbols and
keywords such as `:balance`. Keywords name fields; they are not dynamic lookup
functions or general runtime values in the initial subset. Types use readable
generic notation such as `Vec<Int>`; the reader translates this to the same
type tree used by compiler and tooling.

In an ordinary expression, a lone atom without children is a value or name.
Otherwise the first item is the operator or callee and the following items
are its inline operands. More-indented forms are appended as additional
operands, in order. Parentheses explicitly group a prefix form, including
zero-argument calls such as `(opening-account)`. Parenthesized forms and
bracketed vectors may wrap across lines; internal indentation does not open
layout blocks. Vector commas are optional; typed parameter lists use
comma-separated `name: Type` entries. Infix operators are not part of the language.

Special forms define the meaning of their child blocks. For example, `defn`
accepts metadata/contract clauses and one final `body` form; `body` contains
exactly one expression. `let` binds its header declaration and evaluates its
indented body. `if` takes a condition and two branch forms. `match` takes a
subject followed by case-pattern forms. `fn` takes typed parameters, a result
type and one body expression. These rules make indentation a reader for a
single expression tree, not whitespace-dependent evaluation.

The canonical layout reader also exposes a lossless syntax tree with source
spans. Tools may serialise that tree as parenthesized S-expressions for
inspection or interchange; that notation is not a second source dialect.
Quoted syntax, if introduced later, will be inert data. Macro expansion and
evaluation of source trees are not part of the first version.

User names are case-sensitive ASCII, start with a letter, and continue with
letters, digits, `_` or `-`. Dotted names are qualified names. Built-in operators
and expression special-form names cannot be rebound; `_` is a wildcard and
`result` cannot be bound. Metadata such as `id` is contextual, not a reserved
record field name. `else` is reserved within `cond`.
Each file begins with one `module name` declaration. One module maps to one
file in `graft.json`.

`use banking [Account transfer]` imports explicit exported names.
`export Account transfer` marks declarations public. Import cycles, wildcard
imports, public signatures exposing private types and top-level executable
expressions are rejected. Fields/cases have their owner's visibility.

An `id "UUID"` metadata clause belongs to a declaration; exported functions,
records, enums and adapter interfaces MUST have one. IDs are package-unique,
survive renames/moves and are not source offsets or content hashes. Duplicate
IDs are errors. Private declarations may have IDs for structural editing.
Fields, cases and adapter operations use names within their owner in 0.3.
Identity is neither proof of trust nor evidence that a signature is unchanged.

## 4. Types and immutable data

Fenced `tree` examples in this specification show the reader's parenthesized
syntax-tree representation for compactness. They are not Graft source to
paste into `.graft` files; fenced `graft` examples and the companion walkthrough
show the user-facing source syntax.

| Type | Meaning and Node representation |
| --- | --- |
| `Int` | Arbitrary-precision integer, compiled to `bigint` |
| `Bool`, `String` | Boolean and Unicode string values |
| `Unit` | Single value `unit`; explicit host encoding |
| `Vec<T>` | Immutable homogeneous vector |
| `Option<T>` | `Some value` or `None` |
| `Result<T, E>` | `Ok value` or `Err error` |
| `Fn<[T, ...], R>` | Pure function value |
| `Cap<adapter>` | Opaque host handle for one adapter interface |
| User record/enum | Nominal immutable value, not a live JavaScript object |

```graft
record Money
  pence: Int

enum LookupError
  Missing
  InvalidKey String

defn price [] -> Money ! pure
  body
    Money :pence 250
```

Records require exactly their declared fields. `field price :pence` projects
a statically known field; there is no missing-field fallback. `with price
:pence 300` constructs a new value of the same record type, replacing named
fields once each. Neither operation invokes a getter.

Vectors use `[1, 2, 3]`; an empty vector needs an expected element type.
`length items` returns `Int`; `at items index` returns `Option<T>`, including
`None` for negative/out-of-bounds indices. No unchecked indexing.
`map` and `fold` are built-ins accepting pure function values. Their type schemes
are `Vec<T>, Fn<[T], U> -> Vec<U>` and
`Fn<[A, T], A>, A, Vec<T> -> A`, respectively; `fold` visits left to right.

Equality is structural for data whose elements support equality. Functions and
capabilities do not support equality. Capabilities cannot be stored in data,
returned or captured by closures. User generics and recursive user types are
deferred. There is no `Any`, unchecked cast or subtyping in the core.

A record called `Money` does not enforce positivity or currency automatically.
Refinement types, universal record invariants and floating point are deferred.
This limits numeric npm integration initially; adapters must not silently
convert between `bigint` and JavaScript `number`.

## 5. Functions and evaluation

The main declaration shape is:

```text
defn name [parameter: Type, ...] -> ReturnType ! pure-or-effects
  id "UUID"                 ; required for public declarations
  requires predicate        ; zero or more
  ensures predicate         ; zero or more
  body
    body-expression
```

`! pure` is explicit purity; `! [operation ...]` declares effects. The metadata
and contract lines are optional except that an exported declaration needs an
ID. The body marker is mandatory. This is schematic grammar; `...` is not
source syntax. A function header (name, parameters, return type and effect set)
is one logical line. Its indented declaration clauses do not become call
arguments; `body` marks the single implementation expression.

The layout forms are defined by these block rules:

- `module name` and `export name ...` have no child forms.
- `record Name` takes field declarations `field: Type`; `enum Name` takes
  case declarations `Case` or `Case PayloadType`. Both accept `id "UUID"`.
- `defadapter Name` takes `operation name [parameter: Type, ...] -> Payload`
  declarations and optional `id "UUID"` metadata.
- `defn` accepts its typed header, metadata and contract clauses, then exactly
  one `body` form containing exactly one expression. Each contract predicate
  is an inline expression or a single indented expression. `fn` takes typed
  parameters, a result type, `! pure` and exactly one indented body expression.
- `let name[: Type] = expression` evaluates its one indented body expression
  with that immutable binding in scope.
- `if condition` takes exactly two child expressions, then and else.
- `cond` takes `case predicate` and `else` clauses, each with one child
  expression; `else` is required and must be last.
- `match subject` takes `case pattern` clauses, each with one child expression.
- `example "label"` takes exactly one Bool expression.
- An ordinary application line takes prefix operands on that line; each deeper
  form supplies another operand, in order. Parentheses group inline expressions.

Unexpected or duplicate clauses are errors. These rules are part of the
language, not informal pretty-printing advice. Other core forms in
reader-tree notation are:

```tree
(let [(amount 12) (doubled (* amount 2))]
  (+ doubled 1))

(if (> 3 2) "yes" "no")

(match (Some 4)
  [(Some value) (+ value 1)]
  [None 0])

(lambda [(value Int)] Int
  (* value 2))
```

Arguments and vector/record elements evaluate left to right in written order.
`let` bindings are sequential and immutable. Duplicate/shadowing binders in
overlapping scopes are rejected. `if` evaluates only its selected branch;
both branches must have the same type.

`cond` is a built-in conditional form, not a user macro. Tests are Bools,
evaluated in order until one succeeds; only that value is evaluated. A final
`else` is mandatory and all value types must agree. It lowers to nested `if`
expressions while retaining source locations.

`match subject`, followed by indented `case pattern` forms, evaluates its
subject once and requires exhaustive, reachable arms. Each case has exactly
one indented result expression.
Patterns are binders, `_`, qualified enum cases and constructor patterns.
Zero-payload cases are values, e.g. `LookupError.Missing`. Built-in `Some`,
`None`, `Ok` and `Err` have types inferred from context. Constructor patterns
may nest; pattern variables cannot repeat within an arm.

`+` and `*` take two `Int`s; `-` takes one or two. Ordering takes two `Int`s.
`=` and `!=` take two equal-typed, equality-supporting values. `not` takes one
Bool; `and`/`or` take at least two Bools and short-circuit left to right.
There is no implicit truthiness or division in the first subset.

Named pure functions and lambdas can be pure function values. Lambdas capture
immutable non-capability values, including pure functions, and cannot perform
effects. Effectful higher-order values,
effect polymorphism, user recursion schemes and npm callbacks are deferred.
Named functions may recurse; purity does not establish termination.

## 6. Contracts, errors and evidence

`requires` predicates run before the body, in source order. `ensures` predicates
run after every normal return, including `Err`, and can refer to `result`.
Parameters are immutable, so there is no `old(...)` operator.

Contract predicates are Bool expressions restricted to literals, parameter/
result references, `let`, `if`, `cond`, `match`, constructors, field access/update
and the total arithmetic/Boolean/vector primitives above. They cannot call user
functions, invoke closures, use `map`/`fold`, access capabilities or recurse.
Their evaluation can still exhaust host resources.

All contracts remain enabled in the initial runtime. A violation stops the
invocation as a contract failure, not a catchable business `Err`.
Invalid external input should ordinarily produce a declared `Result`; a
precondition describes a caller obligation, not a user-facing error message.

Contract checking does not undo effects. A postcondition failure after a
request leaves that request's outcome unchanged. There is no `atomic` keyword.
An immutable transfer model is not a database transaction.

`example "label"` followed by one indented expression is a package-unique,
pure Bool assertion.
False, contract failure, foreign-boundary failure and host resource failure
are distinct outcomes; foreign-boundary fixtures belong in host integration
tests because examples cannot invoke adapters.

Evidence must distinguish static checking, concrete example success, generated
test coverage, runtime contract success and checks not run. Draft 0.3 has no
theorem prover and MUST NOT report "proved for all inputs". A bad specification
can pass every check.

## 7. Effects and capabilities

Every function's declared effect set must contain all direct and transitive
callee effects, including calls on branches not taken at runtime. Declarations
are checked conservatively; unused effects are reported.

A pure function has no capability parameters/captures and cannot invoke
effects transitively. A foreign call is always effectful, even if its package
advertises itself as a pure formatter.

An adapter interface introduces operation labels and a capability type.
Effect labels resolve to the interface's identity plus operation name, not to
the spelling of a local handle variable.

```graft
module adapters
export slugs

defadapter slugs
  id "018f0000-0000-7000-8000-000000000006"
  operation make [text: String] -> String
```

The compiler gives `slugs.make` the effective signature:

```text
handle: Cap<slugs>, text: String
-> Result<String, ForeignError>
effects: slugs.make
```

The declared `String` is the successful foreign payload. The runtime supplies
the outer `Result`. Payloads can themselves contain business results, with
the nesting kept explicit rather than flattening unlike failure categories.
Adapter signatures accept only transferable data types, never capabilities,
function values, promises or arbitrary JavaScript objects.

Source cannot construct a capability or obtain one from environment variables.
The host may supply reusable handles to effectful entry points. A handle
selects an adapter implementation and host policy; it is not a package import
or a permission requested simply by writing `! [slugs.make]`.

## 8. npm interoperability: useful, explicit, not magically safe

An interface is implemented by a small reviewed ES module. For example:

```javascript
import slugify from "slugify";

export async function make(text) {
  return slugify(text, { lower: true, strict: true });
}
```

This is an illustrative wrapper, not an installed or validated dependency.
Its `package.json` must pin an exact version, with the full graph in the lockfile.
Generated TypeScript declarations may seed an interface draft; they cannot
establish runtime types, purity, capability restrictions or contract truth.

The adapter runtime MUST:

1. Validate and copy Graft inputs into the declared host-data encoding.
2. Invoke only the registered operation on the supplied host handle.
3. Await its completion and validate/copy its result back into immutable data.
4. Report rejection or malformed output without inventing a valid value.

`ForeignError` initially has `Unavailable`, `Rejected`, `InvalidOutput` and
`OutcomeUnknown` cases. Import/registration failure before calling an operation
is `Unavailable`; a throw/rejection is `Rejected`; bad returned data is
`InvalidOutput`. These labels do not imply that no external effects happened.
`OutcomeUnknown` covers a supervised worker/transport failure after dispatch
when completion cannot be established.

Contract failures and host exhaustion remain separate from this Result.
Raw exception messages, input values and secrets are not diagnostics by default.
No automatic retries: repetition could duplicate an external action.

The first profile is **trusted-node**. npm packages, transitive dependencies,
adapter implementations and module initialisers are trusted code. They can
have ambient Node authority and can invalidate runtime assumptions if malicious.
An effect label states a checked boundary call, not the complete behaviour
of arbitrary JavaScript inside it.

Neither a typed wrapper, Node worker thread nor Node's `vm` module is a security
sandbox. A later **isolated-worker** profile needs OS-enforced resource and
network/filesystem restrictions plus a narrow broker. Process separation alone
is insufficient. The first release MUST NOT claim that profile is implemented.

Interfaces can be checked without importing implementations. `check`, `inspect`,
formatting and pure examples MUST NOT execute npm module initialisers.
The host loads trusted implementations only during explicit host bootstrap,
after authorisation; import itself may perform effects. Generated modules
reference interface identities, never statically import adapter implementations.
Dependency installation is a separate approval step, with install scripts
disabled by default.
Native addons and packages requiring callbacks are outside the first adapter set.

## 9. Node backend and JavaScript consumers

Build the compiler/tools in TypeScript. Lower checked source to a typed core IR,
then generate ES modules with a small contract/immutable-value runtime and
source maps back to `.graft` expressions.

Pure calls remain synchronous internally. Effectful functions lower to async
JavaScript and their calls await sequentially; Graft source does not manipulate
Promises. Start with sequential asynchronous operations, not user concurrency.
Effectful functions cannot be passed to pure higher-order operations.

Generated JavaScript is an implementation artifact, not editable Graft source.
Changing it voids Graft's checking claims. Type/effect safety is conditional on
the compiler, runtime and trusted adapters preserving the stated semantics.
Node is a deployment target, not a proof or a sandbox.

Public functions receive generated TypeScript declarations (`.d.mts` for
`.mjs`) and a `graft` facade object whose property names preserve Graft names,
including hyphens.
Every facade call returns a Promise, even for an internally pure function.
Inputs are validated/copied and results are copied out. Host misuse, contract
failure and resource failure reject the invocation; ordinary `Result` values
remain successful Promise resolutions.
The initial Node build rejects public function signatures containing function
values, including inside data. Facade inputs/outputs must be transferable data,
apart from direct capability parameters supplied by host bootstrap. Pure
higher-order functions remain available within Graft and as built-ins.

```javascript
import { graft } from "./generated/banking.mjs";

const result = await graft.transfer(
  { id: "A", pence: 1000n },
  { id: "B", pence: 250n },
  300n
);
```

The walkthrough defines this transfer. Host records are data-transfer objects;
the expected parameter schema determines their internal nominal type. Schema
validation cannot establish their real-world meaning. Host interfaces do not
confer Graft's stronger internal nominal/effect guarantees on TypeScript.
Effectful facade calls additionally require genuine host-provided handles.

In-process data encoding uses `bigint` for `Int`, dense arrays for vectors,
plain data records, `{tag: "Ok", value: ...}` / `{tag: "Err", error: ...}` for
Result, and explicit tags for other enums, Option and Unit. Exact generated
schemas govern each boundary; getters and live host objects are not data.
Same-process validation is not protection against hostile proxies or native code.

A future Python worker uses a versioned message protocol, decimal-string
integer tags and schema-checked data, never pickle or live Python objects.
Ordinary JSON numbers cannot preserve all Int values. Python support follows
the first npm adapter; it is not a second embedded runtime in the MVP.

## 10. Limits, cancellation and reproducibility

Arbitrary precision and purity do not imply bounded cost. Configure evaluation
fuel at function entries and collection iterations. Run invocations in
supervised processes when wall-time or memory termination is required.
Instrumentation is cooperative accounting, not an OS resource boundary.

A rejected timeout Promise does not stop JavaScript work. An enforced deadline
must terminate its execution context; external effects may continue regardless.
The supervising host reports resource failure and uncertainty about dispatched
effects. Surviving callers receive `OutcomeUnknown` only where the adapter
worker protocol can actually report it. Do not pretend every host crash returns
a language value.

Record source revision, compiler/runtime versions, Node version, options,
adapter implementations and exact dependency graph with each build.
Trace/replay adapters must check operation order, argument values and schema
versions. Traces require opt-in/redaction; replay is test evidence, not proof
that a remote action can safely be repeated.

## 11. Structural editing and token efficiency

Readable `.graft` files remain authoritative. The reader tree is shared with the
formatter, compiler and structural editor; types/contracts are not maintained
in a second, potentially divergent source representation.

An inspection's compact interface view includes the full signature, effects
and contracts, with revision-bound references to bodies, callers and callees.
Bodies and detailed diagnostics are fetched on demand. A summary MUST NOT
silently replace omitted obligations or masquerade as complete evidence.

Expose body replacement first, then expression replacement using tool-issued
node handles bound to a source revision, owning UUID and subtree digest.
Replacing an expression must not edit a contract, signature or effect clause.
Overlapping replacements and ambiguous/stale handles are rejected.
Short session aliases can replace repeated UUIDs in tool exchanges; aliases
must resolve within an explicit session/revision scope and are not new identity.

Each patch supplies an exact base revision. Under a cooperating-editor lock:
resolve targets, build a candidate, type/effect-check the whole package, run
pure examples, recheck the base and publish atomically. Failed checks write
nothing. Begin with single-file atomic replacement; reject multi-file patches
until real multi-file publication semantics exist. Non-cooperating writers
are outside that concurrency guarantee. Passing examples is not proof.

Revision hashing covers the manifest, listed source/interface/adapter files,
package manifest and lockfile, compiler options and toolchain lock; generated
outputs are excluded. For the listed inputs, sort normalised package-relative
UTF-8 paths by byte order and hash the concatenation of each path-byte length,
path bytes, content-byte length and raw content bytes with SHA-256. Lengths
are unsigned 64-bit big-endian integers. Duplicate paths, escapes and symlinked
input paths are rejected. The compiler build identity is separately recorded
with evidence. This revision is not a digest of ambient runtime state.

JSON is the initial versioned tool transport. S-expressions may be a compact
rendering of the same schema; benchmark before adding another encoding.
Diagnostics need stable codes, source spans, owner ID and retrievable evidence
metadata. They must distinguish not-run/unknown from pass and never leak inputs
by default. Proposed commands, not installed software:

```sh
graft check --json
graft inspect --symbol <uuid> --view interface --json
graft test --json
graft patch --input change.json --json
graft build --target node
```

Measure whole-task input/output tokens, retries and failures per validated
successful change, alongside cached/uncached cost, latency and human review.
Include the cost of explaining this unfamiliar language. Compare identical
tasks against TypeScript with good validation/testing tools and a Lisp baseline.
Hold correctness standards constant and use hidden tests. Fewer characters,
more parentheses or fewer tool calls alone do not establish efficiency.

## 12. Package shape and bootstrap plan

The following is an illustrative `graft.json`; no files/packages are installed:

```json
{
  "language": "0.3",
  "modules": {
    "banking": "src/banking.graft",
    "adapters": "adapters/slugs.graft",
    "articles": "src/articles.graft"
  },
  "entry": "articles.make-slug",
  "adapters": {
    "adapters.slugs": {
      "implementation": "adapters/slugs.mjs",
      "profile": "trusted-node"
    }
  }
}
```

Adapter implementation selection is declared here, but actual grants are host
policy outside untrusted source. `package.json`/lockfile manage npm dependencies;
a toolchain lock must pin the compiler, Node target and build options.
Specify final manifest schemas and exit codes before implementing the CLI.

Build in bounded stages; the [handover](HANDOVER.md) defines the first milestone:

1. Single-file reader/checker, pure scalar functions and checked contracts,
   emitted ES modules with source maps, and a validated JS/TS facade.
2. Records, variants, pure closures/vectors and executable examples.
3. One trusted npm adapter, sequential async lowering and boundary tests.
4. Formatter, focused inspections, evidence records and revision-bound
   single-file patches.
5. Evaluate against existing tooling before macros, Python or isolation work.

Acceptance fixtures include wrong-type/nominal-type errors, non-exhaustive
matches, unbound names, duplicate IDs, unsafe indexing rejection, closure
capability capture rejection, direct/transitive missing effects, runtime
contract failures, BigInt round-trips beyond JavaScript's safe-number range,
malformed adapter outputs, package import side effects absent during checking,
stale patches, failed-example rollback and accurate source-mapped diagnostics.
Also test that postcondition failure does not roll back an already observed
foreign action, and that deadline termination does not claim remote cancellation.

Deferred: user macros/generics/recursive data, effect polymorphism, floats,
arbitrary npm callbacks/native addons, Python workers, isolated execution,
static proofs, multi-file semantic merge and distributed transactions.

The design earns a new language only if it beats a well-tooled TypeScript or
existing typed Lisp baseline. Lisp syntax makes structural work simpler;
contracts make obligations visible. Neither makes a mistaken requirement true.
