# Coding agent handover: build the first Graft transpiler

Start in `~/code/graft`. [spec.md](spec.md) is the authoritative language
draft; [learn.md](learn.md) shows the intended source style. This repository
contains a design only. There is no compiler, build, npm package or runtime yet.

## Deliverable

Implement a first vertical slice in TypeScript: **`.graft` source → span-bearing
syntax tree → static checks → runnable JavaScript ES module**. The first demo
must be imported by an ordinary Node program, not executed via an interpreter
or a loader that compiles it on import. Emit `.mjs`, a source map and a matching
TypeScript declaration. Keep the emitted module and any small runtime helpers
independent of the compiler.

Start with one source file and `check <file>` / `build <file> --out-dir <dir>`.
No package manifest is needed as input for this slice. Provide reproducible
local build/test commands and keep the npm project private; do not publish it
or create a remote. Prefer `node:test` and no runtime dependencies.

## First slice

- Read two-space layout and explicit parenthesized prefix calls into the same
  syntax tree. Keep source spans on nodes; indentation is syntax, not a series
  of text replacements on JavaScript. Cover blank lines, comments, dedents and
  zero-argument calls. A bare name denotes a value; `(name)` is a call.
- Support `module`, `export`, `defn`, function IDs, `! pure`, `body`, `let`, `if`,
  direct calls, `Int`/`Bool`/`String`, and the corresponding scalar operations.
  Bind names, check arity, argument and result types, Bool conditions and
  duplicate IDs before code generation. Check the `requires`/`ensures` subset
  against its own rules, including `result` scope and no user calls.
- Emit synchronous pure functions internally and the documented Promise-based
  `graft` facade. Keep integers as JS `bigint`, not `number`. Check host inputs
  at runtime; wrong inputs and failed contracts must reject distinctly.
- Report stable diagnostic codes and source spans. Reject unsupported forms
  explicitly, fail with a nonzero exit status, and do not write new artifacts
  on a failed check. Do not execute source as part of static checking.

Use the following as the first executable fixture (the IDs are sample values):

```graft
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
import { graft } from "./generated/arithmetic.mjs";

const value = 9007199254740993n;
if (await graft.double(value) !== 18014398509481986n) {
  throw new Error("BigInt round-trip was not exact");
}
```

## Completion checks

1. A Node integration test builds and imports the actual emitted fixture. It
   verifies the result above, rejects a JS `number`, and rejects `0n` as a
   precondition violation. A type-correct but wrong body (e.g. `+ value 2`)
   fails the postcondition for `3n`.
2. Negative compiler tests cover malformed layout, a wrong argument/return
   type, a non-Bool condition, and a duplicate symbol ID. Check both diagnostic
   location and lack of output for errors.
3. Check that the generated declaration describes the same public Promise API
   as the JavaScript. Exercise a source map through Node so a failing call can
   be traced back to the `.graft` source, not just generated JS.
4. Document how to repeat those checks, what the subset supports, and any
   narrow choices made where the draft leaves grammar details open.

**After this milestone:** add immutable records, variants/exhaustive matching,
vectors and pure closures. Then connect one trusted npm adapter with typed
validation and explicit effects. The banking and adapter walkthroughs are
later integration fixtures, not a requirement for the first commit. Defer
Python, macros, a formatter/patch protocol, proofs and sandboxing. Never treat
a Node wrapper as a sandbox or silently accept unsupported language features.
