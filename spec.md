# slop-lang: a typed, layout-first Lisp for agent-maintained Node software

Status: draft 0.5. The TypeScript compiler and standalone runtime implement a subset.
Date: 2026-12-16. slop-lang is a working name, not a checked product name.
Companion: [Learn slop-lang in Y Minutes](learn.md).
Implementation: [README](README.md).
Preview extensions (not part of 0.5): [decision interfaces](design/decisions.md),
[dotted fields and change contracts](design/changes.md).

## 1. The proposition

slop-lang combines a layout-first Lisp, static types, checked contracts and
explicit effects. It compiles to JavaScript and uses Node through typed adapters.
Its agent interface makes changes structural, revision-bound and reviewable.

The goal is fewer tokens and less human effort per correct change, not the
shortest source file. None of those benefits has been measured yet.

Optimise for a small language in which an agent can discover an obligation,
make a local change and obtain useful counterexamples. Do not optimise for
generating plausible code that merely type-checks. The design priorities are,
in order: explicit failure and authority, predictable meaning, local reasoning,
JavaScript adoption, then source/token economy.

The initial language has one package model, one layout reader, one nominal
data model, pure function values and named effectful calls. There are no
overloads, implicit coercions, exceptions to catch in source, mutable references,
type classes, user-defined operators or general metaprogramming. `cond` is the
one convenience conditional: it keeps multi-way validation readable and lowers
directly to `if`. Adding a feature requires a concrete task that cannot be
expressed adequately with this subset, not just a shorter example.

Borrow Lisp's regular structure, TypeScript's incremental adoption route,
ML-style data modelling and effect-system ideas. Do not promise JavaScript
compatibility, arbitrary npm safety or automatic proofs.

The useful distinction is:

| Layer | Responsibility |
| --- | --- |
| slop-lang core | Types, immutable values, contracts and effect checking |
| Compiler/runtime | Preserve those semantics in generated JavaScript |
| Adapter boundary | Validate foreign data and make trust explicit |
| Host | Supply capabilities, choose trusted code and enforce isolation |
| Agent tools | Expose focused context, structured changes and evidence |

MUST and MUST NOT describe requirements on a future implementation, not
features already available. This is a draft design, not a finished formal
grammar or a soundness proof.

The intended safety claim is conditional: for checked slop-lang running on a
correct compiler/runtime with trusted host code, evaluation produces a value
of its declared type or an explicit terminal failure. Source cannot mutate
values, obtain ambient JS authority, forge a capability or read an unchecked
element. This does not establish business correctness, termination, freedom
from data disclosure through permitted effects, or safety against hostile JS.

## 2. The preferred source syntax: layout Lisp

```slop-lang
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

- Indentation-led source read into a regular expression tree.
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

Source is UTF-8 in `.slop` files. Significant indentation is the primary
structuring syntax; `(` and `)` remain available for explicit prefix
applications and constructors. A canonical formatter emits layout style. `;` starts a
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
comma-separated `name: Type` entries. Named field clauses and special forms
follow their explicit rules below, not the ordinary application rule.
Infix operators are not part of the language.

Special forms define the meaning of their child blocks. For example, `defn`
accepts metadata/contract clauses and one final `body` form; `body` contains
exactly one expression. `let` binds its header declaration and evaluates its
indented body. `if` takes a condition and two branch forms. `match` takes a
subject followed by case-pattern forms. `fn` takes typed parameters, a result
type and one body expression. These rules make indentation a reader for a
single expression tree, not whitespace-dependent evaluation.

There are three distinct representations:

1. A lossless concrete syntax tree (CST), retaining tokens, comments, explicit
   delimiters, indentation and source spans.
2. A resolved, typed core IR. Surface forms such as `cond` lower here; bindings
   have compiler identities and names are no longer looked up dynamically.
3. Generated JavaScript, which is not an authoritative source representation.

Tools and the formatter share the CST; checking and generation use the core IR
with mappings back to CST nodes. A parenthesized inspection view is a
deterministic serialization of the name-resolved surface expression tree
(retaining surface forms such as `cond`, after declaration/binder resolution
and before IR lowering), not pasteable source and not the lowered typed IR. Its
exact tags and examples are specified in section 14.
Quoted syntax, if introduced later, will be inert data. Macro expansion and
evaluation of source trees are not part of the first version.

User names are case-sensitive ASCII, start with a letter, and continue with
letters, digits, `_` or `-`. Dotted names are qualified names. Built-in operators
and expression special-form names cannot be rebound; `_` is a wildcard and
`result` cannot be bound. Metadata such as `id` is contextual, not a reserved
record field name. `else` is reserved within `cond`.
Record fields, enum cases and adapter operations use the same ASCII spelling
rules, without qualification in their declarations, and are unique within
their owner. They are not lexical binders: word-shaped reserved names are legal
there, so `body: String`, `:result` and `Error.None` are unambiguous. Reserved
names cannot be escaped to use them as lexical binders.
Distinct scopes of separate match
arms may reuse a binder, but a binder MUST NOT hide a visible declaration,
import, parameter or enclosing local. All declarations in a module are visible
when checking its function bodies, contracts and `example` assertions
(parameters are visible only in their own function's body and contracts);
declaration order does not affect name resolution.

Each file begins with one `module name` declaration, followed by imports,
exports and declarations (`record`, `enum`, `defadapter`, `defn`, `example`,
which may appear in any order). Repeated `use` and `export` declarations
are allowed, but duplicate imported/exported names are errors. Names share one
declaration namespace; a record's single declaration supplies its type and
constructor in their respective contexts. One module maps to one file in
`slop.json`. With a single file, its `module` declaration supplies this mapping.

`use banking [Account transfer]` imports explicit exported names.
`export Account transfer` marks declarations public. Import cycles, wildcard
imports, public signatures exposing private types and top-level executable
expressions are rejected. Fields/cases have their owner's visibility. If a
module receives a value of an exported record type (for example from an
imported function), `field` and `with` are permitted on it even without
explicitly importing that record's name; constructing the record or naming its
type in an annotation or signature still requires `use`.
Exports name local declarations, not imported names; re-exports are deferred.
Imports bind the listed names unqualified; expression qualification selects
enum cases or adapter operations of a visible owner, not an implicit module
import. Module names themselves may be dotted. Import aliases and external
slop-lang packages are deferred; this first local-package profile requires
non-colliding imported names.

An `id "UUID"` metadata clause belongs to a declaration; exported functions,
records, enums and adapter interfaces MUST have one. IDs are package-unique,
survive renames/moves and are not source offsets or content hashes. Duplicate
IDs are errors. Private declarations may have IDs for structural editing.
Fields, cases and adapter operations use names within their owner in 0.5.
Identity is neither proof of trust nor evidence that a signature is unchanged.
Exported function signatures may mention only built-ins and accessible exported
types/interfaces. Removing/renaming a field, case or operation is an interface
change even if its owner's UUID remains unchanged. Reusing an old ID for a
different declaration is not a compatibility mechanism.

An ID is identity, not a version or compatibility promise. The interface
fingerprint defined in section 11 is an exact-change detector: equality means
the recorded public signatures, contracts and schemas are identical under that
canonical encoding; inequality makes no automatic claim about whether a change
is backward compatible. Consumers must re-check and rebuild against the new
descriptor after any fingerprint change. A body-only edit may keep the
fingerprint, but changes the package revision and invalidates build/test
evidence. The initial local-package tool does not classify semver-compatible
changes or permit stale generated modules to link against a changed schema.
External package compatibility policy is deferred.

## 4. Types and immutable data

Fenced `sexp-view` examples show canonical expression structure for compactness.
They are not slop-lang source to paste into `.slop` files; fenced `slop-lang` examples
and the companion walkthrough show the user-facing source syntax.
Some examples are declaration/expression fragments; complete module examples
begin with `module`.

| Type | Meaning and Node representation |
| --- | --- |
| `Int` | Arbitrary-precision integer, compiled to `bigint` |
| `Bool`, `String` | Boolean and Unicode string values |
| `Unit` | Single value `unit`; explicit host encoding |
| `Vec<T>` | Immutable homogeneous vector |
| `Option<T>` | `Some value` or `None` |
| `Result<T, E>` | `Ok value` or `Err error` |
| `ForeignError` | Built-in enum: `ForeignError.Rejected` or `ForeignError.InvalidOutput` |
| `Fn<[T, ...], R>` | Pure function value |
| `Cap<adapter>` | Opaque host handle for one adapter interface |
| User record/enum | Nominal immutable value, not a live JavaScript object |

Type grammar is closed: the names above, `Vec<T>`, `Option<T>`, `Result<T, E>`,
`Fn<[T, ...], R>`, `Cap<adapter>` and declared user type names. Type argument
counts are exact. No aliases, user type parameters, recursive type definitions
(including cycles through vectors/functions) or structural subtyping.
`Fn` parameter/result types cannot contain `Cap`. A `Cap` is legal only as a
direct parameter type of a named effectful function; no other type constructor,
record field, enum payload or result type can contain one.
For each adapter interface mentioned by a function's declared effect set, that
function MUST declare at least one `Cap<interface>` parameter. A function may
declare multiple `Cap<interface>` parameters for the same interface (for
example, source and destination stores) because callers pass capability handles
explicitly at each call site. A capability parameter whose interface contributes
no declared effect is an error, and an unused capability parameter warns like
any other unused parameter.

```slop-lang
record Money
  pence: Int

