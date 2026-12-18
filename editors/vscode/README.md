# Slop for VS Code (local preview)

Requires a trusted local workspace, VS Code 1.82+ and a Slop 0.6 CLI on
PATH in the extension host. Check `slop --version` there, or set the user
setting `slop.executable` to its absolute path and reload the window. In WSL,
install the CLI and run the extension on the Linux side.

From the source kit root:

```sh
npm ci --prefix editors/vscode --ignore-scripts
code --extensionDevelopmentPath="$PWD/editors/vscode" "$PWD/examples/commerce"
```

Open `checkout.slop` and `pricing.slop`. Remove `discounted` from the export
line in pricing without saving. The checkout import should be marked in
Problems. Undo, then use **Format Document**. The extension starts `slop lsp
--stdio`; no Marketplace installation, HTTP service or build step is needed.
The extension dependencies are separate from the offline CLI.

Other editors can launch `slop lsp` with standard LSP framing, file URIs,
UTF-16 positions and full-document synchronization. Diagnostics are pushed
for open documents. The closest `slop.json` supplies sibling modules on disk;
open buffers override them until closed. Changes to closed files are picked up
on the next open, change, save or close. Only the open files receive diagnostics;
run `slop check DIR` for the entire package. Syntax errors prevent formatting.
The server does not execute examples or write files. No completion or rename yet.
