# Compiler reference

The Slop 0.6.0 developer preview emits standalone ES modules,
source maps, TypeScript declarations and a build manifest. It requires no
runtime dependencies. Package manifests still use `"language": "0.5"`.
Use Node.js 24 and `npm ci` for development. See
[spec.md](../spec.md) for the wider draft and [learn.md](../learn.md) for examples.

```bash
# Type-check compiler sources
npm run typecheck

# Full compiler suite
npm test

# Run the CLI directly against the arithmetic fixture
node dist/src/cli.js check examples/arithmetic.slop --json
node dist/src/cli.js sexp-view examples/arithmetic.slop
node dist/src/cli.js build examples/arithmetic.slop --out-dir /tmp/slop-lang-arith-out --json

# Run the emitted module directly with Node (standalone, no compiler dependency)
node --enable-source-maps -e '
  import("/tmp/slop-lang-arith-out/arithmetic.mjs").then(async ({ slop }) => {
    console.log("double(9007199254740993n) =", await slop.double(9007199254740993n));
  });
'
```

### Self-hosting compiler

Run `npm run bootstrap` in the source checkout to verify the
[compiler written in Slop](../bootstrap/README.md). The TypeScript compiler
builds the seed, which builds the modular compiler. The modular compiler
then rebuilds itself. The check requires byte-identical output across three
generations on the bootstrap corpus. The final compiler is in
`dist/selfhost/compiler.mjs`; keep its sibling modules together. The
standalone seed is `dist/seed.mjs`. The CLI still uses the TypeScript
compiler: the bootstrap covers a subset of the language.

### Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | Success (including the expected rejection within `demo`) |
| `1` | Failed check, example, challenge or review (including review input errors) |
| `2` | CLI usage error, build/check I/O error (`E_IO`), or existing `--out-dir` (`E_OUTPUT_EXISTS`) |
| `3` | Internal compiler defect (`E_INTERNAL`) |

Under `--json`, structured diagnostics and results are emitted to `stdout`. `slop-lang check` is strictly static and never executes slop-lang code or writes build artifacts.

## Check edits as you work

```sh
slop watch examples/commerce --test
slop watch examples/delivery.slop --json
```

Run one command at a time. `watch` checks a file or package on startup and
again when it changes. Unchanged modules outside the affected dependency
chain can be reused. `--test` runs all examples after a successful check.
`--json` emits one object per observed snapshot with `diagnostics`, `reused`
(module names) and, if examples ran, `tests`. Stop with Ctrl+C. For CI,
use the one-shot `slop check` and `slop test` commands instead.

For unsaved changes, configure an editor to launch `slop lsp --stdio` or
use the [local VS Code extension](../editors/vscode/README.md). The server
reports diagnostics for open documents and supports document formatting.
Open buffers override files on disk in the nearest `slop.json` package.
The server does not run examples or write files.

## Format one module

```sh
slop fmt draft.slop > formatted.slop  # use a different output path
slop fmt draft.slop --check --json    # CI: no source in the report
```

`fmt` never writes to the input. It parses a single file without loading
imports, checking types or executing the program. `--json` returns `ok`,
`diagnostics` and, on success, `changed` and `source`. `--check` omits
`source` and exits 1 with `ok: false, changed: true` for style drift. A
syntax or resource error returns diagnostics and no formatted text.

The [spacing rules](../tools/formatter.slop) are written in Slop. They keep
block indentation and existing line breaks within expressions, indent
continuations two spaces per open `(` or `[`, and distinguish `Vec<Int>`
from `< x y`. The host collapses runs of blank lines, removes outer blank
lines and uses LF with a final newline. It reparses the output and verifies
raw tokens, comments, line boundaries between tokens and block indentation.
This is whitespace formatting, not line wrapping or invalid-layout repair.
Wide rows use batches of at most 4,096 token roles, each with the standard
Slop budget. The source size limit also applies to output. Formatting changes
byte spans and file revisions, so regenerate edit handles and approvals afterwards.

## App builds

`slop build FILE --app FUNCTION --out-dir NEW_DIR` packages one exported
function. For a directory use `slop build PACKAGE --app MODULE.FUNCTION
--out-dir NEW_DIR`. Example from the checkout:

```sh
node dist/src/cli.js test examples/commerce
node dist/src/cli.js build examples/commerce --app checkout.quote --out-dir quote-app
```

This is a **stateless** call, not a session or a state-machine driver. Each
call enters the ordinary checked facade with a fresh budget. The compiler
does not execute examples during `build`. The manifest's `app` object names
`entry`, `browser` and `server`; all app files are hashed as artifacts.
No compiler, npm install, source maps or type declarations are needed at run
time. For custom UIs and services use the ordinary library build instead:
load `import { slop } from './checkout.mjs'` in an ES module and `await
slop.quote(order)` with JS `bigint` fields. Keep all `.mjs` siblings together.

### Browser

Upload the **contents of `quote-app/public/`** to a static host, including
`modules/`. Use HTTP(S) and a JavaScript MIME type for `.mjs`. Relative paths
work under a GitHub Pages project subdirectory. Use a modern browser with
modules, BigInt and JSON.parse reviver `context.source` for numeric literals.
On older engines use tagged integers to avoid rounding. The form starts with
an editable argument shape, not necessarily a valid business input. For example:

```json
[{"subtotal":3500,"discount":500,"tax":600,"premium":true,"remote":true,"blocked":false}]
```

**Run locally** executes in the tab without a backend. All compiled modules
in the package are public if you publish this directory, not just the selected
function. Do not include private rules. Use a server to make authoritative
decisions. This runner is separate from the compiler playground.

### Node HTTP

Copy the **whole output directory** and start `node quote-app/server.mjs`
with Node 24. The server imports the same modules from `public/` but does
not serve any static files. Defaults: `HOST=127.0.0.1`, `PORT=3000`.

```sh
curl -H 'Content-Type: application/json' http://127.0.0.1:3000/invoke \
  -d '[{"subtotal":3500,"discount":500,"tax":600,"premium":true,"remote":true,"blocked":false}]'
```

`POST /invoke` accepts a UTF-8 JSON array of positional arguments (use `[]`
for zero parameters). Both hosts limit input to 1 MiB. Use the facade's record,
array and tagged shapes. Int inputs are safe decimal integer literals without
fraction or exponent, or `{"$int":"9007199254740993"}`. Strings of digits are
still strings. Every Int in the output is tagged, even small ones.

```json
{"ok":true,"value":{"tag":"Ok","value":{"net":{"$int":"3000"},"delivery":{"$int":"549"},"total":{"$int":"4149"}}}}
```

| HTTP | Meaning |
| --- | --- |
| 200 | Returned a Slop value, including a domain rejection such as `Err(Blocked)`. |
| 400 | Invalid JSON, integer, UTF-8, argument array, arity or facade type. |
| 404 / 405 / 413 / 415 | Wrong route, wrong method, oversized body or wrong media type. |
| 422 | Failed precondition or runtime resource limit. |
| 500 | Failed postcondition or internal error. |

Errors use `{"ok":false,"code":"B_TYPE"}` or another stable code, not an
exception trace. The browser displays the same response envelope. These are
preview hosts for trusted workloads, not a public production service. The
HTTP adapter provides no authentication, TLS, rate limiting or isolation.
Budgeted Slop execution still runs on the browser main thread or Node event
loop. For long-running operations use a worker in a custom host.

## Implemented language profile

