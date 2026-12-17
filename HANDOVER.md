# Coding agent handover: slop-lang

The Stage 2 compiler, multi-module examples and two paired ChangeBench tasks
are implemented. See [README](README.md) for current commands and
[ChangeBench](changebench/README.md) for evaluation limits. The brief below
describes the historical first slice.

## Original brief

Start in `~/code/slop-lang`. [spec.md](spec.md) draft 0.5 is the authoritative
language design; [learn.md](learn.md) shows the intended source style.


## Deliverable

Implement a first vertical slice in TypeScript: **`.slop` source → lossless
span-bearing CST → resolved typed core IR → runnable JavaScript ES module**.
The first demo must be imported by an ordinary Node program, not executed via
an interpreter or a loader that compiles it on import. Emit `.mjs`, a source map
and a matching TypeScript declaration for each generated module, plus the
shared `slop-runtime.mjs` and its declaration. Keep emitted modules and runtime
helpers independent of the compiler.

Start with one source file and `check <file>` / `build <file> --out-dir <new-dir>`.
No package manifest is needed as input for this slice. Provide reproducible
local build/test commands and keep the npm project private; do not publish it
or create a remote. Prefer `node:test` and no runtime dependencies.

## First slice

- Read two-space layout and explicit parenthesized prefix calls into the same
  CST representation. Keep comments, delimiters and source spans; indentation
  is syntax, not a series of text replacements on JavaScript. Cover blank
  lines, comments, dedents and zero-argument calls. A bare name denotes a value;
  `(name)` is a call. Follow
  the lexical/layout profile in spec section 13, including CRLF/Unicode spans.
  Parenthesized calls are source syntax; the tagged `sexp-view` serialization
  is not pasteable source. Do not invent a second source dialect.
- Support `module`, `export`, `defn`, function IDs, `! pure`, `body`, `let`, `if`,
  direct calls, `Int`/`Bool`/`String`, and the corresponding scalar operations.
  Support both inline and block-valued `let` initializers. Named function
  headers and signatures are explicit; forward direct calls and recursion are
  legal. Function-valued expressions/closures are a later slice.
  Bind names, check arity, argument and result types, Bool conditions and
  duplicate IDs before code generation. Reject shadowing, duplicate names and
  unused local bindings; warn for unused parameters. Check every declaration,
  even uncalled/private ones. Check the `requires`/`ensures` subset against its
  own whitelist, including `result` scope and no user calls, even pure ones.
- Emit synchronous pure functions internally and the documented Promise-based
  `slop` facade. Keep integers as JS `bigint`, not `number`. Check host inputs
  and exact arity at runtime; wrong inputs and failed contracts must reject
  distinctly. No facade input error may throw synchronously. Apply contracts
  on internal calls too, with postconditions skipped after terminal failure.
- Instrument shared per-invocation fuel and call-depth limits. Preflight bounded
  integer/string operations and boundary sizes; a call counter alone is not
  resource accounting. Pin finite defaults and charge rules in a versioned
  build profile and test tiny budgets. No sandbox/deadline claims.
- Report stable diagnostic codes and source spans. Reject unsupported forms
  explicitly, fail with a nonzero exit status, and do not write new artifacts
  on a failed check. Do not execute source as part of static checking.
- Initially require a nonexistent output directory. Stage all generated module
  and runtime `.mjs`, `.mjs.map`, `.d.mts` files and build evidence together,
  then publish by directory
  rename on the same filesystem, with the spec's no-replace/locking safeguards.
  Clean staging after failure. Never overwrite
  an earlier generation or leave new partial output. Build twice from identical
  locked inputs to verify byte-for-byte reproducibility.

The first profile deliberately rejects `use`, records/enums, vectors, closures,
`cond`, `match`, `example`, adapters and nonempty effects as unsupported. `Unit`,
`Option`/`Result` (including `div`/`rem`, which return `Option<Int>`), and other
non-scalar types/literals are also outside this first implementation slice, not
silently mapped to JS values. Do not narrow the full language draft to match
this compiler milestone or quietly accept unimplemented forms.
The completed implementation must document exactly which grammar is supported.

