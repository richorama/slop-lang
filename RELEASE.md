# Building a slop-lang developer preview

[Download the published 0.6.0 developer preview](https://github.com/richorama/slop-lang/releases/tag/v0.6.0).
To reproduce it, use a clean checkout of tag `v0.6.0` rather than the latest
`main`. The build below creates **local** archives only. It does not push,
tag or upload anything. `private: true` prevents accidental npm publication.

## Release plan and acceptance checks

1. **Readable requests.** Typed, input-only definitions and dotted field
   access. Regression tests cover scope, budgets, nested data and replay.
2. **Two paired tasks.** Repeat Commerce 001 with its original scorer. Score
   Commerce 002 from that completed offer. Document the uncapped-discount miss,
   and keep the named and generated evidence separate.
3. **First run.** `slop demo` shows a faulty caller and the fix, using real
   compiler and review commands on a temporary copy. No project is required.
4. **Distribution.** Build the CLI and the source kit from the same inputs.
   Check the source kit in isolation, and test the installed CLI, both aliases
   and generated JS outside the repository.
5. **Editing and self-hosting.** Compare cached and clean checks, exercise
   watch recovery, test both LSP launch forms and check the installed server.
   The suite also compares three compiler generations including the formatter
   and [fixed-point module](examples/fixed.slop). The optional [VS Code
   client](editors/vscode/README.md) is in the source kit, not the CLI.

## Reproduce

Use Linux with GNU tar, Node.js 24 and npm. Development dependencies come
from `package-lock.json`. A first build needs access to those packages or a
populated npm cache. No network is required by the installed CLI.

```sh
npm ci
npm run preview
cd release/slop-lang-0.6.0
sha256sum -c SHA256SUMS
```

[The preview builder](scripts/preview.mjs) packages the current **working tree**,
including matching untracked files. It extracts the source into a temporary
directory, installs the locked dependencies, typechecks, runs `npm test` and
`npm run changebench`, then packs the CLI. Tests also build and exercise the
static playground. Its source is in the source archive, not the CLI. Hosting
uses a [separate manual workflow](web/README.md#publish-to-github-pages).
The preview builder installs the CLI tarball **offline** with lifecycle scripts
disabled and checks both library and `--app` output. Output is copied only after the smoke test
passes. Rebuilding the same version replaces its local files. CI also runs
`npm run bench:builders`, `npm run bench:mutations`, `npm run bench:quotes`,
`npm run bench:changes` and `npm run bench:incremental`.

| File | Audience |
| --- | --- |
| `slop-lang-0.6.0.tgz` | CLI, examples and demo requests. Use the [offline quickstart](README.md#try-the-developer-preview). |
| `slop-lang-0.6.0-source.tar.gz` | Source, tests, docs, benchmark fixtures, scripts and lockfile. Extract with `tar -xzf`, enter the extracted directory and run `npm ci && npm run demo`. |
| `SHA256SUMS` | Integrity check for both archives, not a signature. |

## GitHub Actions

[Verify slop-lang](https://github.com/richorama/slop-lang/actions/workflows/ci.yml)
runs on pushes and pull requests and can be started manually. Successful
`main` builds upload the two archives and `SHA256SUMS` as `slop-lang-preview`
for 14 days. Download and extract the artifact, then run `sha256sum -c SHA256SUMS`
beside the archives. This does not create a GitHub Release or publish to npm.

## Before a public release

- Retain the [MIT licence](LICENSE) in both archives and the copyright and
  permission notice in the generated runtime, including after bundling.
- Review the name, [release notes](CHANGELOG.md), the two `tar -tzf` listings
  and changes to be committed. The source manifest excludes session notes,
  working logs, `.git`, `dist` and `node_modules`.
- Rebuild from the reviewed commit. Verify checksums on the actual downloads.
  A registry release requires a separate decision.
