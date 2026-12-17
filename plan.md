# slop-lang Transpiler & Tooling Implementation Plan (TDD)

Status: Stage 1 active implementation plan, aligned with [spec.md](spec.md) draft 0.5 and [HANDOVER.md](HANDOVER.md).

## 1. Guiding Principles & TDD Workflow

Every layer is built **test-first** using Node's built-in `node:test` runner and `node:assert/strict` with **zero runtime dependencies** (`typescript` and `@types/node` are devDependencies only):

1. **Red:** Write focused unit/integration tests encoding exact `spec.md` rules (including negative diagnostics, spans, and failure codes). Run `npm test` and confirm the new tests fail for the expected reason.
2. **Green:** Implement the smallest clean, spec-faithful code to pass the tests.
3. **Refactor & Verify:** Remove duplication, type-check with `tsc --noEmit`, and run the full test suite before advancing to the next milestone.

All emitted `.mjs`, `.mjs.map`, `.d.mts`, and `slop-runtime.mjs` files MUST be self-contained and independent of the compiler.

## 2. Repository & Package Layout

```text
package.json            # Private ESM package, zero runtime deps, build/test scripts
tsconfig.json           # Strict TypeScript config targeting ES2024 / NodeNext
src/
  diagnostics.ts        # Spans (UTF-8 byte, 1-based line/scalar col, 0-based UTF-16 col), codes, JSON formatting
  profile.ts            # Versioned compiler/runtime budget profile & fuel schedule constants
  lexer.ts              # UTF-8 validation, lossless trivia, RFC 8259 strings, tokens
  cst.ts                # Lossless span-bearing CST node definitions
  parser.ts             # Two-space layout + parenthesized prefix reader -> CST
  ir.ts                 # Resolved, typed Core IR node definitions
  checker.ts            # Two-pass resolver, type/scope/contract-whitelist checker -> Core IR
  sexp-view.ts          # Canonical schema-v1 sexp-view serializer (name-resolved surface tree)
  sourcemap.ts          # Zero-dependency Source Map v3 VLQ generator (UTF-16 columns)
  runtime-template.ts   # Emits standalone slop-runtime.mjs & slop-runtime.d.mts
  codegen.ts            # Core IR -> .mjs, .mjs.map, .d.mts (synchronous internals + async Promise facade)
  build.ts              # Source revision SHA-256, evidence manifest, atomic no-replace directory staging
  cli.ts                # `check <file>` and `build <file> --out-dir <new-dir>` (`--json`, exit codes 0/1/2/3)
test/
  lexer.test.ts         # UTF-8, BOM, CRLF, tabs, RFC 8259 strings, surrogate pairs, spans
  parser.test.ts        # 2-space layout, dedents, comments, inline/block let, (f) vs f, unsupported forms
  checker.test.ts       # Types, forward/recursive calls, shadowing, unused bindings/params, duplicate IDs, contract whitelist
  sexp-view.test.ts     # Schema v1 golden expression views
  runtime-codegen.test.ts # Emitted arithmetic fixture, BigInt > MAX_SAFE_INTEGER, contracts, short-circuiting, tiny budgets
  sourcemap-ts.test.ts  # Non-ASCII source map stack traces + host `.mts` positive/negative `tsc` checks
  build-cli.test.ts     # Reproducibility, no-replace staging, cleanup on failure, CLI `--json` & exit codes
```

## 3. Stage 1 Scope (Exact Supported vs. Rejected Subset)