enum LookupError
  Missing
  InvalidKey String

defn price [] -> Money ! pure
  body
    Money :pence 250
```

Records require exactly their declared fields. `field (price) :pence` projects
a statically known field; there is no missing-field fallback. `with (price)
:pence 300` constructs a new value of the same record type, replacing named
fields once each. Neither operation invokes a getter.
Fields can be supplied in any written order, which determines evaluation order.
Construction rejects duplicate, unknown and missing fields statically; `with`
rejects duplicate/unknown replacements and inherits every other field. Records and enums
must each have at least one field/case; an enum case has zero or one payload
(use a record for several fields). Record constructors and payload enum
constructors are not first-class functions. Zero-payload enum cases are values.
All constructors are statically resolved; there is no dynamic constructor lookup.
Record construction and `with` accept either inline `:field value` pairs or
indented field clauses, not a mixture. Each inline value is an atom, vector or
parenthesized application. A field clause is `:field expression`, or `:field`
with exactly one child expression for a block value. These are syntax nodes,
not calls to keywords; an ordinary function cannot receive named arguments.
The CST retains each clause and its written position; the reader-tree view
shows each field initializer as `(:field expression)` regardless of spelling.
`with` evaluates its target first, then replacement values in written order.
It requires at least one replacement. `field` takes exactly a target expression
and one keyword, with no child forms.

Vectors use `[1, 2, 3]`; an empty vector needs an expected element type.
`length items` returns `Int`; `at items index` returns `Option<T>`, including
`None` for negative/out-of-bounds indices. No unchecked indexing.
`vec-push items item` returns a new `Vec<T>` with `item` appended, and
`vec-concat left right` returns a new `Vec<T>` joining both vectors in order;
both enforce the configured vector length limit without mutating their inputs.
`vec-slice xs first next` has scheme `Vec<T>, Int, Int -> Vec<T>`. It copies
indices in the half-open range `[first, next)`, intersected with valid indices.
Negative bounds do not count from the end; reversed bounds give `[]`.
`vec-flatten chunks` has scheme `Vec<Vec<T>> -> Vec<T>`. It joins exactly one
level, preserving order and duplicates: `vec-flatten [[1], [], [2, 2]]` gives
`[1, 2, 2]`. Empty input gives `[]`. Neither operation mutates its inputs.
`map` and `fold` are built-ins accepting pure function values. Their type schemes
are `Vec<T>, Fn<[T], U> -> Vec<U>` and
`Fn<[A, T], A>, A, Vec<T> -> A`, respectively; `fold` visits left to right.
`vec-scan` has scheme `Fn<[A, T], A>, A, Vec<T> -> Vec<A>`. It applies the
same left-to-right step as `fold`, emitting each updated accumulator but
not the initial value. The result has exactly the input length, so an empty
input yields `[]`. For example, with integer addition `add`, `vec-scan add
10 [3, -2]` yields `[13, 11]`.
`filter` has scheme `Vec<T>, Fn<[T], Bool> -> Vec<T>`; `filter-map` has
`Vec<T>, Fn<[T], Option<U>> -> Vec<U>`. Each invokes its pure callback once
per element, left to right, until failure or completion. The former retains
items with true predicates; the latter retains only `Some` payloads. Both
preserve order and duplicates and return an empty vector for an empty input.

Equality is structural for data whose elements support equality. Functions and
capabilities do not support equality. Capabilities cannot be stored in data,
returned or captured by closures. User generics and recursive user types are
deferred. There is no `Any`, unchecked cast or subtyping in the core.

Record/enum identity is its package-unique declaration UUID (or private
compiler identity), not its fields. A pure named function used as a value has
its declared `Fn` type; function calls have exact arity, without partial
application, default arguments, rest arguments or implicit currying.
There is no sequencing form or implicit discard. An unused local binding is
an error; an unused parameter is a warning. A match with a catch-all can
explicitly discard a value, including a foreign result. This is not a linear
type system or a guarantee that every business error is meaningfully handled.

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

`! pure` is explicit purity; `! [operation ...]` declares a nonempty effect set
of distinct visible adapter-operation labels. `! []` is an error, not another
spelling of purity. Unknown/duplicate labels are errors. The metadata
and contract lines are optional except that an exported declaration needs an
ID. The body marker is mandatory. This is schematic grammar; `...` is not
source syntax. A function header (name, parameters, return type and effect set)
is one physical line. Its indented declaration clauses do not become call
arguments; `body` marks the single implementation expression.

The layout forms are defined by these block rules:

- `module name` and `export name ...` have no child forms.
- `use module [name ...]` has no child forms; import/effect name lists are
  whitespace-separated, not comma-separated vectors of runtime values.
- `record Name` takes field declarations `field: Type`; `enum Name` takes
  case declarations `Case` or `Case PayloadType`. Both accept `id "UUID"`.
- `defadapter Name` takes `operation name [parameter: Type, ...] -> Payload`
  declarations and optional `id "UUID"` metadata.
- `defn` accepts its typed header, metadata and contract clauses, then exactly
  one `body` form containing exactly one expression. Each contract predicate
  is an inline expression or a single indented expression. `fn` takes typed
  parameters, a result type, `! pure` and exactly one indented body expression.
- `let name[: Type] = expression` evaluates its one indented body expression
  with that immutable binding in scope. For a block-valued initializer,
  `let name[: Type] =` instead takes exactly two child expressions: initializer,
  then body. The name is in scope only in the second expression.
- `if condition` takes exactly two child expressions, then and else.
- `cond` takes one or more `case predicate` clauses followed by one final `else`
  clause, each with one child expression; `else` is required and must be last.
- `match subject` takes `case pattern` clauses, each with one child expression.
- `example "label"` takes exactly one Bool expression.
- An ordinary application line takes prefix operands on that line; each deeper
  form supplies another operand, in order. Parentheses group inline expressions.
- Record constructors and `with` take field clauses as described in section 4;
  `:field expression` is not an ordinary application.

Unexpected or duplicate clauses are errors. These rules are part of the
language, not informal pretty-printing advice. Compact inspection views of core expression structure are:

```sexp-view
(let amount (no-type) (int 12)
  (let doubled (no-type) (call (primitive *) (ref amount) (int 2))
    (call (primitive +) (ref doubled) (int 1))))

(if (call (primitive >) (int 3) (int 2))
  (string "yes")
  (string "no"))

(match (construct Some (int 4))
  (arm (p-construct Some (p-bind value))
    (call (primitive +) (ref value) (int 1)))
  (arm (p-construct None) (int 0)))

(fn ((param value Int)) Int (effects)
  (call (primitive *) (ref value) (int 2)))