- **Declarations:** `module <name>`, `export <name>...`, `defn <name> [params] -> <ReturnType> ! pure`
- **Clauses:** optional canonical lower-case UUID `id "..."` (required on exported `defn`), zero or more `requires`, zero or more `ensures` (with `result` in scope), `body` or an experimental decision (`reject` clauses and `accept`)
- **Scalar types:** `Int` (arbitrary-precision `bigint`, bounded by `maxIntBits`), `Bool` (`boolean`), `String` (Unicode scalar strings, bounded by `maxStringScalars`)
- **Expressions:** integer/boolean/RFC 8259 string literals, inline and block-valued `let`, `if` (strictly `Bool` condition, lazy branches), direct forward/recursive named calls, `(f)` zero-argument calls, pure closures and named function values
- **Data and control:** immutable `record` / `enum`, `field` (or dotted local paths), `with`, `Unit`, `Option`, `Result`, `Vec`, `length`, `at`, `vec-push`, `vec-concat`, `vec-slice`, `vec-flatten`, `match`, `cond`, `map`, `filter`, `filter-map`, `fold`, `vec-scan`, `div`, `rem` and executable `example` assertions.
- **Primitives:** `+`, `-` (unary & binary), `*`, `<`, `<=`, `>`, `>=`, `=`, `!=`, `not`, `and`, `or` (≥2 args, short-circuiting), `string-length` (Unicode scalar count), `string-utf8-length` (UTF-8 bytes), `string-append`, `string-join`, `string-split`, `string-segments`, `int-to-string`, `int-abs`, `int-min`, `int-max`, `int-sqrt`
- **Runtime guarantees:** frozen `slop` ES module facade with async-only methods (never throws synchronously), exact arity & runtime type validation (`B_ARITY`/`B_TYPE`), internal & external contract enforcement (`C_REQUIRES`/`C_ENSURES` without leaking input values), shared invocation-scoped fuel/depth/size budgets (`R_FUEL`/`R_DEPTH`/`R_SIZE`) with O(1) V8 `BigInt` preflight, and UTF-16-column Source Map v3 without embedded `sourcesContent`.
- **Reproducible builds:** atomic sibling-directory staging + lockfile; the destination must not already exist (`E_OUTPUT_EXISTS`), byte-for-byte deterministic output, and honest `build-manifest.json` evidence (`static: "pass"`, `examples: "not-run"`, `integration: "not-run"`).

`string-split text separator` returns `Vec<String>`. A non-empty separator
matches literal, non-overlapping occurrences from the left, keeping empty fields.
An empty separator produces one string per Unicode scalar, so splitting `""`
by `""` gives `[]`. The vector limit applies in both cases.

Use `fold f init xs` for a final value and `vec-scan f init xs` for a vector
of running values. Both visit left to right. With `add` defined as integer
addition, `vec-scan add 100 [20, -5]` returns `[120, 115]`. It skips the
initial balance and returns `[]` for no transactions.

`string-segments text delimiters` returns a lossless `Vec<String>`. Each scalar
in the delimiter set is emitted separately; intervening nonempty runs stay
intact. For example, `string-segments "ab,.c" ".,"` is `["ab", ",", ".", "c"]`.
Empty input gives `[]`; no delimiters gives one piece for nonempty input.
Joining with `""` always recovers the input. Unlike `string-split`, the second
argument is a set, not a substring. The normal fuel and vector limits apply.

Use single-line function headers and two-space indentation. Contract predicates
use a restricted pure expression subset: no calls to user functions; `result`
is available in `ensures`. For experimental editing features see [review](review.md) and
[change contracts](changes.md); they are not a stable language specification.

## Headless replay

`slop simulate <file|package-dir> <events.json> [--module NAME]` checks the
project and selects the unique module exporting `init [] -> S`, `update [S, E]
-> S`, `view [S] -> V`. Specify the module name if ambiguous. The four S
positions must agree by language type, including nominal identity. See
[alerts](../examples/alerts.slop) and its [input](../examples/alerts.json).

The host reads an array of events in facade representation. Use plain safe
integer literals or `{"$int":"-123"}` for Int. Output uses the latter form.
The host calls `init`, then `view`, then `update` and `view` per event. Each
call uses a fresh ordinary facade budget, including boundary checks. Nothing
reads a clock or generates events. This is not a limit on the whole input
file or total replay time. Use trusted local data. No examples run.

Stdout is newline-delimited JSON: `{step, view}` at step 0 and after each
successful update, then `{ok, exitCode, module, revision, events}` on success.
For runtime failure, the terminal record includes `ok: false`, `phase`,
`step`, `outcome` and `failureCode`; earlier frames are only partial results.
Invalid programs, protocols or input files can fail before any frame.

## Example fuel

