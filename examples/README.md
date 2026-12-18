# Sample applications

These are pure, runnable programs. The playground supplies input forms;
the same `.slop` files compile to ordinary modules for a Node host. All money
is in **whole pennies**. No app stores data or calls an external service.

| Program | Input | What to try |
| --- | --- | --- |
| [Bill splitter](split.slop) | `divide 1000 3` | 333p each, one person pays an extra penny. Try zero diners. The postcondition accounts for every penny. |
| [Bus fares](fares.slop) | `fare 16 400` | An adult fare is 250p, but only 200p remains before the daily cap. Try age 15. |
| [Bank transfer](banking.slop) | Two accounts and an amount | Move 300p from A to B. Try an overdraft. The original records never change. |
| [Delivery challenge](delivery.slop) | `fee true 3000` | The original returns `Ok 499`. The [request](premium.change) requires `Ok 0`. Try the [solution expression](premium.expr). |
| [Same offer, less work](premium-budget.change) | Same delivery rule | Both [subtotal first](premium-slow.expr) and [premium first](premium.expr) meet the business rules. Only one stays within the [fuel budget](https://github.com/richorama/slop-lang/blob/main/design/changes.md#put-a-budget-on-an-edit). |
| [Double the pages](pages.slop) | [4, 8, 16 and 32 pages](pages.json) | The fold copies growing prefixes. Can you [keep the result and limit the growth](pages.change)? Try the [one-line edit](pages.expr). |
| [Latency alerts](alerts.slop) | [Recorded events](alerts.json) | CLI only. Replay batches and threshold changes, reporting only slow responses. |
| [Checkout package](commerce/checkout.slop) | A cart, tax, voucher and delivery flags | CLI only. Follow the call from checkout to pricing and shipping with `slop demo`. |

## From a source checkout

Run from the project root with Node 24. `npm run playground` also needs Python 3
for its local HTTP server. Choose **Apps** at `http://127.0.0.1:4173/`.

```sh
npm ci
npm run build
node dist/src/cli.js test examples/split.slop
node dist/src/cli.js test examples/fares.slop
node dist/src/cli.js test examples/banking.slop
node dist/src/cli.js test examples/commerce
node dist/src/cli.js test examples/alerts.slop --fuel
node dist/src/cli.js simulate examples/alerts.slop examples/alerts.json
```

With the CLI archive installed instead, use `./node_modules/.bin/slop` in
place of `node dist/src/cli.js` and prefix `examples/` with `node_modules/slop-lang/`.

## Call the bill splitter from JavaScript

Build into a new directory. A slop-lang `Int` crosses the boundary as a
JavaScript `bigint`. The returned promise resolves to a tagged result.

```sh
out=$(mktemp -d)/split
node dist/src/cli.js build examples/split.slop --out-dir "$out"
node --input-type=module - "$out" <<'JS'
import { pathToFileURL } from 'node:url';
const { slop } = await import(pathToFileURL(`${process.argv[2]}/split.mjs`));
for (const diners of [3n, 0n]) {
  const result = await slop.divide(1000n, diners);
  console.log(result.tag === 'Ok' ? result.value : result.error.tag);
}
// { each: 333n, extraPennies: 1n }
// EmptyTable
JS
```

### Fixed-point arithmetic

Copy [fixed.slop](fixed.slop) into your package, list `"fixed": "fixed.slop"`
in `slop.json` under `modules`, then `use fixed [round-ratio scale-by]`.
`scale-by 1999 1750 10000` returns `Some 350` (17.5% of 1999 minor units).
Results round once to the nearest integer, ties to even. Zero denominators
return `None`; intermediate products must fit the integer budget.
