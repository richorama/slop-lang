// Build a self-contained project site. No checkout or Node APIs at runtime.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { generateRuntimeMjs } from '../dist/src/runtime-template.js';

const root = new URL('../', import.meta.url);
const read = file => fs.readFile(new URL(file, root), 'utf8');
const site = new URL('dist/site/', root);
const write = (file, text) => fs.writeFile(new URL(file, site), text);
await fs.rm(site, { recursive: true, force: true });
await fs.mkdir(new URL('compiler/', site), { recursive: true });
for (const file of ['index.html', 'style.css', 'app.js', 'worker.js', 'run.js']) {
  await write(file, await read(`web/${file}`));
}
for (const name of ['lexer', 'parser', 'checker', 'diagnostics', 'ir', 'codegen', 'sourcemap', 'profile',
  'format', 'change-core', 'cost-core', 'references', 'edit-error', 'sexp-view', 'behaviour', 'scaling', 'data', 'outcomes', 'generate-samples', 'relations']) {
  const js = await read(`dist/src/${name}.js`);
  assert.doesNotMatch(js, /from "node:/);
  await write(`compiler/${name}.js`, js.replace(/^\/\/# sourceMappingURL=.*$/m, ''));
}
await write('slop-runtime.mjs', generateRuntimeMjs());
const formatter = await read('dist/src/formatter.mjs');
await write('compiler/formatter.mjs', formatter.replace('"./slop-runtime.mjs"', '"../slop-runtime.mjs"'));
const tutorial = await read('learn.md');
const lessons = tutorial.split(/^## /m).slice(1).filter(section => section.includes('```slop\n')).map(section => {
  const [, title, intro, source, prompt] = section.match(/^(.+)\n\n([\s\S]*?)\n\n```slop\n([\s\S]*?)```\n\n\*\*Try:\*\* ([^\n]+(?:\n[^\n]+)*)/);
  const name = source.match(/^module (\w+)/)[1];
  return { id: `lesson-${name}`, title, intro: intro.replaceAll('`', '').replaceAll('\n', ' '), source, prompt: prompt.replaceAll('\n', ' ') };
});
assert.equal(lessons.length, 6);
const source = await read('examples/delivery.slop');
const request = await read('examples/premium.change');
assert.equal(lessons.at(-1).source, source);
assert.ok(tutorial.includes('```change\n' + request + '```'));
async function withExpression(file) {
  const expression = (await read(file)).trimEnd().replaceAll('\n', '\n    ');
  const candidate = source.replace(/(?<=  accept\n    )[^]*?(?=\n\nexample)/, expression);
  assert.notEqual(candidate, source);
  return candidate;
}
const fixed = await withExpression('examples/premium.expr');
const challenge = { id: 'delivery', title: 'Delivery challenge', source, request, requestName: 'premium.change', fixed,
  intro: 'Make delivery free from £30 for premium customers only. Keep the £50 threshold for everyone else.',
  prompt: 'The original passes both examples but misses the offer. Edit the condition under accept, then run again.' };
const budget = { id: 'budget', title: 'Same offer, less work', baseline: source, fixed,
  source: await withExpression('examples/premium-slow.expr'),
  request: await read('examples/premium-budget.change'), requestName: 'premium-budget.change',
  intro: 'The discount works, but one example takes too much work. Fuel counts runtime operations, not milliseconds.',
  prompt: 'Keep each example within 15% of the original delivery rule. Try changing the order of the two checks inside “and”.' };
assert.ok(budget.request.startsWith(request));
const pages = await read('examples/pages.slop');
const scaling = { id: 'scaling', title: 'Double the pages', source: pages, sourceName: 'pages.slop', target: 'collect',
  fixed: pages.replace('fold append [] pages', (await read('examples/pages.expr')).trim()),
  request: await read('examples/pages.change'), requestName: 'pages.change', samples: await read('examples/pages.json'),
  intro: 'Combine pages in order. Each time the input doubles, the function should use at most twice as much fuel.',
  prompt: 'Follow the line links to find what grows, then try the suggested expression in collect. Check both work and values.' };
assert.notEqual(scaling.source, scaling.fixed);
const apps = [
  { id: 'split', title: 'Split a bill', intro: 'Divide the bill fairly. Each person pays the base share; the first few pay one extra penny.',
    prompt: 'Try a 1p bill for three diners, or set the table size to zero.', fn: 'divide', fields: [['Bill (p)', 1000], ['People', 3]] },
  { id: 'fares', title: 'Bus fare calculator', intro: 'Charge 250p per ride, half price for under-16s. Nobody pays more than 600p a day.',
    prompt: 'Try ages 15 and 16 with 400p spent. What happens at 601p?', fn: 'fare', fields: [['Age', 16], ['Spent (p)', 400]] },
  { id: 'banking', title: 'Bank transfer', intro: 'Move money between two accounts. The postcondition checks where every penny went.',
    prompt: 'Try transferring more than the source balance. A rejection is a value, not a crash.', fn: 'transfer',
    fields: [['From (p)', 1000], ['To (p)', 250], ['Move (p)', 300]] },
];
for (const app of apps) app.source = await read(`examples/${app.id}.slop`);
await write('library.js', `export const library = ${JSON.stringify({ challenge, budget, scaling, lessons, apps }, null, 2)};\n`);
console.log(`Built dist/site: 3 challenges, ${lessons.length} lessons, ${apps.length} apps`);