```

These are inspection examples, not additional source syntax.

Arguments and vector/record elements evaluate left to right in written order.
Each `let` introduces one binding, visible only in its body, not its initializer.
Nested `let` expressions provide sequential immutable bindings.
Duplicate/shadowing binders in overlapping scopes are rejected.
`if` evaluates only its selected branch;
both branches must have the same type.

`cond` is a built-in conditional form, not a user macro. It requires at least
one `case` clause and a mandatory final `else`. Tests are Bools,
evaluated in order until one succeeds; only that value is evaluated. All value
types must agree. It lowers to nested `if` expressions while retaining source
locations.

`match subject`, followed by indented `case pattern` forms, evaluates its
subject once and requires exhaustive, reachable arms. Each case has exactly
one indented result expression.
Patterns are binders, `_`, qualified enum cases and constructor patterns.
Zero-payload cases are values, e.g. `LookupError.Missing`,
`ForeignError.Rejected` and `ForeignError.InvalidOutput`. Built-in `Some`,
`None`, `Ok` and `Err` are unqualified constructors whose types are inferred
from context. Constructor patterns may nest (using parentheses for nested
payload constructors such as `Ok (Some value)`, and bare names for nested
zero-payload cases such as `Ok None`); pattern variables cannot repeat within
an arm.
`true` and `false` are the only literal patterns. There are no guards, record
destructuring, vector patterns or numeric/string patterns. A binder or `_`
covers any value of its expected type. Exhaustiveness checks constructor
coverage recursively; a catch-all is required for an unconstrained scalar,
record, vector or function value. An arm is unreachable if previous arms
collectively cover all values it could match. Both missing and unreachable
arms are errors. A match never falls through or returns an implicit value.

An unannotated binding, constructor or empty vector must have a unique type
from its initializer, expected context or the enclosing function signature.
Inference propagates expected types into branches, fields, vector elements
and constructor payloads; it never invents a union or coerces a value. An
ambiguous expression requires an explicit `let name: Type = ...` annotation.
`let` initializers are checked before their bodies: later uses of a name do
not infer its binding's type. For example, `let items = []` is an error even
if the body would later pass `items` to a function expecting `Vec<Int>`.
`let items: Vec<Int> = []` is explicit and valid.

`+` and `*` take two `Int`s; `-` takes one or two. `div` and `rem` take two
`Int`s and return `Option<Int>`: `None` when the divisor is `0`, otherwise `Some`
with integer division/remainder truncated toward zero (satisfying
`a = (+ (* q b) r)` with `r` zero or sharing `a`'s sign). Ordering takes two
`Int`s. `=` and `!=` take two equal-typed, equality-supporting values. `not`
takes one Bool; `and`/`or` take at least two Bools and short-circuit left to
right. There is no implicit truthiness or unchecked division.
`string-length` takes one `String` and returns its Unicode scalar count as
`Int`. `string-utf8-length` takes one `String` and returns the length in bytes
of its UTF-8 encoding as `Int`, without adding a BOM (`"🌍"` has length 1
and UTF-8 length 4). `string-append` takes two Strings and returns a String. String equality
is exact scalar-sequence equality, with no Unicode normalisation. All strings
are well-formed Unicode, including those received from the host.
`string-split text separator` and `string-segments text delimiters` both take
two Strings and return `Vec<String>`. Split uses non-overlapping literal matches
left to right and preserves empty fields; an empty separator instead returns
one element per Unicode scalar. Segments treats its second argument as a set
of scalars and emits each delimiter separately, preserving maximal nonempty
runs between them. Joining these segments with `""` recovers the original
text. Segmenting empty text always yields `[]`.
`string-join parts separator` takes `Vec<String>, String` and inserts the
separator only between adjacent parts. Empty input yields `""`. `int-to-string`
returns canonical signed base-ten text (zero is `"0"`, no leading plus or zeros).
There are no implicit numeric/string conversions. `int-abs` is unary; `int-min`
and `int-max` are binary. `int-sqrt n` yields `None` for negatives and `Some r`
otherwise, where `r` is the unique nonnegative integer with r² ≤ n < (r+1)².

Named pure functions and lambdas can be pure function values. Lambdas capture
immutable non-capability values, including pure functions, and cannot perform
effects. Effectful higher-order values,
effect polymorphism, user recursion schemes and npm callbacks are deferred.
Named functions may recurse; purity does not establish termination.
Closures have exactly their declared pure `Fn` type; captured data is immutable.
An effectful named function cannot be used as a value, even if a particular
call would take a pure branch. Calling a local `Fn` is permitted in ordinary
code, but never in a contract.

### Static checking contract

The checker uses a judgment `Γ; K ⊢ e : T ! ε`: `Γ` maps ordinary lexical
binders to types and `K` maps each capability parameter binder to its
`Cap<interface>` type. Expression `e` has type `T` and may perform effects
`ε`. A capability is not an expression value: its binder is usable only in
the capability argument slot of a statically resolved named/adapter call.
Types are exact monotypes; user declarations are not polymorphic. Built-in
`map`, `filter`, `filter-map`, `fold`, `vec-scan`, `length`, `at`, `vec-push`, `vec-concat`,
`vec-flatten` and `vec-slice` schemes instantiate
fresh type variables independently at each call. No generalisation occurs for
locals. Inference is bidirectional: function
signatures, annotations and known branch/constructor types provide expected
types; otherwise an expression synthesises one. An unresolved type variable
at the end of checking is `E_TYPE`, never a dynamic value.

The normative checking rules are:

- Literals, ordinary local references and pure function references have empty
  effects. An ordinary local reference has the type assigned by its binder.
  Capability parameters are omitted from `Γ` and cannot be bound, returned or
  captured. An effectful named function is callable by name but cannot
  synthesize a function value.
- A named call checks exact arity and argument types against the declared
  signature; each capability argument must be a direct binder in `K` whose
  `Cap<interface>` type matches the callee's parameter, and the call's effect
  is the union of ordinary argument effects and the callee's entire declared
  effect set. A direct adapter operation checks the explicit capability binder
  in `K` and payload arguments and adds its single operation label.
  Function-valued calls are permitted only for pure `Fn` values and add no
  effect beyond the callee/argument expressions.
- `let` checks the initializer before extending `Γ`, then checks its body in
  the extended environment. Its result type is the body's type and its effects
  are the union of initializer/body effects. Shadowing is rejected.
- `if` requires a `Bool` condition and equal branch types; all three possible
  expression effects are included statically. `cond` requires at least one
  `case` and a final `else`, checks every predicate as `Bool`, requires equal
  value types and unions effects from all clauses. Runtime evaluates only the
  selected branch.
- `match` checks the subject and every arm against one result type. Pattern
  bindings extend only that arm's environment. Exhaustiveness/reachability
  are static requirements; all arm effects are included even when unreachable
  analysis would otherwise omit them (unreachable arms are already errors).
- Constructors and record/vector forms check exact payload/field/element types
  and preserve nominal user types. `field`/`with` require a known record type.
  Equality requires identical types satisfying `SupportsEq`: `Int`, `Bool`,
  `String`, `Unit` and `ForeignError` satisfy `SupportsEq`; `Vec`, `Option`,
  `Result`, records and enums satisfy `SupportsEq` iff all their element,
  field or payload types do; `Fn` and `Cap` never do.
- A function body must have exactly its declared return type. Its inferred
  effect set must be a subset of its declaration. Declared-but-unused effects
  warn; each declared interface requires at least one `Cap` parameter in `K`,
  and every `Cap` parameter's interface must appear in the declared effect set.
  A contract/example must have type `Bool`, empty effects and pass its stricter
  syntax whitelist.

The checker resolves all module declarations before checking bodies, so
forward calls and recursion use declared signatures. These rules describe
static acceptance, not an algorithm for proving arbitrary properties.

## 6. Contracts, errors and evidence

`requires` predicates run before the body, in source order. `ensures` predicates
run after every normal return, including `Err`, and can refer to `result`.
Parameters are immutable, so there is no `old(...)` operator.

Contract predicates are Bool expressions restricted to literals, parameter/
result references, `let`, `if`, `cond`, `match`, constructors, field access/update
and the total arithmetic/Boolean/string/vector primitives above. They cannot
call user functions, invoke closures, use `map`/`filter`/`filter-map`/`fold`/`vec-scan`, access capabilities or recurse.
Their evaluation can still exhaust host resources.
`result` is in scope only within an `ensures` predicate and cannot be bound,
including by a pattern. `requires` cannot mention it. Contracts cannot contain
`fn`, a named-function reference, or a call through a local binding; allowed
callee names are the fixed primitive/constructor whitelist, not any function
whose effect happens to be `pure`. A compile-time whitelist check precedes
execution. Each predicate must have type `Bool`.

All contracts remain enabled in the initial runtime. A violation stops the
invocation as a contract failure, not a catchable business `Err`.
Invalid external input should ordinarily produce a declared `Result`; a
precondition describes a caller obligation, not a user-facing error message.

Contract failure is terminal for the current invocation. It does not become a
`Result` and there is no source-level `try` or exception handler. Preconditions
are checked on every internal and external call, not just at the JS facade.
Postconditions run exactly once after a successful body and before a result
crosses back to its caller; they do not run after any terminal failure.
Short-circuiting has the ordinary expression semantics in contracts too.

The observable failure categories are:

| Category | Meaning | JS boundary |
| --- | --- | --- |
| Business `Err` | Declared domain outcome | Resolved tagged data |
| `ForeignError` | Declared adapter-boundary outcome | Resolved tagged data inside the operation's `Result` |
| `BoundaryFailure` | Invalid facade input/arity/capability | Rejected Promise |
| `ContractFailure` | Failed `requires` or `ensures` | Rejected Promise |
| `ResourceFailure` | Exhausted configured execution budget | Rejected Promise if the host can still report it |
| `RuntimeFailure` | Compiler/runtime invariant failed | Rejected Promise; implementation defect, not a business outcome |
| `HostInterruption` | Host stopped waiting/terminated execution out of band | Host-level rejection; completion/effects may be unknown |

Failures carry stable category/code, a source location when available, and
the owning declaration ID when present. They do not include input values or
foreign exception messages by default. Application code may inspect a rejection
in JavaScript, but cannot resume or catch a terminal failure inside slop-lang.
`HostInterruption` codes are host-defined and live outside the slop-lang diagnostic
namespace; they must state whether execution was stopped or merely stopped
being awaited.

Contract checking does not undo effects. A postcondition failure after a
request leaves that request's outcome unchanged. There is no `atomic` keyword.
An immutable transfer model is not a database transaction.

`example "label"` followed by one indented expression is a package-unique,
pure Bool assertion.
False, contract failure, foreign-boundary failure and host resource failure
are distinct outcomes; foreign-boundary fixtures belong in host integration
tests because examples cannot invoke adapters.
Examples are statically checked with the module but run only under `test`,
never under `check` or `build`. Each runs with a fresh invocation budget.
An example can call pure user functions; the stricter contract whitelist does
not apply to examples. A package check covers every declared function and
example, including unexported and uncalled code.

Evidence must distinguish static checking, concrete example success, generated
test coverage, runtime contract success and checks not run. Draft 0.5 has no
theorem prover and MUST NOT report "proved for all inputs". A bad specification
can pass every check.

## 7. Effects and capabilities

Every function's declared effect set must contain all direct and transitive
callee effects, including calls on branches not taken at runtime. Declarations
are checked conservatively; unused effects are reported.
Each named call contributes the callee's declared effect set, including unused
effects, not a smaller set inferred from its present body. This applies to
recursive calls too and makes checking local to declared interfaces. An
omitted operation is an error; an unused declared operation is a warning.
There is no inferred public effect set that can change silently when a body
changes.

The declared effect set is an upper bound and is part of the function type.
At each call, the caller's effect set must include the callee's entire declared
set, including labels the current body does not use. The caller must pass a
`Cap<I>` parameter of the required interface explicitly in each of the callee's
declared capability parameter positions. A function's `Cap<I>` parameter is
available only for calls to functions/operations on interface `I`; it cannot
be selected implicitly from ambient state. This is intentionally conservative:
shrinking a callee's declared effects can reduce callers' obligations, but
adding an effect is a visible interface change.

A pure function has no capability parameters/captures and cannot invoke
effects transitively. A foreign call is always effectful, even if its package
advertises itself as a pure formatter.

An adapter interface introduces operation labels and a capability type.
Effect labels resolve to the interface's identity plus operation name, not to
the spelling of a local handle variable.

`defadapter I` declares operation payload signatures. Its callable operation
signature is exactly `Cap<I>` followed by the declared payload parameters, and
returns `Result<Payload, ForeignError>`. The first parameter is explicit in
slop-lang calls, as in `I.operation handle argument`. An effectful `defn` must
declare at least one `Cap<I>` parameter for every distinct interface in its
effect set. Direct and transitive calls pass a matching `Cap<I>` parameter
explicitly; they do not capture or look up handles. Multiple `Cap<I>`
parameters for the same interface are permitted because every call site names
which handle it passes.

```slop-lang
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
Only named-function parameters bind capabilities. A capability name may appear
only as a direct argument in a position expecting that `Cap` type, when calling
a named function or adapter operation. It cannot be rebound with `let`,
compared, inspected, constructed, returned, placed inside a value or captured
even by a closure whose reference to it is in an untaken branch. Capture is
determined by free references, not by whether a capability is in lexical scope.
The host may create distinct handles for the same interface, and a function may
accept several such handles (for example, source and destination stores) and
select between them explicitly at each call site. Effects describe the
operation, not which host implementation the selected handle is bound to.
Pure functions have neither `Cap` parameters nor nonempty effect sets.