### Supported in Stage 1
- Top-level: `module <name>`, `export <name...>`, `defn` (single-line header, optional `id "UUID"`, zero or more `requires`/`ensures`, mandatory `body`).
- Types: `Int`, `Bool`, `String`; purity annotation `! pure`.
- Expressions: `Int`/`Bool`/`String` literals, lexical references, direct named calls (forward and recursive), parenthesized prefix calls `(f ...)` and zero-arg `(f)`, layout application lines, inline `let x[: T] = expr` + body, block `let x[: T] =` + init + body, `if cond` + then + else.
- Primitives: `+`, `*`, `-` (unary/binary), `<`, `<=`, `>`, `>=`, `=`, `!=`, `not`, `and`/`or` (≥2 args, short-circuiting), `string-length` (Unicode scalars), `string-append`.
- Contracts: `requires` / `ensures` whitelist (literals, parameter refs, `result` in `ensures` only, `let`, `if`, total primitives; no user calls, even pure ones).
- Runtime & Build: synchronous internal functions sharing one invocation budget (fuel ticks, bit-work charges, O(1) V8 `BigInt` preflight, string scalar limit, call depth); Promise-returning frozen `slop` facade (no synchronous throws); Source Map v3 (UTF-16 columns); `.d.mts` declarations; reproducible atomic no-replace directory publication + `build-manifest.json`.

### Explicitly Rejected in Stage 1 (`E_UNSUPPORTED`)
- `use`, `record`, `enum`, `defadapter`, `example`.
- `Unit` / `unit`, `Option`, `Result`, `Vec`, `Fn`, `Cap`, `ForeignError`, `div`, `rem`, `length`, `at`, `vec-push`, `vec-concat`, `map`, `fold`.
- `cond`, `match`, `fn`, vectors `[...]`, `field`, `with`, keywords `:field`, nonempty effect sets `! [...]`.

## 4. TDD Milestones (Stage 1 Vertical Slice)

### Milestone 1.1 — Project Scaffold, Diagnostics & Profile
- **Tests first:** Span conversions (UTF-8 byte offsets, 1-based line & Unicode scalar column, 0-based UTF-16 column across ASCII, CRLF, 2/3-byte UTF-8, and 4-byte emoji / escaped surrogate pairs); diagnostic JSON schema; finite budget profile validation.
- **Implementation:** `package.json`, `tsconfig.json`, `.gitignore`, `src/diagnostics.ts`, `src/profile.ts`.

### Milestone 1.2 — Lossless Lexer & Two-Space Layout CST Parser
- **Tests first:**
  - Reject BOM, invalid UTF-8, bare CR, tabs outside strings, unescaped control chars `U+0000`–`U+001F`, unpaired surrogates, bad indentation/dedents, wrapped `defn` headers, `(1)` invalid call, duplicate/misordered `defn` clauses, `! []`.
  - Accept CRLF/LF, blank/comment lines, escaped surrogate pairs (`\ud83d\ude00` -> 1 scalar), hyphenated names, `-0`, `-` vs `-1`, bare `f` vs `(f)`, inline and block `let`, multiline parenthesized calls, lossless comment/trivia preservation.
  - Reject Stage 2+ forms (`use`, `record`, `enum`, `defadapter`, `example`, `cond`, `match`, `fn`, `[...]`, `:field`) explicitly with `E_UNSUPPORTED`.
- **Implementation:** `src/lexer.ts`, `src/cst.ts`, `src/parser.ts`.

### Milestone 1.3 — Two-Pass Resolver, Type/Contract Checker, Core IR & `sexp-view`
- **Tests first:**
  - Forward calls & mutual/direct recursion; exact arity & parameter/return types; Bool conditions; branch type agreement; `let` initializer checked before body (`let` name absent from initializer).
  - Errors: duplicate declaration names & duplicate UUIDs (with `relatedSpans` for both declarations), missing UUID on exported `defn`, invalid UUID format, shadowing, reserved word binding, unbound name in unused private function, unused local (`E_UNUSED_BINDING`), `result` in `requires` or bound in `let`, pure user helper called from `requires`/`ensures` (`E_CONTRACT_FORM`).
  - Warnings: unused parameter.
  - Golden `sexp-view` schema-v1 renderings for scalar expressions.
- **Implementation:** `src/ir.ts`, `src/checker.ts`, `src/sexp-view.ts`.

