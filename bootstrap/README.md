# A self-compiling Slop subset

[seed.slop](seed.slop) takes a Slop source **string** and returns an ES module
as a string. Its tokenizer, recursive expression parser, block translation,
name handling and JavaScript emitter are written in Slop. It is small enough
to compile itself under the reference compiler's default limits.

See [field notes](FINDINGS.md) for measured language limitations, experiments
and the decisions they informed.

## Reproduce it

From the repository root or extracted source archive with Node 24:

```sh
npm ci
npm run bootstrap
```

The command writes the third-generation compiler to `dist/seed.mjs` only
after the checks pass. To try it on our arithmetic fixture:

```sh
node --input-type=module <<'JS'
import { readFile, writeFile } from 'node:fs/promises';
import { slop as compiler } from './dist/seed.mjs';
const source = await readFile('examples/arithmetic.slop', 'utf8');
await writeFile('dist/double.mjs', compiler.compile(source));
const { slop } = await import('./dist/double.mjs');
console.log(slop.double(9007199254740993n)); // 18014398509481986n
JS
```

No compiler library or runtime files accompany `dist/seed.mjs`. You can copy
it elsewhere, import it as an ES module and call `slop.compile(source)`.
Use only trusted, checked sources in the subset below.

## What the check demonstrates

[verify.mjs](verify.mjs) drives the following experiment. It does **not**
supply tokens, a parsed tree, type information or generated code to the seed.

1. The existing TypeScript compiler builds `seed.slop` once, like any other
   module. This produces the initial checked compiler and its runtime.
2. Give that compiler the raw text of `seed.slop`. Save the result as compiler
   **one**. Delete the initial build, including its runtime, from the temp directory.
3. Import **one** and give it the same text to produce **two**. Import **two**
   and repeat to produce **three**. Require identical output bytes across all
   three. The initial TypeScript build is deliberately not part of this equality.
4. Import **three**. Compile [arithmetic](../examples/arithmetic.slop), check
   exact integers, exercise a precondition and break the implementation to
   exercise its postcondition. Compare [probe.slop](probe.slop) with the
   reference compiler on 24 inputs covering records, Unicode, branching,
   recursion and vectors. The reference compiler supplies expected behaviour,
   not the code for these later generations.
5. Change the Slop emitter's `*` translation to `+` in memory. Have **three**
   compile that altered compiler. Have the altered compiler compile the
   **unchanged** arithmetic program. Its `double(7)` must change from 14 to 9.

A separate [scanner check](scanner.mjs) has **three** build a disposable copy
that exports its private tokenizer and location pass. Compare token spellings and kinds,
indentation, UTF-8 byte ranges and Unicode scalar columns on
all `.slop` files in `bootstrap/` and `examples/` with the TypeScript lexer,
plus targeted CRLF, quote, comment and operator cases. This tests lexical
agreement on the corpus, not support for compiling every file in it.

`npm test` runs these checks without saving a compiler. The same tests run
against the extracted source kit in CI. A fixed point is evidence of
self-compilation, not a proof of correctness or feature parity.

## Scope and limits

This is **not** the full production compiler. Treat the seed as an experimental
backend for already checked programs that follow the formatting in the two
fixtures. The ordinary CLI remains the reference implementation.

- One module, function-only exports, one-line `defn` headers, simple parameter
  types (including nested generic arguments), `id`, inline scalar contracts and `body`.
  Blank lines and `;` comments are ignored. `example` blocks are skipped;
  run them with `slop test` separately.
- Inline prefix calls, explicit parentheses for nested calls, vectors, private
  records and dotted access. One-line `let` initializers, `if`, `cond` and the
  specific `match at ...` pattern `Some name` then `None`. No general pattern
  compiler. The parser consumes blocks by expected child count, not layout
  validation. Scanning folds over delimiter-preserving segments; dense token
  lists and deeply nested expressions still have finite budgets.
- `Int` as JS bigint, `Bool`, JSON strings, scalar equality, arithmetic
  (`+`, `-`, `*`), comparisons, boolean operations, `string-split`, `string-segments`, `string-join`,
  `string-append`, `string-length`, `string-utf8-length`, `length`, `at` in the pattern above,
  `vec-push`, `vec-concat`, `map`, `filter`, `vec-scan` and `fold` with named functions.
- No static checking in the seed itself. It erases types, uses synchronous
  functions, and lacks the regular facade validation, structural equality,
  resource accounting, diagnostics, package system and tooling. Unsupported
  input can produce incorrect or invalid JS, rather than a diagnostic. Never
  execute untrusted input. Use ordinary `slop build` for deployment.

`locate` computes spans separately; the emitter does not yet use them for
errors. `node bootstrap/measure.mjs` reports each pass's fuel independently.
Next: report lexical errors, then validate the parser
and typechecker. The current seed emits code while parsing; it does not need
recursive Slop data types or a host-provided syntax tree.
