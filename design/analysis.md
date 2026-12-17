# Context and metrics

Both commands check a file or a package **without running it**. They write
JSON, including the checked `revision`. A bad project produces diagnostics
rather than a partial analysis. Use `slop test` for actual behaviour.

## Start with one function

From the source tree after `npm run build` (or substitute the installed `slop`):

```sh
node dist/src/cli.js context examples/commerce shipping.fee --example 'blocked destination'
node dist/src/cli.js context examples/commerce checkout.quote --depth 1 --max-bytes 8192
node dist/src/cli.js context examples/alerts.slop view
```

The first report shows the complete `shipping.fee` and the assertion from
`checkout.slop` that expects a blocked order to be rejected. The caller is
`checkout.quote`. The second command shows that caller and both of its
helpers. Private functions are valid targets too. For a package, always
qualify the target with its module name, even when the module name has dots.

- `target` gives file, 1-based line and checked declaration text. `types`
  includes record and enum declarations named in its signature, including
  through generic and function types, **not** every type used in their fields.
- `callers` are direct function references in reverse. `examples` lists
  potentially affected labels, including through indirect callers. Pin one
  exact label with `--example` to include its declaration as `example`.
  An unrelated or missing label is an error.
- `reachableFunctions` counts the target and every named function reachable
  from it. `affectedFunctions` counts the target and its transitive callers.
  These use the same static references as `impact`, including functions
  passed as values. A reference is not proof of execution. Cycles and shared
  dependencies never duplicate definitions.
- `--depth 0` (default) shows direct interfaces: signatures, IDs, contracts
  and ordered `reject` predicates up to but not including `body` or `accept`.
  Depth N (0–128) requests definitions through N edges, then interfaces one
  edge farther out. This is a reading aid, not a compilable source bundle.
- `--max-bytes` defaults to 16,384. It limits **successful compact UTF-8 JSON
  including its final LF**, not tokens, error messages or compiler memory.
  The target and any pinned example must fit; otherwise the command reports
  the minimum required size and exits 1. Callers, types, direct interfaces and
  example locations precede expansion. Whole items may be omitted; a requested
  definition can fall back to an interface. Check `truncated`, `counts` and
  `dependencies[].form`. `truncated: false` means complete at the **requested
  depth**, not that all reachable code is present.

To compare context sizes, keep target, example and revision fixed, set a
sufficiently generous byte cap and count actual CLI output. For instance:

```sh
for depth in 0 1; do
  node dist/src/cli.js context examples/commerce checkout.quote \
    --example 'blocked destination' --depth "$depth" --max-bytes 65536 | wc -c
done
```

Check both reports for `ok` and `truncated` before comparing. Byte counts
measure payload size, not how much information a reader needs. A useful
maintenance experiment also checks a failing example before a fix, existing
examples afterwards, and independently written checks for preserved behaviour.

## Measure a project or a slice

```sh
node dist/src/cli.js metrics examples/commerce --summary
node dist/src/cli.js metrics examples/commerce --modules pricing,checkout
node dist/src/cli.js metrics examples/alerts.slop --exclude alerts.view --summary
```

`--modules` and `--exclude` are comma-separated module names and qualified
function names respectively. Only exclude helpers you have a reason to omit;
they are not inferred from naming or visibility. The entire project is still
checked. Selectors don't change the revision or rewrite the reference graph.

- `source` counts nonblank, non-comment-only physical lines, retaining
  indentation and inline comments. Each retained line contributes its UTF-8
  bytes plus one LF, even for CRLF input or a missing final newline.
  `production`, `examples` and `excluded` are disjoint. `ids` and standalone
  `bodyMarkers` are **subsets** of production, not additional bytes.
- `complexity.functions` includes closures, scored separately from enclosing
  functions. Count one decision per `if`, tested `cond` case or ordered
  `reject`, and one fewer than the number of arms per `match`. Exclude examples,
  preconditions and postconditions. The score is **1 + direct decisions** per
  function. `total`, `mean`, `median`, `p95` and `max` describe these scores;
  percentiles use nearest rank. Empty selections have no mean or percentiles.
- `withShortCircuits` adds arity minus one for each `and` or `or` to direct
  decisions. `withTraversals` instead adds one per `map`, `fold`, `filter` or
  `filter-map`. Neither adds function baselines or the other adjustment.
- `obligations` counts explicit clauses and examples. Without `--summary`,
  `scores` lists body locations by descending decisions (closures carry the
  enclosing name), and `functions` gives direct caller and dependency counts
  for each named function across the whole checked project.

For checkout, two nested two-arm matches contribute two decisions; pricing
adds one, shipping five. That's eight decisions and three functions, giving
a total score of eleven. These are structural proxies, not control-flow
proofs, execution counts, test coverage or judgements of code quality.