### Milestone 1.4 — Standalone Runtime, Source Maps & JS/TS Codegen
- **Tests first (covers `HANDOVER.md` Checks #1, #3, #5):**
  - Build and `import()` the emitted `arithmetic.mjs` fixture (`double` on `9007199254740993n` -> `18014398509481986n`).
  - Facade rejects JS `number` (`B_TYPE`), wrong arity (`B_ARITY`), unpaired surrogate string (`B_TYPE`) via rejected Promise with **zero synchronous throw**.
  - Precondition failure (`0n` -> `ContractFailure` / `C_REQUIRES`), postcondition failure (buggy body `+ value 2` with `3n` -> `ContractFailure` / `C_ENSURES`), no leaked input values in error messages.
  - Internal-call contracts enforced; postconditions skipped on terminal failure; `if` branch laziness; `and`/`or` short-circuiting; inline & block `let`; recursion.
  - Tiny shared budgets: recursive helper chains hit `R_FUEL` / `R_DEPTH` without resetting across calls; oversized `BigInt` (`>= 1n << maxIntBits`) and oversized `string-append` / multiplication preflight reject with `R_SIZE` / `R_FUEL` before allocating.
  - Source maps: Node stack trace with `--enable-source-maps` maps back to `.slop` line & column even after multi-byte non-ASCII characters (including 4-byte emoji before the mapped expression).
  - TypeScript `.d.mts` consumer check: run `tsc --noEmit` on positive and `@ts-expect-error` negative `.mts` fixtures covering hyphenated exported function names, `bigint` vs `number`, Promise return types, and argument arity.
- **Implementation:** `src/runtime-template.ts`, `src/sourcemap.ts`, `src/codegen.ts`.

### Milestone 1.5 — Reproducible Atomic Build, Evidence Manifest & CLI
- **Tests first (covers `HANDOVER.md` Checks #2, #4, #6):**
  - `check <file> [--json]` never executes divergent source bodies, never writes files, outputs valid JSON diagnostics with exit code `0` or `1`, records static evidence only (`examples: "not-run"`, `integration: "not-run"`).
  - `build <file> --out-dir <new-dir> [--json]` stages in a sibling temp directory, publishes atomically with no-replace locking, cleans staging on failure, refuses an existing `--out-dir` (`E_OUTPUT_EXISTS`) without modifying it.
  - Two independent builds from identical locked inputs produce **byte-for-byte identical** outputs (including `build-manifest.json` and source maps).
  - CLI exit codes: `0` success, `1` source/check failure, `2` usage/I/O error, `3` internal defect.
- **Implementation:** `src/build.ts`, `src/cli.ts`, and `README.md` documenting commands, Stage 1 subset, and verification steps.

## 5. Post-Stage-1 Roadmap (Deferred Until Stage 1 Checks Pass)

- **Stage 2 — Data, Closures & Examples:** Immutable nominal `record`/`enum`, `field`/`with`, exhaustive/reachability-checked `match`, `cond`, `Vec<T>` (`length`, `at`, `vec-push`, `vec-concat`, `map`, `fold`), `Unit`, `Option<T>`, `Result<T, E>`, `div`/`rem`, pure `fn` closures, `example` runner (`slop-lang test --json`), multi-module `slop.json` packages.
- **Stage 3 — Trusted npm Adapter Interop:** `defadapter`, effect checking with multi-`Cap<I>` `K`, sequential `async`/`await` lowering, `bindAdapter(descriptor, operationTable)` with `WeakMap` registry + RFC 8785 schema digests, `ForeignError.Rejected` / `ForeignError.InvalidOutput`, host integration suite (`HANDOVER.md` Check #7).
- **Stage 4 — Agent Tooling & Evaluation:** Canonical formatter from lossless CST, focused `--view interface` / expression inspections with RFC 8785 interface fingerprints, revision-bound single-file structural patches (`slop-lang patch`), and pre-registered comparative evaluation against TypeScript and a typed Lisp.