For example, the following module depends on the `adapters` module above:

```slop-lang
module articles
use adapters [slugs]
export make-slug

defn make-slug [service: Cap<slugs>, text: String] -> Result<String, ForeignError> ! [slugs.make]
  id "018f0000-0000-7000-8000-000000000007"
  body
    slugs.make service text
```

Calling `make-slug` requires an actual handle. Adding `slugs.make` to an effect
set never creates one. The signature contains an exported imported interface,
so consumers must receive its schema along with this function's schema.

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

1. Validate and copy slop-lang inputs into the declared host-data encoding.
2. Invoke only the registered operation on the supplied host handle.
3. Await its completion and validate/copy its result back into immutable data.
4. Report rejection or malformed output without inventing a valid value.

`ForeignError` has exactly `Rejected` and `InvalidOutput` in the trusted-node
profile. A throw/rejection is `Rejected`; malformed returned data is
`InvalidOutput`. Neither label implies that no external effects happened.
Bootstrap import/registration failure is a host setup failure: no handle is
issued and no slop-lang operation has been called. It is not a fabricated operation
`Result`. A stale/forged handle supplied to a facade is `BoundaryFailure`.

Contract failures and host exhaustion remain separate from this Result.
Raw exception messages, input values and secrets are not diagnostics by default.
No automatic retries: repetition could duplicate an external action.
The `Rejected` case deliberately hides the exception's payload. Operations
returning a business `Result` have type `Result<Result<T, E>, ForeignError>`;
adapter code must not flatten it or turn its `Err` into an exception.
Resource failures during validation/copying remain terminal failures; they
must not be mislabeled as malformed adapter output.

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

Host bootstrap imports adapter implementations explicitly, then binds a table
of exactly the declared operations to an emitted interface descriptor. The
runtime validates that table without invoking operations and creates an opaque
handle stored in a private registry. Authenticity is checked against that
registry, the interface UUID and its schema digest on every facade entry.
Look-alike objects, serialised handles, an operation table used as a handle,
and handles for older incompatible schemas are rejected.

Descriptors contain data only, are generated without loading adapters and
must come from the host's trusted build. Adapter implementations receive copied
data arguments, not the capability, invocation state or runtime registry.
One approved operation may be bound per descriptor operation; there is no
property-name dispatch from an arbitrary source string. This is an authority
boundary for well-behaved slop-lang, not a defence against malicious same-process JS.
This bootstrap API is a stage-three implementation deliverable, not an
available package today.

The stage-three API is fixed as follows. Generated interface modules export
immutable, data-only descriptors; generated Node modules share one emitted
`slop-runtime.mjs` instance by identical module URL so capability registries
are shared. The runtime
exports `bindAdapter(descriptor, operationTable)`. A trusted host imports the
adapter implementation itself, then explicitly binds it:

```javascript
import { bindAdapter } from "./generated/slop-runtime.mjs";
import { adapterDescriptors } from "./generated/adapters.mjs";
import { make } from "./adapters/slugs.mjs";
import { slop } from "./generated/articles.mjs";

const slugs = bindAdapter(adapterDescriptors.slugs, { make });
const result = await slop["make-slug"](slugs, "Hello, slop-lang");
```

`bindAdapter` checks descriptor identity/schema and an operation table with
exactly the declared own operation names, each an own data-property function;
accessors and extra own keys are rejected. It never imports or
calls an implementation during checking or binding. It returns an opaque
runtime-minted handle registered in a private `WeakMap`; serialised/look-alike
objects fail validation. A handle is bound to the exact interface UUID and
schema digest. TypeScript declares it as an opaque `Cap<I>` constructible only
as the return type of `bindAdapter`; this is editor guidance, not the runtime
check. Only trusted host code may call the binding API: malicious same-process
JavaScript can use ambient Node authority regardless of slop-lang's types.

An adapter operation receives copied payload arguments, excluding the handle.
It may return a payload synchronously or a Promise of one. The runtime awaits
it, validates/copies the resolved payload, and wraps success in `Ok`; a throw
or rejection becomes `Err ForeignError.Rejected`, and malformed data (including
a throwing Proxy trap encountered while validating the returned payload)
becomes `Err ForeignError.InvalidOutput`. The runtime catches only the
operation invocation and settlement boundary needed for this mapping;
validation/resource/runtime failures retain their own categories. The operation
has no access to the invocation budget or cancellation signal.

## 9. Node backend and JavaScript consumers

Build the compiler/tools in TypeScript. Lower checked source to a typed core IR,
then generate ES modules with a small contract/immutable-value runtime and
source maps back to `.slop` expressions.

Pure calls remain synchronous internally. Effectful functions lower to async
JavaScript and their calls await sequentially; slop-lang source does not manipulate
Promises. Start with sequential asynchronous operations, not user concurrency.
Effectful functions cannot be passed to pure higher-order operations.
Sequential means within one invocation. Concurrent JavaScript facade calls
may interleave, including calls sharing a handle. A capability is not a lock;
the host/adapter must provide serialisation or transactions where required.

Generated JavaScript is an implementation artifact, not editable slop-lang source.
Changing it voids slop-lang's checking claims. Type/effect safety is conditional on
the compiler, runtime and trusted adapters preserving the stated semantics.
Node is a deployment target, not a proof or a sandbox.
The compiler/runtime are in the trusted computing base. Generated code must
not expose internal values or callable implementation functions; it exposes
only the frozen facade, data-only interface descriptors and the documented
host binding helper. Internal data constructors never mutate a value after
creation, and all host inputs/outputs are copied at the boundary. Runtime
invariant checks fail closed as `RuntimeFailure`; they do not coerce, repair or
return a success-shaped fallback. The absence of a soundness proof is explicit:
tests and golden conformance fixtures are evidence, not proof that the TCB
preserves these rules.

