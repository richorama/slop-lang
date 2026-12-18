# slop-lang preview notes

## 0.6.0 — Short feedback loops

This is a developer preview. Keep `"language": "0.5"` in `slop.json`;
0.6.0 is the toolchain version. Check the new reserved names below, then
rebuild generated modules and their runtime together.

- `slop watch FILE_OR_DIR --test` checks saves and reruns all examples on
  successful checks. Package checks reuse unchanged modules and invalidate
  their callers when dependencies change. `--json` streams one report per line.
- `slop lsp` provides diagnostics and formatting for unsaved files, including
  package imports. The source kit contains a local VS Code client. Name errors
  suggest a unique close spelling when available.
- `examples/fixed.slop` provides opt-in signed ratios and fixed-point scaling
  with nearest-even rounding. Zero denominators return `None`.
- The self-hosted compiler rebuilds 25 sources including the formatter, with
  45 named examples in each of three byte-identical generations. This covers
  the test corpus, not the entire language or CLI.

- `slop fmt FILE` prints formatted source. `--check` detects style drift
  without writing files. Slop plans spacing; the host reparses and checks
  tokens, comments and block layout before returning output.

- `slop profile` separates exported call fuel into input, execution and output.
  `--linear PARAM` and `expect scaling linear by PARAM` check execution work
  on doubled inputs. Try **Double the pages** in the playground.

- `slop costs` compares named example fuel and vector copies across revisions.
  `.change` requests can add `limit fuel-increase 15%` or `limit copy-increase 0%`
  to gate reviews per affected example. Try the new **Same offer, less work**
  playground challenge. Application syntax and runtime budgets are unchanged.

- New reserved primitives `vec-flatten batches` (join one level in order)
  and `vec-slice xs first next` (clamped, end-exclusive range). Rename
  conflicting bindings. Both report copied slots in `test --fuel`.

- New reserved primitive `vec-scan f init xs` collects each updated accumulator
  without repeatedly copying a growing vector. Like `fold`, not for contracts.
- New reserved primitive `string-utf8-length text` counts encoded bytes,
  distinct from `string-length` (Unicode scalars). Rename conflicting bindings.
- `npm run bootstrap` verifies a self-compiling Slop subset and writes the
  modular compiler to `dist/selfhost/compiler.mjs` and seed to `dist/seed.mjs`. See `bootstrap/README.md` in the
  source archive. The regular CLI still uses the TypeScript compiler.
- The seed scanner now folds over runs instead of recursing per character.
  New reserved primitive `string-segments text delimiters` keeps the separators.
  See `bootstrap/FINDINGS.md` for the measurements and tradeoffs.
- New reserved primitive `string-split text separator` returns `Vec<String>`.
  Use an empty separator for Unicode scalars. Rename conflicting bindings.

## 0.5.0-stage2.4 — 2026-12-17

- `slop build --app FUNCTION` emits a static browser runner and a Node 24
  HTTP endpoint sharing the same compiled modules and exact-integer JSON.
  Use `MODULE.FUNCTION` for a package. Ordinary library builds are unchanged.
- The bundled agent guide explains both hosts. The generated server defaults
  to loopback; static browser builds expose compiled rules. Trusted use only.

## 0.5.0-stage2.3 — 2026-12-17

- `slop context` returns a checked function, signature types, callers,
  affected examples and dependency interfaces. Pin an example, expand
  dependency bodies by depth or cap the successful JSON response in bytes.
- `slop metrics` measures source size, branch distribution, obligations and
  direct references. Select modules or explicitly exclude a named helper.
- Both commands are read-only and revision-bound. They do not run examples.
  No syntax, runtime or package language changes.

## 0.5.0-stage2.2 — 2026-12-17

- Replay typed state machines with `slop simulate` and see per-example
  hotspots with `slop test --fuel`. Try the bundled `alerts` example.
- Build immutable results in linear work with `filter`, `filter-map` and
  `string-join`. Format exact integers with `int-to-string`; use `int-abs`,
  `int-min`, `int-max` and optional floor root `int-sqrt`.
- These eight primitive names are now reserved. Rename conflicting bindings.
  No budget increases or automatic rewrites of `vec-push` or `string-append`.
  Rebuild emitted modules and runtime together. Package language remains `0.5`.
- Use decimal integer literals (no fraction or exponent) for JSON inputs or
  `{"$int":"..."}` for larger integers. The CLI rejects rounded fractions.

## 0.5.0-stage2.1 — 2026-12-17

**Can a correct change to one function still produce the wrong checkout?**
Run `slop demo` to see an order that exposes a caller mistake, then see the
corrected application pass the same request. This developer preview targets
Node 24 on Linux. No registry install is assumed.

- Compile pure modules and packages with records, enums, matching, examples,
  contract checks, ordered rejection rules and a standalone typed JS facade.
- Inspect a function, review a replacement, and apply a revision-bound edit
  in one file. Trace possible callers and compare two packages read-only.
- Specify an edit using `preserve` and `ensure`. Define typed intermediate
  values from the inputs; use `order.subtotal` for a checked field projection.
- Reproduce two maintenance tasks in strict TypeScript and slop-lang. Named
  inputs catch a missing discount cap that automatic sampling misses.

**Compatibility:** source syntax, reports, generated output and review handles
are experimental. Regenerate inspections and approvals after upgrading. The
compiler implements a pure subset of draft 0.5 plus experimental extensions,
not the full effects, adapters or editing design. Reviews execute trusted code
and can expose inputs. A passing sample does not establish correctness.