Use the spec's exit codes (`0` success, `1` source/check failure, `2` usage/I/O,
`3` internal defect) and diagnostic vocabulary from section 13.
Add `--json` diagnostics with code, half-open UTF-8 span,
one-based line/scalar column, owner ID when present and related locations.
Source maps need UTF-16 columns, not those byte/scalar offsets. A successful
check records static evidence only; examples/integration checks are `not-run`
unless actually run. Record source revision, exact toolchain, options and
budget profile; generated output is excluded from revision hashing.

Use the following as the first executable fixture (the IDs are sample values):

```slop-lang
module arithmetic
export double

defn double [value: Int] -> Int ! pure
  id "018f0000-0000-7000-8000-000000000001"
  requires (> value 0)
  ensures (= result (* value 2))
  body
    * value 2
```

```javascript
import { slop } from "./generated/arithmetic.mjs";

const value = 9007199254740993n;
if (await slop.double(value) !== 18014398509481986n) {
  throw new Error("BigInt round-trip was not exact");
}
```

## Completion checks

1. A Node integration test builds and imports the actual emitted fixture. It
   verifies the result above, rejects a JS `number`, and rejects `0n` as a
   precondition violation. A type-correct but wrong body (e.g. `+ value 2`)
   fails the postcondition for `3n`. Assert stable failure category/code rather
   than leaked input values or raw host exception text. Verify exact arity and
   that invalid calls return rejected Promises without a synchronous throw.
2. Negative compiler tests cover malformed layout, a wrong argument/return
   type, a non-Bool condition, and a duplicate symbol ID. Check both diagnostic
   location and lack of output for errors. Include wrong call arity, shadowing,
   an unbound name in unused code, illegal `result` scope, a pure helper called
   from a contract, malformed strings and unsupported forms. Accept valid
   escaped surrogate pairs and count them as one Unicode scalar. Related spans
   identify both declarations for duplicate names/IDs.
3. Check that the generated declaration describes the same public Promise API
   as the JavaScript. Exercise a source map through Node so a failing call can
   be traced back to the `.slop` source, not just generated JS. Compile a host
   `.mts` consumer with valid uses and expected type errors, including a
   hyphenated exported function name and a mistaken synchronous result.
   Include non-ASCII text before a mapped location to catch offset mistakes.
4. Document how to repeat those checks, what the subset supports, and any
   narrow choices made where the draft leaves grammar details open.
5. Test short-circuiting, branch evaluation, internal-call contracts, both
   `let` forms and recursive calls. Tiny shared budgets must stop recursive
   helper chains and reject oversized primitive work without resetting fuel
   at each call. Check/build must not execute a deliberately divergent body.
6. Successful builds are reproducible, a failed build leaves no new final
   artifacts/staging, and an existing output directory is refused without
   modification. A build manifest binds the outputs and evidence to the exact
   inputs. Static success must not be reported as execution success.
7. Adapter milestone checks must prove a handle can only be created through
   the trusted binding API, is rejected for a mismatched interface/schema, and
   is not exposed to the adapter operation. A throwing Proxy trap may execute
   during validation and must not be described as contained; ordinary
   accessor properties must still be rejected without invoking their getter.

These are required compiler tests, not checks already passed by this
design-only repository. The spec's section 15 probes extend the conformance
suite in later milestones; do not implement later features just to run them
in the first slice.

**After this milestone:** add immutable records, variants/exhaustive matching,
vectors and pure closures. Then connect one trusted npm adapter with typed
validation and explicit effects, using `bindAdapter`, the generated interface
descriptor and opaque `Cap` contract in spec section 8. Test authentic/stale
handles, malformed operation tables/payloads, rejected and never-settling
Promises, and concurrent calls sharing a handle. The banking and adapter walkthroughs are
later integration fixtures, not a requirement for the first commit. Defer
Python, macros, a formatter/patch protocol, proofs and sandboxing. Never treat
a Node wrapper as a sandbox or silently accept unsupported language features.
After the data/closure milestone, run an early language comparison against
equivalently checked TypeScript and a typed Lisp. After structural tools exist,
compare the complete workflow against structural TypeScript tooling too.
Do not attribute early results to an unimplemented agent protocol. Compiler
feasibility alone does not establish that a new language improves agent-written
software.