Public functions receive generated TypeScript declarations (`.d.mts` for
`.mjs`) and a `slop` facade object whose property names preserve slop-lang names,
including hyphens.
Every facade call returns a Promise, even for an internally pure function.
Inputs are validated/copied and results are copied out. Host misuse, contract
failure and resource failure reject the invocation; ordinary `Result` values
remain successful Promise resolutions.
The facade accepts exactly the declared argument count. Validation, execution,
contract checks and outbound copying all happen within the Promise: even an
immediate input failure rejects rather than throwing synchronously.
Facade properties are own immutable data properties; names are not translated
from hyphens to camelCase. Compiler-generated local JS identifiers must not
be derived by unsafe interpolation of source names.
The initial Node build rejects public function signatures containing function
values, including inside data. Facade inputs/outputs must be transferable data,
apart from direct capability parameters supplied by host bootstrap. Pure
higher-order functions remain available within slop-lang and as built-ins.
The declaration imports branded `Cap<I>` and `bindAdapter` types from the
generated runtime declaration; a capability is accepted only in the parameter
position dictated by the checked slop-lang signature. Each emitted module exports
only its facade and the immutable descriptors for visible adapter interfaces;
it never exports an operation implementation. The runtime and descriptors are
data/code artifacts, not a way to make an untrusted adapter safe.

```javascript
import { slop } from "./generated/banking.mjs";

const result = await slop.transfer(
  { id: "A", pence: 1000n },
  { id: "B", pence: 250n },
  300n
);
```

The walkthrough defines this transfer. Host records are data-transfer objects;
the expected parameter schema determines their internal nominal type. Schema
validation cannot establish their real-world meaning. Host interfaces do not
confer slop-lang's stronger internal nominal/effect guarantees on TypeScript.
Effectful facade calls additionally require genuine host-provided handles.

In-process data encoding uses `bigint` for `Int`, dense arrays for vectors,
plain data records, `{tag: "Ok", value: ...}` / `{tag: "Err", error: ...}` for
Result, and explicit tags for other enums, Option and Unit. Exact generated
schemas govern each boundary; getters and live host objects are not data.
Same-process validation is not protection against hostile proxies or native code.

The initial encoding is fixed, not inferred from arbitrary JavaScript values:

| slop-lang type | Exact host encoding |
| --- | --- |
| `Int`, `Bool`, `String` | `bigint`, `boolean`, well-formed Unicode `string` |
| `Unit` | `{ tag: "Unit" }` |
| `Vec<T>` | Dense array of encoded `T` |
| `Option<T>` | `{ tag: "None" }` or `{ tag: "Some", value: T }` |
| `Result<T, E>` | `{ tag: "Ok", value: T }` or `{ tag: "Err", error: E }` |
| User record | Object with exactly its declared field names |
| Zero-payload user enum case | `{ tag: "CaseName" }` |
| Payload user enum case | `{ tag: "CaseName", value: Payload }` |
| `ForeignError` | `{ tag: "Rejected" }` or `{ tag: "InvalidOutput" }` |

Tags are interpreted under the expected schema, never by global duck typing.
The initial profile accepts same-realm arrays with `Array.prototype`, and
record/tag objects with `Object.prototype` or a null prototype. Cross-realm and
class instances require a trusted adapter to convert them. Every expected
property must be an own enumerable data property. Reject missing/extra
properties, symbol keys, accessors, array holes/extra properties, `undefined`,
`null`, malformed strings and wrong tags. Array `length` is the one required
non-enumerable bookkeeping property, not an element or extra field.

Validation inspects property descriptors rather than calling ordinary getters.
Property/array element order does not affect validity. Every crossing creates
a detached snapshot before slop-lang runs or its result resolves: no caller-owned
object remains live inside slop-lang, and no internal value is exposed. Generated
outputs may be mutable detached host copies; host mutation cannot change an
existing slop-lang value. Shared acyclic host references are allowed but identity
is discarded. Cycles are rejected. Enforce depth/node/size limits while copying.
Count every traversed/copied occurrence against the budget, not just distinct
object identities, so repeated references cannot bypass the copying limit.
Use safe own-property construction, including for fields named `constructor`;
never merge host objects into runtime state.
Validate arity first, then input parameters left to right, before any body or
adapter dispatch. Report the first detected schema issue as `BoundaryFailure`;
an exhausted validation budget is instead `ResourceFailure`. An invalid
internal slop-lang result is a `RuntimeFailure`, not a caller's boundary error.
Malformed adapter payloads alone become `ForeignError.InvalidOutput`.

This boundary is defined for ordinary same-realm data objects, not hostile
JavaScript objects. JavaScript has no portable, side-effect-free test that
distinguishes every Proxy from an ordinary object: `Object.getPrototypeOf`,
`Reflect.ownKeys` and descriptor operations may execute Proxy traps, which may
throw, re-enter slop-lang or never return. A throwing trap on a facade input is
reported as `BoundaryFailure`, and on an adapter return payload as
`Err ForeignError.InvalidOutput`, but slop-lang cannot prevent its side effects,
stop an infinite trap or guarantee that no user JS runs during validation.
Callers and adapters must not pass Proxies or objects with hostile behavior.
This trusted-host assumption is part of the same-process profile, not a hidden
sandbox claim.

JavaScript `number` is never an `Int`, even when it happens to be integral.
An npm adapter requiring a number must check the intended range and convert
explicitly (for exact integer APIs, within `Number.MIN_SAFE_INTEGER` through
`Number.MAX_SAFE_INTEGER`). Incoming numbers require `Number.isSafeInteger`
before conversion to `bigint`. APIs requiring arbitrary fractional numbers,
callbacks, live objects or handles are not supported by this first data model.
This is a deliberate interop limit, not a promise that all npm APIs fit.

The `.d.mts` facade uses `bigint`, `boolean`, `string`, readonly arrays/records
and discriminated unions with these exact tags. It quotes property names when
needed. TypeScript's structural types are a convenience, not validation or
proof of slop-lang nominal identity. Negative TypeScript tests must cover argument
types, Promise results, tags and hyphenated property access.

A future Python worker uses a versioned message protocol, decimal-string
integer tags and schema-checked data, never pickle or live Python objects.
Ordinary JSON numbers cannot preserve all Int values. Python support follows
the first npm adapter; it is not a second embedded runtime in the MVP.

## 10. Limits, cancellation and reproducibility

Arbitrary precision and purity do not imply bounded cost. Configure execution
budgets for every facade/example invocation. The build profile MUST pin finite
positive limits for fuel, call depth, integer bit length, string scalar count,
vector length and boundary traversal depth/nodes. Nested calls, contracts,
closures and slop-lang continuations after adapter awaits share the invocation's
remaining budget;
calling a helper MUST NOT reset it. New external facade invocations get fresh
budgets. The compiler also caps source size/nesting and integer literal size.
Profiles must stay within the runtime's tested supported maxima. Enforce call
depth before native JS stack exhaustion, or use a synchronous trampoline;
catching an eventual stack overflow is not a substitute for accounting.

Charge fuel at function entries and for primitive work, collection iterations,
structural equality and boundary traversal. Preflight allocation growth for
integer arithmetic, string append and collection construction; counting calls
alone does not bound a single huge multiplication. Conservative resource
rejection is permitted, even if an operation's result might fit. Checking cost
must itself be bounded; do not allocate an unbounded result and only then
measure it. A budget failure stops the invocation, does not run later
postconditions, and is never translated into an adapter `Err`.

The versioned execution profile MUST publish an exact fuel schedule: every
evaluated core-IR expression costs one tick; each visited vector/string element
and each copied boundary node costs one additional tick; each integer primitive
costs one additional tick plus a documented bit-work charge. Define zero's
bit length as one, and any nonzero `Int`'s bit length as the bit length of
`abs(x)`. For linear integer primitives the result-bit bound is
`max(input bits) + 1` for add/subtract and `max(input bits)` for negate; for
multiplication it is `left bits + right bits`; for `div` it is `left bits` and
for `rem` it is `min(left bits, right bits)`; comparisons have no result-bit
term. The bit-work charge is
`ceil(max(input-bit-lengths, conservative-result-bit-bound) / 64)` for linear
integer primitives and `ceil(left-bit-length * right-bit-length / 4096)` for
multiplication, `div` and `rem`. `vec-push`, `vec-concat`, `vec-slice` and
`vec-flatten` preflight the resulting length against the vector length limit
and charge 1 + output length before allocating. `vec-flatten` first charges
the number of chunks, including empty chunks, to compute the total length.
`string-length` charges one tick when internal strings cache their
Unicode scalar count (otherwise one tick per scalar). `string-utf8-length`
charges 1 + input scalar count. `string-segments` charges 1 + scalar counts
of both arguments + number of emitted elements. `string-split` charges the
same plus one tick for the vector preflight. Integer
construction/validation, structural equality and collection operations must use
similarly explicit formulae. A runtime may reject before reaching the configured
limit, but cannot silently omit a charge.
In this preview, `vec-scan` charges 1 + input length plus normal callback
costs, using the same vector limits as `map`. `filter` and `filter-map` charge 1 + input length + retained
length, plus normal callback costs. `string-join` charges 1 + part count +
output scalar count (including separators), checking the size before joining.
For b = maximum input bit length, `int-abs`, `int-min`, `int-max` and `int-sqrt`
charge 1 + ceil(b/64); each integer Newton step, including the stopping step,
adds 1 + ceil(b²/4096) for `int-sqrt` (no steps for n < 2). `int-to-string`
charges 1 + ceil(b²/4096) + ceil(0.30103b) + one if negative. This conservative
charge does not reject a fitting string on the basis of its estimated length:
the exact decimal cutoff is checked if the upper bound might exceed the limit.

