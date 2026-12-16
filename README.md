# Graft — Stage 1 Transpiler & Tooling (Draft 0.5)

Zero-dependency TypeScript implementation of the **Graft** draft 0.5 Stage 1 vertical slice:
`.graft` source → lossless span-bearing CST → resolved typed Core IR → standalone ES module (`.mjs`) + Source Map v3 (`.mjs.map`) + TypeScript declaration (`.d.mts`) + `graft-runtime.mjs` + reproducible `build-manifest.json`.

See `spec.md`, `learn.md`, `HANDOVER.md`, and `plan.md` for the full specification and roadmap.

## Quickstart & Repeating All Verification Checks

Requires Node.js 24+ (or 20+ with `node:test`) and devDependencies installed (`npm install`).

```bash
# Type-check compiler sources
npm run typecheck

# Compile and run the full Stage 1 TDD test suite (HANDOVER Checks #1–#6)
npm test

# Run the CLI directly against the arithmetic fixture
node dist/src/cli.js check examples/arithmetic.graft --json
node dist/src/cli.js sexp-view examples/arithmetic.graft
node dist/src/cli.js build examples/arithmetic.graft --out-dir /tmp/graft-arith-out --json

# Run the emitted module directly with Node (standalone, no compiler dependency)
node --enable-source-maps -e '
  import("/tmp/graft-arith-out/arithmetic.mjs").then(async ({ graft }) => {
    console.log("double(9007199254740993n) =", await graft.double(9007199254740993n));
  });
'
```

### Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Source, syntax, scope, type, or contract-form check failure |
| `2` | CLI usage error, host I/O error (`E_IO`), or existing `--out-dir` (`E_OUTPUT_EXISTS`) |
| `3` | Internal compiler defect (`E_INTERNAL`) |

Under `--json`, structured diagnostics and results are emitted to `stdout`. `graft check` is strictly static and never executes Graft code or writes build artifacts.

## Supported Stage 1 Subset

- **Declarations:** `module <name>`, `export <name>...`, `defn <name> [params] -> <ReturnType> ! pure`
- **Clauses:** optional canonical lower-case UUID `id "..."` (required on exported `defn`), zero or more `requires`, zero or more `ensures` (with `result` in scope), mandatory `body`
- **Scalar types:** `Int` (arbitrary-precision `bigint`, bounded by `maxIntBits`), `Bool` (`boolean`), `String` (Unicode scalar strings, bounded by `maxStringScalars`)
- **Expressions:** integer/boolean/RFC 8259 string literals, inline and block-valued `let`, `if` (strictly `Bool` condition, lazy branches), direct forward/recursive named calls, `(f)` zero-argument calls, bare `f` rejected as unsupported function value
- **Primitives:** `+`, `-` (unary & binary), `*`, `<`, `<=`, `>`, `>=`, `=`, `!=`, `not`, `and`, `or` (≥2 args, short-circuiting), `string-length` (Unicode scalar count), `string-append`
- **Runtime guarantees:** frozen `graft` ES module facade with async-only methods (never throws synchronously), exact arity & runtime type validation (`B_ARITY`/`B_TYPE`), internal & external contract enforcement (`C_REQUIRES`/`C_ENSURES` without leaking input values), shared invocation-scoped fuel/depth/size budgets (`R_FUEL`/`R_DEPTH`/`R_SIZE`) with O(1) V8 `BigInt` preflight, and UTF-16-column Source Map v3 without embedded `sourcesContent`.
- **Reproducible builds:** atomic sibling-directory staging + lockfile + no-replace publication (`E_OUTPUT_EXISTS`), byte-for-byte deterministic output, and honest `build-manifest.json` evidence (`static: "pass"`, `examples: "not-run"`, `integration: "not-run"`).

## Narrow Stage 1 Grammar Choices

To keep Stage 1 unambiguous and fail-closed before Stage 2+ features land:

1. **Single-line `defn` headers:** `defn name [p: T, ...] -> R ! pure` must stay on one line; wrapped headers are rejected with `E_SYNTAX`.
2. **Strict two-space indentation:** Tabs outside string literals, bare `\r`, UTF-8 BOMs, invalid UTF-8, and non-2-space indentation shifts are rejected (`E_LEX` / `E_INDENT`).
3. **Explicit `E_UNSUPPORTED` for Stage 2+ features:** `use`, `record`, `enum`, `defadapter`, `example`, `cond`, `match`, `fn`, `field`, `with`, `[...]`, `:field`, `Unit`/`Vec`/`Option`/`Result`/`Fn`/`Cap`/`ForeignError`, `div`/`rem`, and `! [Effect]` are recognized and explicitly rejected with `E_UNSUPPORTED`.
4. **Pure-expression contracts:** `requires` and `ensures` accept only Stage 1 scalar expressions, `let`, `if`, and pure primitives (no calls to user `defn`s); `result` is only in scope inside `ensures`.