`slop test <file|package-dir> --fuel [--json]` opts into a fresh trace per
example. `fuel.used` counts successful charges, including work inside callees.
`fuel.denied` on exhaustion reports the next request and location separately.
`hotspots` are the top three locations by direct ticks, with the last twelve
function/lambda entry locations on the first observed path to each. Ties
follow execution order. `maxVectorLength` and `maxStringScalars` are the
largest constructed lengths observed, not bytes or peak live memory.
`fuel.vectorCopies` counts existing vector slots copied by successful
`vec-push` (old length, excluding the new item), `vec-concat`,
`vec-slice` and `vec-flatten` (output lengths). A nested vector counts as one slot. The total includes all sites,
not just the three reported `hotspots`, each of which also has its own
`vectorCopies`. This is a logical count, not bytes, allocation counts or
additional fuel. It excludes map/filter/scan output, literals and boundary
conversion. Failed preflights contribute zero. See the
[self-hosting design review](self-hosting.md) for an example.
Tracing does not change limits, test outcomes, or normal `test` output.

## Profile exported calls

```sh
slop profile examples/banking.slop transfer examples/transfers.json
slop profile examples/commerce checkout.quote --generated
slop profile examples/pages.slop collect examples/pages.json --linear pages
```

Use `function` for a file and `module.function` for a package. Supply a
nonempty array of `{ "label": "unique name", "args": [...] }` samples in
[facade form](../examples/transfers.json), or `--generated` where supported.
For `requires`, give explicit in-domain samples. The command checks the source,
then calls the export once per sample through a temporary instrumented facade.
It does not run examples or add profiling exports to `slop build` output.

Each `results[]` row reports a label, outcome and the [fuel counters](#example-fuel)
plus `fuel.maxCallDepth` and `fuel.phases`. Input validation, execution
(including function contracts and callees), and output conversion share a
fresh budget per call. `input + execution + output = used`, even on failure.
`failedPhase` and `failureCode` identify failures; arity errors spend zero.
For example, `simple` in the transfer fixture spends 12 + 107 + 8 = 127 ticks.
The JSON includes the revision, profile and sample digest but not argument or
return values. Labels are visible. Fuel is a work count, not elapsed time.

`Result.Err` is an ordinary `rejection` rather than a runtime failure. A
failure makes the command exit 1 but does not skip subsequent samples.
`--linear PARAM` also requires a [controlled doubling series](changes.md#check-how-work-grows).
Inspect `scaling.points` for the candidate's execution counts and ceilings.
On a ceiling breach, `growth` names the location that contributed the most
work above twice its own prior count, with tick and copy counts for both sizes.
A rejection or exceeded ceiling fails that check even if `failures` is zero.
For two exact vector fold patterns, `scaling.suggestion` also provides a
candidate body to review. It never auto-applies or changes the exit status.

## Compare example costs

```sh
slop costs before/ after/ --summary
slop costs original.slop candidate.slop --max-fuel-increase 10 --max-copy-increase 0
```

Both inputs are checked and executed by the **same** compiler and profile.
Use two files or package directories. Each example gets its own budget.
The unit of measurement is the entire assertion, including setup, helpers,
contracts and equality. This is not elapsed time or the cost of calling the
exported JS facade. Pair it with `slop compare` for behavioural evidence.

- Match by module and decoded label, not position. The expression from its
  first to its last token must be byte-identical, including interior comments
  and whitespace. A different assertion is `changed`, not an optimisation.
  This check does not freeze the implementation of helper functions. Keep
  benchmark inputs in the assertion or independently review their builders.
- `compared` rows passed on both sides. `fuel` and `vectorCopies` give signed
  `delta` (after minus before) and `percent` (null if the baseline is zero).
  Both runs include the same counters and locations as `test --fuel`.
  `changed`, `removed`, `added` and `failed` rows have no deltas. Never
  interpret a partial `R_FUEL` count as the cost of finishing a run.
- Exit 0 requires at least one comparison, coverage of every baseline
  example, and passing runs including additions. Cost increases alone do not
  fail unless a limit is given. Each limit is an inclusive, non-negative
  whole percentage applied **per example**, without rounding or averaging.
  From zero copies, any positive count exceeds a copy limit. `exceeded`
  names the offending metrics. A failed check exits 1; incorrect usage exits 2.
- JSON includes both revision hashes, the compiler version and profile.
  `--summary` drops traces and omits compared rows with no change in either
  metric, counting them as `unchanged`. It does not change the exit status.