Budgets are shared counters in one invocation context and decrement before the
charged work; no counter reset at user function entry or after an adapter await.

The profile also pins maximum source bytes, syntax nesting, integer bits,
string scalars, vector length, data traversal depth/nodes, and call depth. It
specifies finite values and is rejected if the compiler/runtime does not
support them. The implementation must demonstrate bounded preflight on its
supported Node versions. On V8/Node, comparing a host `BigInt` strictly against
a precomputed `limit = 1n << BigInt(maxIntBits)` threshold (`-limit < v < limit`,
rejecting `v >= limit || v <= -limit`, since `1n << maxIntBits` has
`maxIntBits + 1` bits) checks digit-array length
in O(1) before any digit-scanning conversion, keeping exact bit-length
measurement bounded to accepted values; if another target runtime cannot bound
host `BigInt` preflight, it must document that input as a host-resource
assumption and cannot claim facade integer-bit enforcement against hostile
same-process callers.

These are operational safety limits, not changes to `Int`'s mathematical domain
or a promise that every terminating mathematical computation succeeds.
Defaults, charge rules and runtime version are recorded with the build; tests
must exercise recursion, large primitives and nested calls under tiny budgets.
Run invocations in supervised processes when wall-time or memory termination
is required. Instrumentation is cooperative accounting, not an OS resource
boundary; trusted JS/adapter execution cannot be preempted by slop-lang fuel.

A rejected timeout Promise does not stop JavaScript work. An enforced deadline
must terminate its execution context; external effects may continue regardless.
The supervising host reports resource failure and uncertainty about dispatched
effects out of band; it must not fabricate a normal operation result after
losing the execution context. A future worker protocol needs an explicit
versioned model for unknown completion before it can expose such a value.
Do not pretend every host crash returns a language value.

For the in-process trusted-node profile, the operation dispatch and boundary
copy each have defined fuel/size charges, but time spent inside adapter code or
waiting for its Promise is not slop-lang fuel and has no built-in deadline. If the
adapter never settles, the facade Promise may remain pending. A host may impose
an out-of-band deadline, but racing the Promise only stops waiting: it does not
cancel the operation, prevent later effects or guarantee that JS work stops.
Such a host deadline is a host interruption, not `ForeignError` or a normal
slop-lang `Result`; report completion as unknown where appropriate and do not retry
automatically. Only a later supervised isolated-worker profile may claim hard
termination, and even process termination cannot roll back remote effects.

Record source revision, compiler/runtime versions, Node version, options,
adapter implementations and exact dependency graph with each build.
Builds MUST NOT embed timestamps, absolute machine paths or random names in
semantic output. Rebuilding identical locked inputs for the same target must
produce identical artifact bytes; relative source-map paths and an explicit
opt-in to embedded source avoid accidental disclosure.
Trace/replay adapters must check operation order, argument values and schema
versions. Traces require opt-in/redaction; replay is test evidence, not proof
that a remote action can safely be repeated.

## 11. Structural editing and token efficiency

Readable `.slop` files remain authoritative. The CST is shared with the
formatter, checker and structural editor, and the typed IR maps back to it;
types/contracts are not maintained in a second authoritative source file.

An inspection's compact interface view includes the full signature, effects
and contracts, with revision-bound references to bodies, callers and callees.
Bodies and detailed diagnostics are fetched on demand. A summary MUST NOT
silently replace omitted obligations or masquerade as complete evidence.
An interface view MUST include constructors/field schemas and any transitive
type definitions needed to understand those obligations, or explicit handles
to fetch them. It must state what is omitted. Each declaration's interface
fingerprint covers its ID, parameter names/types, result, effects, contracts
and public field/case/operation schemas. Body changes do not change this
fingerprint; obligation changes do, even if the UUID is stable.
Use SHA-256 of a canonical JSON descriptor (RFC 8785), with surface contract
trees stripped of trivia/spans but retaining literal values and binder names.
Encode Int literal nodes as tagged canonical decimal strings, never JSON
numbers that could round; canonicalise `-0` to `0`. String nodes retain their
exact scalar sequences without Unicode normalisation.
This is a conservative change detector, not a proof of semantic equivalence.
Referenced public type/interface schemas are included transitively; retaining
a type UUID while changing its fields must not leave the interface fingerprint
unchanged.

An expression inspection supplies its expected type, visible lexical binders
with types, permitted effects, available capability parameters and owner
contracts, with revision-bound references for any omitted callable interfaces.
This context comes from checking, not an agent's prose summary. An agent should
not have to guess local names or fetch every caller body to replace one node.

Expose body replacement first, then expression replacement using tool-issued
node handles bound to a source revision, owning UUID and subtree digest.
Replacing an expression must not edit a contract, signature or effect clause.
Overlapping replacements and ambiguous/stale handles are rejected.
Body/expression patch targets must have an owning declaration ID; a private
declaration without an ID needs an explicit metadata edit before it can be
targeted. Subtree digests hash the raw UTF-8 bytes of the node's source span.
The first patch transport uses handles plus replacement `.slop` source for
exactly one expression, beginning at relative indentation zero. The same reader
parses it into a candidate CST. There is no separate JSON AST grammar or
parenthesized source dialect to learn. Preserve bytes outside targeted spans,
including surrounding comments; show the exact source diff before publication.
Trivia inside a replaced span is replaced too and must appear in that diff.
Short session aliases can replace repeated UUIDs in tool exchanges; aliases
must resolve within an explicit session/revision scope and are not new identity.

Each patch supplies an exact base revision. Under a cooperating-editor lock:
resolve targets, build a candidate, type/effect-check the whole package, run
pure examples, recheck the base and publish atomically. Failed checks publish
no source or generated artifacts. Begin with single-file atomic replacement;
reject multi-file patches
until real multi-file publication semantics exist. Non-cooperating writers
are outside that concurrency guarantee. Passing examples is not proof.
Body/expression patches are deliberately unable to strengthen a precondition
or weaken a postcondition to make a failing test pass. Obligation edits require
an explicit source/interface change and an interface diff, with affected callers
identified; they are never silently bundled into a body replacement.

Revision hashing covers the manifest, listed source/interface/adapter files,
package manifest and lockfile, compiler options and toolchain lock; generated
outputs are excluded. For the listed inputs, sort normalised package-relative
UTF-8 paths by byte order and hash the concatenation of each path-byte length,
path bytes, content-byte length and raw content bytes with SHA-256. Lengths
are unsigned 64-bit big-endian integers. Duplicate paths, escapes and symlinked
input paths are rejected. The compiler build identity is separately recorded
with evidence. This revision is not a digest of ambient runtime state.

JSON is the initial versioned tool transport. The `sexp-view` in section 14 is
for inspection only, not a patch payload or alternate transport. Any future
S-expression transport must map to the exact versioned JSON schema and be
benchmarked before adoption.
Diagnostics need stable codes, source spans, owner ID and retrievable evidence
metadata. They must distinguish not-run/unknown from pass and never leak inputs
by default. Evidence is bound to the exact source revision and compiler/runtime
identity; cached evidence for another revision is not a pass. For each check
record `pass`, `fail`, `not-run` or `unknown`, the check kind, scope and evidence
reference. A static pass is not an example pass, an example pass is not a host
integration pass, and none is universal proof. Proposed commands, not installed
software:

```sh
slop-lang check --json
slop-lang inspect --symbol <uuid> --view interface --json
slop-lang test --json
slop-lang patch --input change.json --json
slop-lang build --target node
```

Measure whole-task input/output tokens, retries and failures per validated
successful change, alongside cached/uncached cost, latency and human review.
Include the cost of explaining this unfamiliar language. Compare identical
tasks against TypeScript with good validation/testing tools and a Lisp baseline.
Hold correctness standards constant and use hidden tests. Fewer characters,
more parentheses or fewer tool calls alone do not establish efficiency.

## 12. Package shape and bootstrap plan

The following is an illustrative `slop.json`; no files/packages are installed:

