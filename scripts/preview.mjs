// Create local release candidates from the working tree, without relying on
// tracked-file state. Requires Node 24, npm and GNU tar. Never publishes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const name = `${pkg.name}-${pkg.version}`;
const temp = await fs.mkdtemp(path.join(tmpdir(), 'slop preview '));
const source = path.join(temp, name);
const artifacts = path.join(temp, 'artifacts');
const cli = `${name}.tgz`, archive = `${name}-source.tar.gz`;
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

async function buildSource() {
  const allowed = ['LICENSE', 'package.json', 'package-lock.json', 'tsconfig.json', '.gitignore', '.github/workflows/ci.yml', '.github/workflows/pages.yml',
    'ROADMAP.md', 'editors/vscode/*.{json,cjs,md}',
    'README.md', 'AGENTS.md', 'CHANGELOG.md', 'RELEASE.md', 'spec.md', 'learn.md', 'scripts/preview.mjs', 'scripts/site.mjs', 'scripts/formatter.mjs', 'tools/formatter.slop',
    'hosts/*.{html,mjs}', 'web/*.{md,html,css,js,png}', 'examples/README.md', 'test/playground.test.mjs',
    'src/*.ts', 'test/*.test.ts', 'design/*.md', 'design/decisions.test.ts', 'design/tsconfig.json',
    'bootstrap/*.{md,slop,mjs,json}', 'bench/*.{md,mts,mjs}', 'changebench/**/*.{md,mts,mjs,change,expr,json}', 'examples/**/*.{slop,change,expr,json}'];
  const files = await Array.fromAsync(fs.glob(allowed, { cwd: root }));
  for (const file of files) assert.ok((await fs.lstat(path.join(root, file))).isFile(), file);
  run(root, 'tar', '--format=gnu', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner',
    `--transform=s,^,${name}/,`, '-czf', path.join(artifacts, archive), '--', ...files.sort());
  run(temp, 'tar', '-xzf', path.join(artifacts, archive));
  console.log('Testing extracted source…');
  run(source, 'npm', 'ci', '--prefer-offline', '--no-audit', '--no-fund');
  run(source, 'node', '--check', 'editors/vscode/extension.cjs');
  run(source, 'npm', 'run', 'typecheck');
  const suite = run(source, 'npm', 'test');
  console.log(suite.trim().split('\n').slice(-8).join('\n'));
  console.log(run(source, 'npm', 'run', 'changebench'));
  // Keep installation, demo and the first runnable example in the CLI archive.
  // Trim the disposable copy, never the source archive or the working tree.
  const readme = path.join(source, 'README.md');
  const [quickstart, guide] = (await fs.readFile(readme, 'utf8')).split('## From source');
  assert.ok(quickstart && guide);
  const offline = quickstart.slice(quickstart.indexOf('## Try the developer preview'));
  assert.ok(offline.startsWith('## Try the developer preview'));
  const hello = quickstart.match(/^## Hello, world!\n[\s\S]*?(?=^## )/m)?.[0];
  assert.ok(hello);
  await fs.writeFile(readme, '# slop-lang\n\n' + pkg.description + '.\n\n' + offline + hello + 'The separate source archive includes the language guides, tests and benchmarks.\n');
  run(source, 'npm', 'pack', '--silent', '--pack-destination', artifacts);
}

async function smokeTest() {
  console.log('Installing the CLI tarball offline…');
  const app = path.join(temp, 'consumer');
  await fs.mkdir(app);
  await fs.writeFile(path.join(app, 'package.json'), '{"private":true}');
  run(app, 'npm', 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', path.join(artifacts, cli));
  const installed = path.join(app, 'node_modules', pkg.name);
  const licence = await fs.readFile(path.join(root, 'LICENSE'), 'utf8');
  for (const dir of [source, installed]) {
    assert.equal(await fs.readFile(path.join(dir, 'LICENSE'), 'utf8'), licence);
  }
  const slop = (...args) => run(app, path.join(app, 'node_modules/.bin/slop'), ...args);
  assert.equal(slop('--version').trim(), pkg.version);
  assert.equal(JSON.parse(run(app, 'node_modules/.bin/slop-lang', '--version', '--json')).version, pkg.version);
  assert.match(slop('--help'), /demo/);
  const readme = await fs.readFile(path.join(installed, 'README.md'), 'utf8');
  const greeting = readme.match(/```slop\n(module hello\n[\s\S]*?)```/);
  assert.ok(greeting);
  await fs.writeFile(path.join(app, 'hello.slop'), greeting[1]);
  assert.ok(readme.includes(`$ slop test hello.slop\n${slop('test', 'hello.slop')}`));
  const input = [{ id: 1, method: 'initialize', params: { capabilities: {} } },
    { id: 2, method: 'shutdown' }, { method: 'exit' }].map(message => {
    const json = JSON.stringify({ jsonrpc: '2.0', ...message });
    return `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
  }).join('');
  const session = execFileSync(path.join(app, 'node_modules/.bin/slop'), ['lsp', '--stdio'],
    { cwd: app, input, encoding: 'utf8', timeout: 10000 });
  assert.match(session, /"documentFormattingProvider":true/);
  assert.match(session, /"id":2,"result":null/);
  const guide = JSON.parse(slop('guide', '--json'));
  assert.equal(guide.version, pkg.version);
  assert.equal(guide.guide, await fs.readFile(path.join(source, 'AGENTS.md'), 'utf8'));
  assert.equal(guide.examplesDir, path.join(installed, 'examples'));
  await fs.writeFile(path.join(app, 'draft.slop'), 'module   draft');
  assert.equal(slop('fmt', 'draft.slop'), 'module draft\n');
  const example = name => path.join(guide.examplesDir, name);
  const profiled = JSON.parse(slop('profile', example('banking.slop'), 'transfer', example('transfers.json')));
  assert.ok(profiled.ok && profiled.results[0].fuel.phases.output > 0);
  const pages = example('pages.slop');
  const { handle } = JSON.parse(slop('inspect', pages, 'collect'));
  const edit = JSON.parse(slop('review', pages, 'collect', handle, example('pages.expr'), example('pages.json'),
    '--change', example('pages.change')));
  assert.ok(edit.approval && edit.contract.scaling.ok);
  const alerts = example('alerts.slop');
  assert.ok(JSON.parse(slop('test', alerts, '--fuel', '--json')).results[0].fuel.used > 0);
  const frames = slop('simulate', alerts, path.join(guide.examplesDir, 'alerts.json')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(frames[2].view, '410ms');
  assert.equal(frames.at(-1).ok, true);
  assert.match(slop('demo'), /PASS Corrected caller/);
  const report = JSON.parse(slop('demo', '--json'));
  assert.ok(report.ok && !report.broken.ok && report.fixed.generatedPassed);
  assert.equal(report.broken.witness.before.delivery.$int, '299');
  assert.equal(report.broken.witness.after.delivery.$int, '0');
  const commerce = path.join(installed, 'examples/commerce');
  assert.equal(JSON.parse(slop('test', commerce, '--json')).passed, 5);
  assert.deepEqual(JSON.parse(slop('impact', commerce, 'shipping.fee')).directCallers, ['checkout.quote']);
  const stats = JSON.parse(slop('metrics', commerce, '--summary'));
  assert.equal(stats.complexity.decisions, 8);
  const focused = JSON.parse(slop('context', commerce, 'shipping.fee', '--example', 'blocked destination'));
  assert.equal(focused.revision, stats.revision);
  assert.equal(focused.example.file, 'checkout.slop');
  assert.equal(focused.truncated, false);
  slop('build', commerce, '--app', 'checkout.quote', '--out-dir', 'deployment');
  const { invoke } = await import(pathToFileURL(path.join(app, 'deployment/public/invoke.mjs')).href);
  const { server } = await import(pathToFileURL(path.join(app, 'deployment/server.mjs')).href);
  assert.equal(server.listening, false);
  const quote = await invoke('[{"subtotal":3500,"discount":500,"tax":600,"premium":true,"remote":true,"blocked":false}]');
  assert.equal(JSON.parse(quote.body).value.value.total.$int, '4149');
  slop('build', commerce, '--out-dir', 'out');
  for (const runtime of ['out/slop-runtime.mjs', 'deployment/public/modules/slop-runtime.mjs']) {
    assert.ok((await fs.readFile(path.join(app, runtime), 'utf8')).includes(licence), runtime);
  }
  const { slop: checkout } = await import(pathToFileURL(path.join(app, 'out/checkout.mjs')).href);
  assert.deepEqual(await checkout.quote({ subtotal: 3500n, discount: 500n, tax: 600n, premium: true, remote: true, blocked: false }),
    { tag: 'Ok', value: { net: 3000n, delivery: 549n, total: 4149n } });
}

try {
  await fs.mkdir(artifacts);
  await buildSource();
  await smokeTest();
  const sums = [];
  for (const file of [cli, archive]) {
    const hash = createHash('sha256').update(await fs.readFile(path.join(artifacts, file))).digest('hex');
    sums.push(`${hash}  ${file}`);
  }
  await fs.writeFile(path.join(artifacts, 'SHA256SUMS'), sums.join('\n') + '\n');
  const out = path.join(root, 'release', name);
  await fs.cp(artifacts, out, { recursive: true });
  console.log(`Verified local preview: ${out}\n${sums.join('\n')}`);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
