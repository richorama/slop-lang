const vscode = require('vscode');
const { LanguageClient, TransportKind } = require('vscode-languageclient/node');

let client;
exports.activate = async () => {
  const command = vscode.workspace.getConfiguration('slop').get('executable', 'slop');
  client = new LanguageClient('slop', 'Slop',
    { command, args: ['lsp'], transport: TransportKind.stdio },
    { documentSelector: [{ language: 'slop', scheme: 'file' }] });
  await client.start();
};
exports.deactivate = () => client?.stop();
