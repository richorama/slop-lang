# slop-lang

**Catch the changes you didn’t ask for.**

Slop is a typed language for business rules that people and coding agents
maintain together. It runs the old and new code on the same inputs so you can
see who gets a different price, who gets turned down, and whether that’s what
you intended.

[Try it in your browser](#try-it-in-your-browser) · [Get the CLI](#try-the-developer-preview) · [Learn in Y Minutes](learn.md) · [Agent guide](AGENTS.md)

## Hello, world!

Save this as `hello.slop`:

```slop
module hello

defn greet [name: String] -> String ! pure
  body
    string-join ["Hello, ", name, "!"] ""

example "Hello, world!"
  = (greet "world") "Hello, world!"
```

`greet` returns a string. The `example` calls it and checks the result with
`=`. With `slop` on your PATH, run:

```console
$ slop test hello.slop
pass: Hello, world!
1 passed, 0 failed
```

## A quick tour: who just got free delivery?

You ask your coding agent to lower the free delivery threshold from £50 to
£30 **for premium customers only**. It changes `5000` to `3000` in the
[delivery rule](examples/delivery.slop). Both existing examples pass.

Here’s what changed for two customers with the same basket:

| £30 basket | Before | Agent’s edit | What you asked for |
| --- | ---: | ---: | ---: |
| Premium | £4.99 | Free | Free |
| Standard | £4.99 | **Free** | £4.99 |

### Make the request executable

In Slop, the [change request](examples/premium.change) lives alongside the
code. `preserve when not premium` says every standard customer should pay
exactly what they paid before. `ensure` sets the new premium price. Amounts
are in pence.

```change
change fee
  preserve rejection-policy
  preserve when not premium
  preserve when < subtotal 3000
  ensure when and premium (>= subtotal 3000)
    = after 0
  ensure <= after before
```

[`slop compare`](design/changes.md) generates inputs from the request and
both versions of the code. It finds the £30 standard order even though the
existing tests only cover £25 and £50. It also catches the opposite mistake:
leave the code alone and the £30 premium order still costs £4.99 to deliver.

### Give your agent a smaller job

- **Find the right code.** [`slop context`](design/analysis.md) shows the
  function, its types, its callers and the examples an edit could affect.
- **Edit the calculation without rewriting the rules.** Slop separates
  [`reject` from `accept`](design/decisions.md). The [structural editor](design/review.md)
  can change the fee calculation while keeping the rule against negative
  subtotals intact.
- **Check the result in context.** [`slop demo`](#try-the-developer-preview)
  shows how a correct delivery rule can still give the wrong price when
  checkout passes the subtotal before discounts. A 1p voucher exposes the bug.

Slop compiles pure functions to JavaScript modules with TypeScript declarations.
Run [the same rules in a browser or on Node.js](#one-build-browser-or-server).
This is a developer preview. Generated checks give you concrete examples,
not a proof of correctness.

[![Verify slop-lang](https://github.com/richorama/slop-lang/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/richorama/slop-lang/actions/workflows/ci.yml) · [Sample apps](examples/README.md) · [Compiler reference](design/reference.md) · [Benchmarks](changebench/README.md)

## Give a coding agent its first task

The [agent specification](AGENTS.md) covers the implemented language, not the
wider draft. Both CLI names include it. With the CLI on your PATH, ask the
agent in a new working directory:

> Run `slop guide` and read the result. Implement my program in `.slop`.
> Keep I/O in the browser or Node host. Add boundary and rejection examples, run `slop check`
> and `slop test`, build into a new directory and show me a working invocation.

For agents that read project instructions, `slop guide > AGENTS.md` in a **new**
project saves a copy. Don't overwrite existing instructions. `slop guide --json`
provides `version`, `guide` and `examplesDir` without needing this checkout.

## Try it in your browser

From the source checkout with Node 24 and Python 3:

```sh
npm ci
npm run playground
```

Open [localhost:4173](http://127.0.0.1:4173/). Change `5000` to `3000` and
press **Run**. Read the counterexample, then **Load solution**. The fixed edit
changes 3 fees on 32 generated inputs. Passing is sampled evidence, not proof.

[![slop-lang playground showing two passing examples and a premium £30 basket that still costs 499p to deliver](web/playground.png)](web/README.md)

| Choose | What you can do |
| --- | --- |
| [Challenge](design/changes.md) | Edit a delivery rule, compare revisions and inspect the generated JavaScript and types. |
| [Lessons](learn.md) | Run six short programs, from prefix calls to records, pattern matching and contracts. |
| [Apps](examples/README.md) | Split a bill, calculate a capped bus fare or transfer money between immutable accounts. |

The compiler runs in a browser worker. No code upload or backend. See the
[playground guide](web/README.md) for static hosting and GitHub Pages.

## Try the developer preview

Download the [0.6.0 CLI archive](https://github.com/richorama/slop-lang/releases/download/v0.6.0/slop-lang-0.6.0.tgz)
from the [GitHub preview](https://github.com/richorama/slop-lang/releases/tag/v0.6.0), which also includes the source kit and `SHA256SUMS`.
With Node.js 24 (tested on Linux), run in an empty directory alongside the downloaded `.tgz`:

```sh
npm init -y
npm install --offline --ignore-scripts --no-audit ./slop-lang-0.6.0.tgz
./node_modules/.bin/slop demo
```

No registry release or global install is required. `slop` and `slop-lang`
are the same CLI. The demo works on a temporary copy and **expects** the
middle check to fail:

```text
PASS shipping.fee: local request and 5 application examples pass.
FAIL checkout.quote: caller used subtotal instead of net (checkout.change:8).
     3000p - 1p discount = 2999p: delivery changed from 299p to 0p.
PASS Corrected caller: 7 clauses on 4 named and 256 generated orders.
```

Run `slop guide` for the bundled [coding agent specification](AGENTS.md),
`slop demo --json` for the witness, or `slop --help` for the command
list. The installed package contains `examples/commerce` and the full
[checkout request](changebench/checkout.change). Use only synthetic inputs:
reports include actual values. **Passing is sampled evidence, not proof.**
This is an experimental compiler for trusted local projects, not a sandbox.
See [preview notes](CHANGELOG.md) for limits and compatibility.

## From source

The CLI demo goes one step further. The local shipping rule is correct but
checkout passes the **subtotal instead of the discounted price**. A 1p voucher
on a £30 basket exposes the mistake. The [checkout contract](changebench/checkout.change)
checks the caller, not just the function you edited.

From the repository root or extracted source archive:

```sh
npm ci
npm run demo
node dist/src/cli.js impact examples/commerce shipping.fee
node dist/src/cli.js test examples/commerce
```

### Check edits as you save

```sh
node dist/src/cli.js watch examples/commerce --test
```

Edit `pricing.slop` and save. Slop checks pricing and its caller checkout,
reuses shipping, and runs all five examples if checking succeeds. Leave off
`--test` for checks only. Add `--json` for one report per observed revision.
Stop with Ctrl+C. For feedback **before** saving, start `slop lsp` from an LSP
client or use the [local VS Code extension](editors/vscode/README.md).

The 0.6.0 toolchain still uses `"language": "0.5"` in `slop.json`. See the
[release notes](CHANGELOG.md) for newly reserved names and the
[self-hosting notes](bootstrap/FINDINGS.md) for measurements.

### Understand a change before editing

Which examples could a change to `shipping.fee` affect? What does its caller
pass in? Start with the target and expand only the implementations you need:

```sh
node dist/src/cli.js context examples/commerce shipping.fee --example "blocked destination"
node dist/src/cli.js context examples/commerce checkout.quote --depth 1
node dist/src/cli.js metrics examples/commerce --summary
```

The [analysis guide](design/analysis.md) explains what fits in the default
16 KiB response and how to interpret the scores. Neither command runs code.

### Replay an application without writing a host

[Latency alerts](examples/alerts.slop) takes batches of response times and
changes to the alert threshold. `init` creates the monitor, `update` processes
one event, and `view` lists slow responses. The [input](examples/alerts.json)
produces `OK` → `201ms, 410ms, 201ms` → `410ms` → `OK`.

```sh
node dist/src/cli.js simulate examples/alerts.slop examples/alerts.json
node dist/src/cli.js test examples/alerts.slop --fuel
npm run bench:builders
```

The runner streams JSON lines. Check the **last** line for `ok: true`.
`--fuel` reports which source expressions cost the most in each example.
The [builder benchmark](bench/README.md#builder-fuel) compares complete
assertions, not elapsed time. See the [reference](design/reference.md#headless-replay)
for the protocol.

### One build, browser or server

Turn an exported function into a runnable app without writing any JavaScript.
From the source checkout after `npm run build`:

```sh
node dist/src/cli.js build examples/fares.slop --app fare --out-dir fare-app
```

- **Browser:** `python3 -m http.server 4174 --bind 127.0.0.1 --directory fare-app/public`.
  Open [localhost:4174](http://127.0.0.1:4174/), enter `[15,0]` and click **Run locally**.
  Only static files are served. No API calls or compiler in the browser.
- **Server:** `node fare-app/server.mjs`. In another terminal:

```sh
curl -H 'Content-Type: application/json' -d '[15,0]' http://127.0.0.1:3000/invoke
# {"ok":true,"value":{"tag":"Ok","value":{"$int":"125"}}}
```

Both use the same compiled rule. Try `[32,601]` for a rejected fare, or
`[false,0]` for an invalid argument. Browser code is public; use the server
for private rules and authoritative decisions. For packages, select a qualified
name like `--app checkout.quote`. See [deployment details](design/reference.md#app-builds)
for the wire format and hosting limits.

### Embed it in your own application

Keep HTTP, storage and orchestration in TypeScript. Write the pure decision
in slop-lang. `build` needs a **new** output directory. No compiler or
third-party runtime package is needed by the emitted modules.

```sh
out=$(mktemp -d)/commerce
node dist/src/cli.js build examples/commerce --out-dir "$out"
node --input-type=module - "$out" <<'JS'
import { pathToFileURL } from 'node:url';
const { slop } = await import(pathToFileURL(`${process.argv[2]}/checkout.mjs`));
console.log(await slop.quote({ subtotal: 3500n, discount: 500n, tax: 600n,
  premium: true, remote: true, blocked: false }));
// Before the offer: { tag: 'Ok', value: { net: 3000n, delivery: 549n, total: 4149n } }
JS
```

### Pick a workflow

| I want to… | Start here |
| --- | --- |
| Learn the syntax and host types | [Tutorial](learn.md) · [Implemented subset and exit codes](design/reference.md) |
| Separate rejection rules from the calculation | [Decision interfaces](design/decisions.md) · [Bank transfer](examples/banking.slop) |
| Inspect, review and apply a single-file edit | [Structural editor](design/review.md) · [Generated inputs](design/review.md#generated-inputs) |
| Require a behaviour change | [Executable change requests](design/changes.md) |
| Get focused source or measure decision complexity | [Context and metrics](design/analysis.md) |
| Find affected callers and compare two packages | [Package review walkthrough](design/package-review.md) |
| Understand what's proposed but not implemented | [Language draft](spec.md) |

### What does the evidence show?

`npm run changebench` runs two consecutive maintenance tasks with the same
hand-written edits in strict TypeScript and slop-lang. The independent scorer
gets **identical answers from each pair**, including the mistakes.

| Task | Scoring orders per edit | Faulty edits caught by generated checkout review | Correct controls passed |
| --- | ---: | ---: | ---: |
| Premium delivery | 1,248 | 4/4 | 1/1 |
| Best promotional discount | 4,416 | 5/6 | 1/1 |

The generated review missed the £20 cap. Eight deliberately chosen orders
caught all six faulty edits in task two. This measures the behaviour of the
review workflow on known cases, **not** language superiority, agent productivity
or a general detection rate. Read [ChangeBench](changebench/README.md) for the
controls and [the other benchmarks](bench/README.md) for strict TypeScript
baselines, mutation tests and generator comparisons.

Run `npm test` for the compiler suite. [Build and verify the local archives](RELEASE.md)
with `npm run preview`. Successful [CI runs on main](https://github.com/richorama/slop-lang/actions/workflows/ci.yml)
keep the `slop-lang-preview` artifact for 14 days. The repository is public;
the npm package remains private to prevent accidental publication.

## Licence

slop-lang is distributed under the [MIT License](LICENSE). This covers the
compiler, examples, playground, generated runtime and app hosts. You choose
the licence for your own programs. Keep the MIT notice when redistributing
slop-lang code; the generated `slop-runtime.mjs` includes it.
