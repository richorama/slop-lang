# Following a change through a package

Run `npm run build` first. Both commands below emit JSON. An exported
function is qualified by its declaring module, including any dots in the
module name. The last dot separates the function name.

## 1. Find the callers

```sh
node dist/src/cli.js impact examples/commerce shipping.fee
```

The direct caller is `checkout.quote`. Both exported functions and four
examples are potentially affected. `impact` accepts private functions too.
It checks the package without running examples, then follows references from
each function back to its callers, including private helpers, recursive groups
and named functions used as values. References in unreachable branches still
count. This is a static list of possible dependencies, not runtime coverage.
It cannot discover JavaScript callers outside the manifest.

## 2. Compare at the public boundary

```sh
trial=$(mktemp -d)
node changebench/run.mjs prepare slop "$trial/candidate"
# First try this unchanged: all five examples pass but the offer is missing.
node dist/src/cli.js compare examples/commerce "$trial/candidate" checkout.quote \
  --generated --change changebench/checkout.change
```

In the candidate's `shipping.slop` replace `if >= net 5000` with
`if or (>= net 5000) (and premium (>= net 3000))` and repeat the comparison.
The unchanged checkout module now returns seven changed successes and 249
identical outcomes in the generated set. All seven value clauses pass.

The key clause in [checkout.change](../changebench/checkout.change) is:

```slop
change checkout.quote
  define net
    - order.subtotal order.discount
  preserve when < net 3000
```

This compares **the whole successful quote** below the threshold, even if a
caller miscalculates the amount sent to `fee`. The request must name the
same qualified target as `compare`. Imported types and predicates are checked
against the original package. `preserve rejection-policy` is structural and
only valid on a `reject`/`accept` decision; `checkout.quote` is an ordinary
`Result` function. With a request, sampled acceptance/rejection transitions,
changed rejections, execution failures and unexercised clauses fail review.

## 3. Interpret the evidence

- Each revision covers `slop.json` and all listed sources. Comparison uses
  checked snapshots and separate generated modules for each revision.
  Target IDs, signatures and referenced data schemas must be compatible.
  `interfaceChanged` concerns the target, **not** the entire package API.
- `impact.before` and `impact.after` describe the selected function, not a
  diff of every function. Comparison runs all examples from each revision;
  a failing candidate example blocks a pass. Without `--change`, differences
  are reported, not automatically classified as mistakes.
- The generated set uses the target bodies and request, not the independent
  scorer. Around derived arithmetic boundaries it varies up to three Boolean
  flags separately. To replay a violation, save a clause's `witness` inside
  a JSON array and pass that filename in place of `--generated`. Unexercised
  clauses still cannot pass on a one-input replay.
- Comparison is read-only. A pass is sampled evidence for that boundary, not
  proof of equivalence, selection of all affected targets or authority to
  publish. `review` and `apply` remain single-file operations.

Run `npm run changebench` to reproduce the correct and faulty controls.
