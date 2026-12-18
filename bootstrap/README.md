# A self-hosting Slop compiler

[compiler.slop](compiler.slop) takes Slop source and produces JavaScript ES
modules. Its scanner, layout, expression and block parsers, symbol tables,
type checks, package coordination and code generator are written in Slop.
The [manifest](slop.json) lists the compiler's 12 modules. The TypeScript
compiler builds a small [seed](seed.slop) once. The seed can compile itself
and build the modular compiler. **The modular compiler then checks and
rebuilds its own sources** without a TypeScript parser, checker or emitter.

The experiment requires byte-identical output across three generations,
including every `.slop` file under `examples/` and directly in `bootstrap/`.
At the first checked fixed point with the package API, this meant 22/22
sources and 34/34 named examples per generation. This is 100% of that
corpus, **not** full language or CLI parity. See the
[field notes](FINDINGS.md) for experiments, limitations and next steps.

## Reproduce it

From the repository root or extracted source archive with Node 24:

```sh
npm ci
npm run bootstrap
```

The command checks the builds and writes the third generation to
`dist/selfhost/`. Keep those sibling modules together. Try a single file:

```sh
node --input-type=module <<'JS'
import { readFile, writeFile } from 'node:fs/promises';
import { slop as compiler } from './dist/selfhost/compiler.mjs';
const source = await readFile('examples/arithmetic.slop', 'utf8');
const js = compiler.compile(source);
if (js.startsWith('ERROR:')) throw Error(js);
await writeFile('dist/double.mjs', js);
const { slop } = await import('./dist/double.mjs');
console.log(slop.double(9007199254740993n)); // 18014398509481986n
JS
```

For a package, supply plain source strings, in any order. No manifest,
parsed trees or library calls are needed by the generated compiler:

```sh
node --input-type=module <<'JS'
import { readFile } from 'node:fs/promises';
import { slop } from './dist/selfhost/compiler.mjs';
const texts = await Promise.all(['checkout', 'pricing', 'shipping'].map(
  name => readFile(`examples/commerce/${name}.slop`, 'utf8')));
const batch = slop['compile-package'](texts);
if (batch.issue.error) throw Error(`${batch.issue.error} in input ${batch.index}`);
console.log(batch.names, batch.code.map(js => js.length));
JS
```

`names` and `code` correspond to the inputs. Write each code string as
`<name>.mjs` alongside its dependencies. The modules export `slop` and an
`examples` array of `{ label, run }` entries. The latter run only on demand.
Failures return no code, an input index and a first issue. Byte locations
can point to the containing declaration rather than the offending token.

**Trusted, independently checked inputs only.** The compiler checks a subset
of Stage 2. It does not fully validate spelling, signatures, nested pattern
coverage, nominal type identity across modules, scoping, contracts or IDs.
Some valid programs are rejected and invalid programs can emit invalid or
incorrect JS. The generated runtime has no facade validation, fuel, depth or
size limits. Use the normal `slop check`, `slop test` and `slop build` for
real deployments. Never execute untrusted generated code.

### How the checked fixed point is tested

[rebuild.mjs](rebuild.mjs) passes raw source strings to `compile-package`,
which collects interfaces, checks dependencies and declarations, then
emits only if the batch passes. Each generation is loaded from a separate
directory. The host compares every output byte and checks example labels
against an independent reference list before executing them. It also:

- Rebuilds the compiler alone with the manifest order reversed.
- Changes one expression or pattern in each compiler module. Both compilers
  must reject the edit with a matching diagnostic code. No partial output
  may escape. Duplicate, missing and cyclic modules are tested separately.
- Changes the multiplication translation in `target.slop`, not the seed.
  The altered compiler must turn `double(7)` into 9 instead of 14.

## The smaller seed and intermediate stages

`npm run bootstrap` also writes `dist/seed.mjs`, `dist/layout.mjs`,
`dist/arena.mjs` and `dist/forms.mjs` for inspecting the stages separately.
Only `seed.mjs` can be copied alone. Its original `slop.compile` has a much
smaller vocabulary and **no static checker**; use the modular compiler above
for the checked experiment. The sections below describe the seed path.

## Inspect source without compiling it

The seed exports `slop.locate(source)`. It returns one array per
physical line, including blank and comment-only lines. For example:

```sh
node --input-type=module <<'JS'
import { slop } from './dist/seed.mjs';
const rows = slop.locate('  "🌍"  01\nnext');
console.log(rows[0][1]);
// { kind: 'E_SYNTAX', raw: '01', 'start-byte': 10n, 'end-byte': 12n,
//   'start-column': 8n, 'end-column': 10n }
console.log(rows[1][0].kind); // name
JS
```

Each entry has the raw spelling, a token kind or error code, zero-based
UTF-8 byte offsets from the beginning of the source, and one-based Unicode
scalar columns within its line. End positions are exclusive. `locate` marks
a bad token **in place** and continues. It recognizes tabs outside strings
and comments (`E_LAYOUT`), leading zeroes and malformed decimal runs or a
lone `:` (`E_SYNTAX`), and unfinished quotes (`E_STRING`). It is not a full
validator: unsupported escapes, invalid names, bare CR, numeric limits and
other malformed inputs can still give misleading results. It does not decode
literal values. The emitter does not use these markers to reject input.
Use `slop check` for authoritative diagnostics.

## Group physical rows into logical lines

[layout.slop](layout.slop) consumes the complete output of `locate`. It skips
empty and comment-only rows, joins rows inside parentheses and brackets,
and enforces two-space child steps and matching dedents. The output is a
flat tree in source order. Each line contains its tokens, indentation in
spaces, a `continued` flag and the index of its parent (`-1n` for a root).

```sh
node --input-type=module <<'JS'
import { slop as scanner } from './dist/seed.mjs';
import { slop as blocks } from './dist/layout.mjs';
import { slop as parser } from './dist/arena.mjs';
const rows = scanner.locate('example "sum"\n  = (+ 1\n       2) 3');
const out = blocks.layout(rows);
console.log(out.lines.map(l => l.parent)); // [-1n, 0n]
console.log(out.lines[1].continued);       // true
console.log(parser.parse(out.lines[1].tokens).root); // 6n
JS
```

On failure, `lines` is empty and `error`, `start-byte` and `end-byte`
identify a single problem. Like the reference layout stage this counts
parentheses and brackets separately. The expression stage is responsible
for catching crossed delimiters. Layout does not check declaration syntax,
parse blocks as expressions or attempt error recovery. The standalone seed
compiler still uses its original block parser for code generation.

## Parse an expression into a flat tree

[arena.slop](arena.slop) is an independent parser stage built by the seed.
It takes one inline expression as a token vector, not a source string. Try it after
`npm run bootstrap`:

```sh
node --input-type=module <<'JS'
import { slop as scanner } from './dist/seed.mjs';
import { slop as parser } from './dist/arena.mjs';
const [row] = scanner.locate('+ n (* 2 n)');
const tree = parser.parse(row);
console.log(tree.root, tree.nodes[tree.root]);
// 6n { kind: 'CallExpr', raw: '', 'start-byte': 0n, 'end-byte': 11n,
//      children: [0n, 1n, 5n] }
JS
```

Indices are zero-based Slop integers. Children precede their parent, in
source order, so a later pass can compute results from left to right.
The parser emits a batch of zero, one or two drafts per token, then joins
them once. A draft records the first index of its subtree and the number
of direct children. This lets the second pass skip whole nested subtrees
while finding child IDs, rather than copying every earlier sibling on append.
The first child of a call is its callee. `f` is a reference; `(f)` is a call.
Atoms retain raw spelling, not decoded values. All byte ranges are half-open
and relative to the original source. On failure `error` is a code, `root`
is `-1n`, `nodes` is empty and the tree range points to the problem.

In addition to literals, references, calls and vectors, the parser handles
inline record construction, `field` and `with`. Constructors store the type
name in `raw`. Each `FieldInit` stores its `:key` and points to the value.
A `FieldExpr` stores its `:key` and points to the target; `WithExpr` lists
the target before its replacements.

This stage does not parse declarations or layout. The seed still emits
JavaScript directly, without passing through this tree.
[arena.mjs](arena.mjs) compares both Slop builds with the reference parser's
inline trees on real files and targeted inputs. Slop now groups continued
rows; the reference tree still identifies the boundaries of expressions
within logical lines in the corpus check. Tests cover selected error codes
and ranges, not complete diagnostic or recovery parity.

## What the seed check demonstrates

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
   reference compiler on 27 inputs covering records, Unicode, branching,
   recursion and vectors. The reference compiler supplies expected behaviour,
   not the code for these later generations.