```json
{
  "language": "0.5",
  "modules": {
    "banking": "src/banking.slop",
    "adapters": "adapters/slugs.slop",
    "articles": "src/articles.slop"
  },
  "adapters": {
    "adapters.slugs": {
      "implementation": "adapters/slugs.mjs",
      "profile": "trusted-node"
    }
  }
}
```

This manifest has exactly `language`, `modules` and optional `adapters` keys.
`language` is the supported draft string; `modules` is a nonempty object mapping
module names to distinct package-relative `.slop` paths. Each file's module
declaration must match its key. `adapters` maps qualified exported adapter names (`<module>.<adapter>`, split at
the final `.` because module names may be dotted while adapter declaration
names are unqualified) to objects containing exactly `implementation` (a
package-relative `.mjs` path) and `profile` (`"trusted-node"`). Reject unknown keys, duplicate JSON object keys,
unlisted imports, duplicate paths, path escapes and symlinked inputs. Paths use
`/` separators and cannot be absolute or contain empty, `.` or `..` segments.
The first package model is local source only, not a slop-lang package registry.

Adapter implementation selection is a host bootstrap suggestion, not a grant;
loading the manifest MUST NOT load or invoke it. There is deliberately no
automatic `main` or startup expression. The host chooses which emitted facade
to call. `package.json`/lockfile manage npm dependencies. A versioned toolchain
lock must pin compiler/runtime identity, Node target, options and finite budget
profile. Before stage three, specify the data-only descriptor format and its
schema version; its SHA-256 digest uses canonical JSON (RFC 8785) and includes
the interface ID, all operation signatures and transitive data schemas.

The initial single-file profile needs no `slop.json` and rejects `use` and
adapters explicitly. Its commands are `check <file>` and
`build <file> --out-dir <new-dir>`. Later package mode reads the manifest.
Exit codes are `0` for success, `1` for source/check/example failure, `2` for
usage or host I/O failure and `3` for an internal tool defect. Structured
diagnostics go to stdout under `--json`; incidental logs go to stderr.
`check` never evaluates slop-lang, imports adapters or writes build artifacts.

Build validates the complete input before publishing. Initially `--out-dir`
must not exist: stage the complete artifact set in a sibling temporary
directory, then rename it into place on the same filesystem. Use a no-replace
publication primitive, or an exclusive cooperating-builder lock with a final
destination check; a check followed by an unguarded overwrite rename is not
sufficient. As with source patches, non-cooperating writers are outside this
concurrency guarantee. Clean staging on failure and never replace an existing
build. This avoids partial multi-artifact updates and accidental reuse of stale
output. Each successful build includes
a revision/evidence manifest. A future overwrite mode needs an explicit atomic
publication design, not three unrelated file writes.

Build in bounded stages; the first milestone is the pure scalar subset:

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

## 13. Reader profile: decisions implementers must not guess

This closes the initial lexical/layout choices; it is not permission to accept
an arbitrary S-expression dialect. The language version changes if these rules
change incompatibly.

- Files are UTF-8 without a BOM. LF and CRLF are accepted; a bare CR, invalid
  UTF-8 or a tab outside a string is an error. EOF ends the last logical line
  even without a newline. Comments begin at `;` outside strings and continue to
  the physical line end. Blank/comment-only lines never open or close blocks.
- Leading indentation is exactly two spaces per level. A child increases by
  one level; dedentation must return to an open level. Only a form that accepts
  children may open a block. Trailing spaces are insignificant.
- Integers match `-?(0|[1-9][0-9]*)`. There are no floats, exponents, radix
  literals or digit separators. `-0` means zero. `-` by itself is an operator.
  Tokens require whitespace or a delimiter between them; `balance-2` is a
  name, not subtraction.
- Strings follow RFC 8259 JSON double-quote string syntax, rejecting unescaped
  control characters (`U+0000`–`U+001F`, including raw line breaks). Valid
  escaped surrogate pairs denote one scalar; unpaired surrogates are errors.
  There is no interpolation. `true`, `false` and `unit` are literal tokens.
- Names match `[A-Za-z][A-Za-z0-9_-]*`; qualified names are dot-separated names
  without whitespace around dots. A keyword is `:` followed immediately by
  one unqualified name. A type annotation uses `name:`; its following type
  must be separated from the colon by whitespace.
- `<`, `>`, commas, brackets and arrows have contextual meaning within a type
  or signature. Generic type arguments use commas. Typed parameter lists use
  comma-separated entries, with optional whitespace, and no trailing comma.
  Named function, `fn` and adapter operation headers cannot wrap.
  Operators in expressions remain ordinary
  prefix tokens, including `<`, `<=`, `>`, `>=`, `=`, `!=`, `+`, `-`, `*`.
- Vectors contain atoms, nested vectors and parenthesized applications. Elements
  are separated by whitespace or one comma; leading, doubled and trailing
  commas are errors. Prefix calls in vectors need parentheses: `[(f x) y]`,
  not `[f x y]` if a call was intended. Empty vectors require type context.
- Source parentheses enclose applications, constructors, `field` and `with`,
  not a general grouping operator: `(f)` calls `f`, `(1)` attempts an invalid
  call. Inside parentheses, record construction and `with` use inline
  `:field value` pairs (which may wrap across lines as whitespace).
  Layout special forms (`let`, `if`, `cond`, `match`, `fn`) require their
  documented blocks; the parenthesized reader-tree view is not pasteable
  source syntax for those forms. An application callee may itself be an
  expression returning `Fn`; builtin operators/constructors are resolved
  syntactically and cannot be stored as values.
- Within an open parenthesis or vector, physical newlines are whitespace and
  indentation has no block meaning. Unclosed delimiters, extra closers and
  trailing tokens after a completed declaration header are errors. There is
  no backslash continuation. Types in a header may not use physical newlines
  to bypass the one-line rule.
- Outside delimiters, a line with one atom/group and no children denotes that
  expression, except contextual declaration/clause headers. Otherwise an
  ordinary expression line is an application: first inline expression as
  callee, remaining inline expressions then child expressions as operands.
  Thus `f` is a function value, `(f)` and a line `f` with a child are calls.
- Special-form headers consume their documented syntax rather than applying
  the ordinary application rule: the remainder after `if`, `match`, a `cond`
  `case`, or `let ... =` is one prefix expression, not a list of independent
  arguments. `requires`/`ensures` accept that inline expression or exactly one
  child expression, never both. `match` patterns use a constructor plus its
  single payload pattern; nested payload constructor patterns use parentheses
  (`Ok (Some value)`), while nested zero-payload cases are bare names
  (`Ok None`, never `Ok (None)`).
- A `defn` has at most one `id`, then zero or more `requires`, then zero or
  more `ensures`, then one final `body`. Record/enum/adapter IDs, when present,
  precede fields/cases/operations. Metadata is never an executable expression.
  IDs are canonical lower-case UUID strings in `8-4-4-4-12` hexadecimal form;
  no particular UUID version conveys authority.
- Reserved declaration/clause words are `module`, `use`, `export`, `defn`,
  `record`, `enum`, `defadapter`, `operation`, `example`, `requires`, `ensures`
  and `body`. Expression forms/primitive names and built-in type/constructor
  names cannot be rebound. `id` is contextual (so `id: String` is a legal
  field), `case`/`else` are contextual arm markers, `_` is only a pattern
  wildcard, and `result` is only the postcondition reference. Keywords select
  schema-known fields; they cannot be bound or passed as general values.

For example, block-valued binding does not require an IIFE or mutation:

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

Spans are half-open UTF-8 byte offsets into the original file, with one-based
line/Unicode-scalar columns for display. CRLF counts as one newline. Source-map
generation converts to the source-map format's zero-based UTF-16 columns;
it must not confuse byte, scalar and UTF-16 offsets. Diagnostics identify the
smallest relevant expression/token and can attach related spans, such as the
first occurrence of a duplicate ID.

The initial diagnostic vocabulary is deliberately small. Reader errors use
`E_LAYOUT`, `E_SYNTAX` or `E_STRING`; binding/checking errors use `E_NAME`,
`E_DUPLICATE_ID`, `E_TYPE`, `E_ARITY`, `E_SCOPE`, `E_UNUSED_BINDING`,
`E_CONTRACT_FORM`, `E_EFFECT`, `E_CAPABILITY` or `E_MATCH`. Unsupported syntax
or versions use `E_UNSUPPORTED`; compiler resource limits use `E_LIMIT`.
Output/I/O/tool defects use `E_OUTPUT_EXISTS`,
`E_IO` or `E_INTERNAL`. Codes identify categories, not a unique English message;
related spans and structured fields carry the specific explanation.
Runtime failure codes are `B_ARITY`, `B_TYPE`, `B_CAPABILITY`,
`C_REQUIRES`, `C_ENSURES`, `R_FUEL`, `R_DEPTH`, `R_SIZE` and `X_INVARIANT`
under their corresponding failure categories. New codes require a diagnostic
schema version change; tools MUST preserve unknown codes, not reinterpret
them as success.

