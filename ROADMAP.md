# 0.6 · short feedback loops

The release goal is to edit a real Slop package, see accurate feedback in the
terminal or editor, and deliver the same rules to a browser and a server.
A milestone is complete only with runnable evidence. Preserve 0.5 packages.

- [x] Terminal: `watch` checks files/packages, optionally tests, survives bad
  saves, and offers machine-readable results. Measure incremental checking on
  the self-hosted compiler; compare cached results with clean checks.
- [x] Editor: helpful name diagnostics, stdio Language Server Protocol (LSP)
  diagnostics and formatting, and a local VS Code client. Test real messages.
- [x] Language and tooling: exercise more Slop tooling in the self-hosted
  compiler, extend the pure library for practical use, and record findings.
- [x] Delivery: test generated hosts, playground and installed tools. Run the
  paired change benchmarks, document the separate independent-agent evaluation
  protocol; never present seeded changes as independent agent outcomes.
- [x] Release: update docs, guides and versions; run the gates in RELEASE.md
  from a clean commit, install locally and distribute checksummed 0.6.0 assets.

[v0.6.0 developer preview](https://github.com/richorama/slop-lang/releases/tag/v0.6.0) · [CI verification](https://github.com/richorama/slop-lang/actions/runs/50319970600)

The CLI and source archives from the clean local build of `32f387f` matched
CI byte for byte. Both downloads passed the published SHA-256 checks.

Not a claim of complete compiler parity, stable language semantics, editor
marketplace publication or npm registry distribution. Keep these boundaries
visible in the release notes. Independent agents require a separate runner.