5. Change the Slop emitter's `*` translation to `+` in memory. Have **three**
   compile that altered compiler. Have the altered compiler compile the
   **unchanged** arithmetic program. Its `double(7)` must change from 14 to 9.

The [scanner check](scanner.mjs) invokes `locate` through both the checked
compiler and **three**. It also exposes the private compile-path tokenizer
in a disposable build. Compare token spellings, kinds, indentation, UTF-8
byte ranges and Unicode scalar columns on all `.slop` files in `bootstrap/`
and `examples/` with the TypeScript lexer. Targeted cases cover CRLF,
escapes, comments, operators, error codes, ranges and recovery. Lexical
agreement does not imply support for compiling every file in the corpus.

`npm test` runs these checks without saving a compiler or parser. The same tests run
against the extracted source kit in CI. A fixed point is evidence of
self-compilation, not a proof of correctness or feature parity.

## Seed scope and limits

Run `slop test bootstrap` to check the stages as one package.
This is **not** the full production compiler. Treat the seed as an experimental
backend for already checked programs that follow the formatting in the two
fixtures. The ordinary CLI remains the reference implementation.

- Explicit `use name [items]` imports from sibling modules, function and record exports, one-line `defn` headers, simple parameter
  types (including nested generic arguments), `id`, inline scalar contracts and `body`.
  Blank lines and `;` comments are ignored. `example` blocks are skipped;
  run them with `slop test` separately.
- Inline prefix calls, explicit parentheses for nested calls, vectors, private
  or exported records and dotted access. One-line `let` initializers, `if`, `cond` and the
  two `match` shapes `Some name` then `None` on `at` or `div`, and
  `Ok name` then `Err name` on a `Result`. No general pattern
  compiler. The parser consumes blocks by expected child count, not layout
  validation. Scanning tracks positions over delimiter-preserving segments; dense token
  lists and deeply nested expressions still have finite budgets.
- `Int` as JS bigint, `Bool`, JSON strings, scalar equality, arithmetic
  (`+`, `-`, `*`), comparisons, boolean operations, `string-split`, `string-segments`, `string-join`,
  `string-append`, `string-length`, `string-utf8-length`, `length`, `at` and `div` in the pattern above,
  `vec-push`, `vec-concat`, `vec-slice`, `vec-flatten`, `map`, `filter`, `vec-scan` and `fold` with named functions.
- No static checking in the seed itself. It erases types, uses synchronous
  functions, and lacks the regular facade validation, structural equality,
  resource accounting, full diagnostics, package system and tooling. Unsupported
  input can produce incorrect or invalid JS, rather than a diagnostic. Never
  execute untrusted input. Use ordinary `slop build` for deployment.

`node bootstrap/measure.mjs` reports each pass's fuel independently. The
examples measure internal work; the exported functions also pay for boundary
validation in the checked build. The public `compile` and `locate` probes
report input, execution and output fuel separately. Four doubling series test
`locate`: increasing the number of ordinary or commented lines, and increasing
the width of one plain or quoted line. Four more probes double the contents
of a single literal while holding its quotes fixed (plain, spaced, escaped
and Unicode payloads). Other probes isolate expression width and
layout height from scanning. See the [field notes](FINDINGS.md) for the
costs of immutable appends, balanced joins and the two-pass parser. The
probes enforce linear copy and fuel ceilings for the measured widths and
continuation heights.

## Whole programs

[forms.slop](forms.slop) reads the actual logical lines and chooses inline
boundaries without a reference parser. After `npm run bootstrap`:

```js
import { slop as seed } from './dist/seed.mjs';
import { slop as layout } from './dist/layout.mjs';
import { slop as forms } from './dist/forms.mjs';
const out = layout.layout(seed.locate('module m\nexample "ok"\n  true'));
if (out.error) throw Error(out.error);
const program = forms['read-program'](out.lines);
console.log(program.decls[1].forms); // Inline, ExampleDecl
```

Each root owns a postorder `forms` array. The last item is the root. A
form has a `kind`, raw `header` words, an inline `expr` arena (root -1
when absent), child form indices and the subtree byte range. `next` is
the next logical line. Errors discard the program and report a byte offset.
The [oracle](forms.mjs) compares the whole representation, not semantic
validity. Patterns, parameter and type syntax are retained as header words.