## 14. Canonical inspection view and conformance examples

The `sexp-view` fence is a canonical, read-only S-expression serialization of
the name-resolved surface expression tree (post-name-resolution so operations,
constructors, bindings and capabilities are disambiguated, and pre-IR-lowering
so surface forms such as `cond` are preserved). It omits comments, whitespace
and source spans; the lossless CST remains authoritative.
It is for deterministic inspection, not executable source, lowered typed IR, or
patch input. This is S-expression view schema version 1. Parenthesized source
and this serialization are different grammars.

The serialization grammar for expressions is:

```text
view       := (int decimal) | (bool true|false) | (string json-string)
            | (unit) | (ref name) | (cap name) | (primitive name)
            | (vector view*)
            | (call view view*)
            | (op-call qualified-name (cap name) view*)
            | (construct ctor-name view?)
            | (record name (:field view)+)
            | (field view :field)
            | (with view (:field view)+)
            | (let name optional-type view view)
            | (if view view view)
            | (cond (case view view)+ (else view))
            | (match view (arm pattern view)+)
            | (fn ((param name type)*) type (effects) view)
ctor-name  := name | qualified-name
optional-type := (no-type) | (type type)
type       := name | (Vec type) | (Option type) | (Result type type)
            | (Fn types type) | (Cap name)
types      := (types type*)
pattern    := (p-bind name) | (p-wildcard)
            | (p-bool true|false)
            | (p-construct ctor-name pattern?)
```

In this notation, each expression is a tagged list, integers use canonical
decimal with no leading zero and `-0` rendered as `0`, strings use JSON escapes,
type names are atoms and compound types are tagged structural forms.
Names/operators are atoms.
Lists use one ASCII space between items; canonical strings follow RFC 8785
escaping, and no comments or line breaks occur inside a serialized node.
`primitive` names the closed built-in operator/function set (including `div`,
`rem`, `map`, `filter`, `filter-map`, `fold`, `vec-scan`, `at`, `vec-push`, `vec-concat`, `vec-flatten`, `vec-slice` and string operations); it
is not a user binding. `call` always means application of a named function,
primitive or `Fn` value; `op-call` always means a direct adapter operation call
with its explicit `(cap name)` handle; `ref` names a resolved lexical or module
binding (in `call` callee position, this includes an effectful named `defn`,
even though an effectful function is not a first-class expression value in `Γ`),
while `cap` names a capability parameter in `K` passed in a
capability slot (never a general expression value). Enum/data constructors are
represented by `construct` (using an unqualified built-in `name` or a
`qualified-name` enum case), never `call`. Record fields are
ordered by source position in the view. A `let` always carries an optional
annotation node, initializer and body in that order. `cond` carries one or more
`(case predicate value)` arms followed by a mandatory `(else value)`; `match`
arms store pattern then value. `fn` always carries an empty `(effects)` node in
schema version 1 because lambdas are pure. These tags make
the view unambiguous without pretending it is the source parser's AST shape.
Adding a node kind requires a view-schema version change.

| Source expression | Canonical view | Check result |
| --- | --- | --- |
| `* value 2` | `(call (primitive *) (ref value) (int 2))` | `Int` if `value: Int` |
| `double` | `(ref double)` | Function value, not a call |
| `(double)` | `(call (ref double))` | Zero-argument call; arity checked |
| `slugs.make service text` | `(op-call slugs.make (cap service) (ref text))` | `Result<String, ForeignError> ! [slugs.make]` |
| `Money :pence 250` | `(record Money (:pence (int 250)))` | Nominal `Money`, exact fields required |
| `if true` with branches `1` and `2` | `(if (bool true) (int 1) (int 2))` | `Int`; only first branch evaluates |
| `if true` with branches `1` and `"x"` | Same node shape | `E_TYPE` at the conflicting branch |

These are paper-level mappings for implementers to turn into golden CST/view/
type-checker fixtures. They do not claim that a slop-lang parser or checker exists.
For each accepted syntax fixture, tests record the source span boundaries, CST
node kind/children, view serialization, inferred type/effects and generated
source-map location. For each rejected fixture, they record diagnostic code,
primary span and related spans. Changing one of these expected results requires
a language-version or view-schema change, not just updating a golden file.

## 15. Design audit and acceptance gates

The following are acceptance criteria for draft 0.5, not a report of passing
tests. Each should have an implementation fixture.

| Probe | Required result |
| --- | --- |
| Bare `f` versus `(f)` | Function value versus exact-arity call; never an implicit call |
| Bind the result of a nested `if` | Two-child block initializer; binding absent from initializer scope |
| Two identical record shapes with different IDs | Nominal mismatch inside slop-lang; host schema validation remains structural |
| `at [1] -1` or `div 10 0` | `None`, not an exception or an unchecked element/quotient |
| `match` handles only `Ok` | Static missing-`Err` error, even if examples only produce `Ok` |
| Call a pure helper from `ensures` | Static contract-whitelist error, regardless of helper body |
| Bind `result` or read it from `requires` | Static scope error |
| Hide a foreign call in an untaken branch/recursive helper | Missing-effect error unless the full operation set is declared |
| Put a capability in a closure/record/local alias | Static capability-escape error |
| Supply `{}` as a capability or use an old schema handle | `BoundaryFailure` before any operation dispatch |
| Supply `42` to an `Int` parameter | Promise rejection with `BoundaryFailure`, never conversion |
| Supply an accessor, cyclic object or sparse vector | Boundary rejection; ordinary getters are not invoked |
| Supply a Proxy with a trap (facade input or adapter return) | Outside the ordinary-data contract; throwing traps map to `BoundaryFailure` / `Err ForeignError.InvalidOutput`, but trap side effects or nontermination cannot be contained in-process |
| Declare an effect without its interface capability | Static `E_CAPABILITY`, including for an unused declared label |
| Add a transitive effect to a helper | Caller signature/capability must change or static `E_EFFECT`/`E_CAPABILITY` |
| Let an adapter Promise never settle | In-process facade may remain pending; host timeout is `HostInterruption`, never a fabricated `Err` |
| Change an exported contract but keep its UUID | Interface fingerprint changes; dependent modules must rebuild/recheck |
| Adapter returns the wrong tag or throws | `Err ForeignError.InvalidOutput` or `Err ForeignError.Rejected`; not a domain error or fabricated success |
| Adapter succeeds, then `ensures` fails | Terminal `ContractFailure`; external action is not rolled back |
| Recurse or allocate a huge integer in a pure function | Shared-budget `ResourceFailure`, not a claim of termination |
| Body patch attempts to weaken a contract | Reject out-of-body target; require explicit interface change |
| Reuse an inspection handle after another edit | Reject stale revision; do not guess the intended target |
| Example fails during a structural patch | No source publication; evidence identifies the failed check |
| Run `check` on a package with adapter imports | Inspect source/interface data only; no adapter initialisers |
| Bootstrap fails to import/register an adapter | Host setup failure; no handle and no fabricated slop-lang operation result |
| Concurrent host calls reuse a capability | No implied global ordering, locking or transaction guarantee |
| Build fails after an earlier successful build | No new final artifact set; previous immutable generation untouched |

This audit tests syntax, scope, host schemas, failure propagation, resource
accounting and editing choices together rather than judging each feature
independently. It is not a soundness proof or empirical evidence that agents
will make fewer mistakes.

Stage one is a compiler feasibility gate, not evidence of agent productivity.
Before each comparison, publish the task set, tool versions, paired and
counterbalanced assignment, hidden acceptance tests, review rubric, excluded
observations and analysis plan. Compare stage two against TypeScript with equivalent
type/schema/contract checks and an existing typed Lisp. This isolates language
cost and data-boundary correctness; do not attribute gains to an agent protocol
that has not been built.

After stage four, evaluate the complete workflow, including an ablation against
structural TypeScript tooling: it tests whether the benefit comes from the
agent protocol rather than a new language. Use the same requirements, hidden
tests, resource policy and review bar. Include API/contract changes, malformed
host data and stale edits, not just implementing arithmetic from scratch.
Use primary outcomes of hidden-test completion without critical safety
violations and human time per accepted task (authoring, review and repair),
counting failed attempts in the effort total. Do not combine time and tokens
into an arbitrary single score. Report model tokens/cost, retries, failure
categories and learning cost separately. As a proposed go/no-go gate, require
the lower 95% confidence bound for slop-lang's hidden-test completion difference
to exceed -5 percentage points, no critical safety violations, and at least a
15% reduction in median human effort per accepted task with the confidence
interval excluding zero. If there is insufficient precision, the result is
inconclusive rather than a win. Pilot results may refine task variance and the
registered threshold, but must not be reused as confirmatory evidence. If the
language adds learning/tooling cost without this repeatable
correctness-adjusted benefit, stop expansion and keep the useful tooling ideas.
