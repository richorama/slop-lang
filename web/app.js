import { library } from './library.js';

const $ = id => document.getElementById(id);
const code = $('code'), output = $('output');
const groups = [[library.challenge, library.budget, library.scaling], library.lessons, library.apps];
const names = ['Challenge', 'Lessons', 'Apps'];
const drafts = new Map();
let item, view, result, worker, timer;

function add(parent, tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  parent.append(node);
  return node;
}
function panel(title) {
  const node = add(output, 'div', undefined, 'panel');
  add(node, 'h2', title);
  return node;
}
function details(parent, label) {
  const node = add(parent, 'details');
  add(node, 'summary', label);
  return node;
}
function jump(parent, label, tab, line) {
  add(parent, 'button', label).onclick = () => {
    show(tab);
    const lines = code.value.split('\n');
    const start = lines.slice(0, line - 1).reduce((n, s) => n + s.length + 1, 0);
    code.focus();
    code.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
    code.scrollTop = Math.max(0, (line - 3) * parseFloat(getComputedStyle(code).lineHeight));
  };
}

// Keep the textarea native (selection, undo, IME, keyboard navigation).
// The presentation layer never treats the program as HTML.
function paint() {
  const text = code.value;
  $('lines').textContent = text.split('\n').map((_, i) => i + 1).join('\n');
  const layer = $('paint');
  layer.replaceChildren();
  if (code.readOnly && view !== 'request') layer.textContent = text;
  else {
    const tokens = /(;[^\n]*)|("(?:[^"\\\n]|\\.)*"|\b(?:true|false|\d+)\b)|\b([A-Z][\w-]*)\b|\b(?:module|export|defn|fn|pure|id|enum|record|example|if|let|with|match|case|cond|else|reject|accept|when|body|ensures|requires|change|preserve|ensure|define|limit|expect|scaling|linear|by)\b/g;
    let offset = 0;
    for (const match of text.matchAll(tokens)) {
      layer.append(text.slice(offset, match.index));
      add(layer, 'span', match[0], match[1] ? 'comment' : match[2] ? 'literal' : match[3] ? 'type' : 'kw');
      offset = match.index + match[0].length;
    }
    layer.append(text.slice(offset));
  }
  layer.append('\n');
  scrollCode();
  position();
}
function scrollCode() {
  $('paint').scrollTop = $('lines').scrollTop = code.scrollTop;
  $('paint').scrollLeft = code.scrollLeft;
}
function position() {
  const lines = code.value.slice(0, code.selectionStart).split('\n');
  $('position').textContent = code.readOnly ? 'Read only' : `Ln ${lines.length} · Col ${lines.at(-1).length + 1}`;
}
code.onscroll = scrollCode;
code.onselectionchange = position;
new ResizeObserver(() => {
  $('paint').style.width = `${code.clientWidth}px`;
  $('paint').style.height = $('lines').style.height = `${code.clientHeight}px`;
  scrollCode();
}).observe(code);

function source() { return drafts.get(item.id) ?? item.source; }
function show(tab) {
  view = tab;
  for (const button of document.querySelectorAll('.tabs button')) button.setAttribute('aria-pressed', button.id === tab);
  code.readOnly = tab !== 'source';
  code.setAttribute('aria-label', code.readOnly ? `${$(tab).textContent} (read only)` : 'slop-lang source');
  code.value = tab === 'source' ? source() : tab === 'request' ? item.request : result[tab];
  code.scrollTop = code.scrollLeft = 0;
  paint();
}
for (const button of document.querySelectorAll('.tabs button')) button.onclick = () => show(button.id);

function reviewPanel(review) {
  const section = panel('Change review');
  add(section, 'p', review.ok ? '✓ Request met on sampled inputs' : '✕ Request not met', review.ok ? 'good' : 'bad');
  const lines = item.request.split('\n');
  for (const clause of review.clauses.filter(c => c.status !== 'passed')) {
    jump(section, `${item.requestName}:${clause.line} · ${clause.status}`, 'request', clause.line);
    if (clause.witness) {
      if (review.scaling) {
        add(section, 'p', `${clause.witness.label} · ${clause.witness.failureCode ?? 'The output changed.'}`, 'bad');
        continue;
      }
      const { args: [premium, subtotal], before, after, failureCode } = clause.witness;
      const expected = clause.kind === 'preserve' ? 'Expected no change'
        : lines[clause.line]?.trim() === '= after 0' ? 'Expected 0p' : lines[clause.line - 1].trim();
      add(section, 'pre', `${premium ? 'Premium' : 'Ordinary'} basket · ${subtotal}p\nBefore ${before}p → After ${after}p\n${failureCode ?? expected}`, 'witness');
    }
  }
  if (review.policy === 'changed') add(section, 'p', 'Rejection policy changed.', 'bad');
  if (!review.outcomesPreserved) add(section, 'p', 'Rejection outcomes changed or a call failed.', 'bad');
  if (review.costs) {
    const { limits, results, compared, ok } = review.costs;
    add(section, 'p', `Example limits · +${limits.fuel}% fuel · +${limits.vectorCopies}% vector copies`, ok ? 'good' : 'bad');
    if (!compared) add(section, 'p', 'No comparable delivery examples. Restore the original assertions.', 'bad');
    for (const row of results) {
      const counts = row.status === 'compared'
        ? `fuel ${row.before.fuel} → ${row.after.fuel}, copies ${row.before.vectorCopies} → ${row.after.vectorCopies}`
        : row.status;
      add(section, 'p', `${row.ok ? '✓' : '✕'} ${row.label} · ${counts}`, row.ok ? 'small' : 'bad');
    }
  }
  if (review.scaling) {
    add(section, 'p', 'Execution fuel · at most 2× the previous row');
    for (const point of review.scaling.points) {
      const limit = point.ceiling === undefined ? '' : ` (limit ${point.ceiling})`;
      const work = point.outcome === 'success' ? `${point.execution} ticks${limit} · ${point.vectorCopies} copies` : point.failureCode ?? point.outcome;
      add(section, 'p', `${point.ok ? '✓' : '✕'} ${point.label} · ${work}`, point.ok ? 'small' : 'bad');
      if (point.growth) {
        const { line, column, previousExecution, execution, excess } = point.growth;
        jump(section, `Line ${line}:${column} · ${previousExecution} → ${execution} ticks (${excess} above 2×)`, 'source', line);
      }
    }
    const hint = review.scaling.suggestion;
    if (hint) {
      add(section, 'p', hint.reason);
      jump(section, `Line ${hint.line} · Try: ${hint.expression}`, 'source', hint.line);
    }
  }
  const info = details(section, review.scaling ? `${review.sampled} workloads · ${review.counts.changedSuccess} changed outputs`
    : `${review.sampled} generated inputs · ${review.counts.changedSuccess} changed fees`);
  add(info, 'p', `Rejection policy: ${review.policy}`);
  for (const c of review.clauses) add(info, 'p', `Line ${c.line} · ${c.status} · ${c.checked} checked`);
  add(section, 'p', 'Compared with the original. Sampled evidence, not proof.', 'small');
}
function render(data) {
  output.replaceChildren();
  if (data.error) add(panel('Could not finish'), 'p', data.error, 'bad');
  if (data.value !== undefined) {
    const value = data.value;
    const pretty = JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2);
    let label = pretty;
    if (value.tag === 'Err') label = `Rejected · ${value.error.tag}`;
    else if (value.tag === 'Ok') {
      const v = value.value;
      if (item.id === 'split' && v?.each !== undefined && v.extraPennies !== undefined) label = `${v.each}p each\n${v.extraPennies} extra ${v.extraPennies === 1n ? 'penny' : 'pennies'} to distribute`;
      if (item.id === 'fares') label = `Next ride · ${v}p`;
      if (item.id === 'banking' && v?.source && v.destination) label = `A → ${v.source.pence}p\nB → ${v.destination.pence}p`;
    }
    add(panel(`${item.fn} · result`), 'pre', label, 'value');
  }
  if (data.examples) {
    const failures = data.examples.filter(e => e.outcome !== 'pass');
    const section = panel('Examples');
    const count = data.examples.length;
    const info = details(section, count ? `${count - failures.length} / ${count} passed` : 'Compiled · no examples');
    info.querySelector('summary').className = failures.length ? 'bad' : 'good';
    info.open = failures.length > 0;
    for (const ex of data.examples) add(info, 'p', `${ex.outcome === 'pass' ? '✓' : '✕'} ${ex.label} · ${ex.failureCode ?? ex.outcome}`);
  }
  if (data.review) reviewPanel(data.review);
  if (data.diagnostics?.length) {
    const section = panel(data.diagnostics.some(d => d.severity === 'error') ? 'Diagnostics' : 'Compiler warnings');
    for (const d of data.diagnostics) {
      if (d.span) jump(section, `${d.code} · ${d.span.startLine}:${d.span.startColumn}`, 'source', d.span.startLine);
      add(section, 'p', d.message, d.severity === 'error' ? 'bad' : 'small');
    }
  }
}
function cancel() {
  worker?.terminate();
  clearTimeout(timer);
  worker = null;
}
function invalidate(message) {
  cancel();
  result = undefined;
  $('mjs').disabled = $('dts').disabled = true;
  output.replaceChildren();
  add(panel('Output'), 'p', message);
}
function showFormatted(data) {
  if (!data.changed) return invalidate('Already formatted. Run to check the draft.');
  if (data.source.length > code.maxLength) return invalidate('Formatted draft exceeds the editor limit. Source unchanged.');
  const previous = source();
  drafts.set(item.id, data.source);
  show('source');
  invalidate('Formatted. Run to check the draft.');
  add(output.firstElementChild, 'button', 'Undo format').onclick = () => {
    drafts.set(item.id, previous);
    show('source');
    invalidate('Formatting undone. Run to check the draft.');
  };
}
function run(action = 'run') {
  if (view !== 'source') show('source');
  invalidate(action === 'format' ? 'Formatting…' : 'Running…');
  const current = worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  function finish(data) {
    if (current !== worker) return;
    cancel();
    if (action === 'format' && data.ok) return showFormatted(data);
    result = data;
    $('mjs').disabled = !data.mjs;
    $('dts').disabled = !data.dts;
    render(data);
  }
  worker.onmessage = event => finish(event.data);
  worker.onerror = event => finish({ error: event.message || 'Worker unavailable. Use the local server or GitHub Pages.' });
  timer = setTimeout(() => finish({ error: 'Stopped after 8 seconds. Try a smaller example.' }), 8000);
  worker.postMessage({ action, id: item.id, source: source(), inputs: [...$('fields').querySelectorAll('input')].map(input => input.value) });
}
function replace(text) {
  drafts.set(item.id, text);
  show('source');
  run();
}
code.oninput = () => {
  drafts.set(item.id, code.value);
  paint();
  invalidate('Source changed. Run to check your edit.');
};
code.onkeydown = event => {
  if (event.key !== 'Enter' || code.readOnly || event.metaKey || event.ctrlKey) return;
  const indent = code.value.slice(0, code.selectionStart).split('\n').at(-1).match(/^ +/);
  if (indent) {
    event.preventDefault();
    code.setRangeText('\n' + indent[0], code.selectionStart, code.selectionEnd, 'end');
    code.dispatchEvent(new Event('input'));
  }
};
document.onkeydown = event => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); run(); }
};
$('inputs').oninput = () => {
  if (view !== 'source') show('source');
  invalidate('Inputs changed. Run to recalculate.');
};
$('inputs').onsubmit = event => { event.preventDefault(); run(); };
$('run').onclick = () => run();
$('format').onclick = () => run('format');
$('solution').onclick = () => replace(item.fixed);
$('reset').onclick = () => { $('inputs').reset(); replace(item.source); };
$('save').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([source()], { type: 'text/plain' }));
  link.download = $('source').textContent;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

function openItem() {
  item = groups.flat().find(entry => entry.id === location.hash.slice(1)) ?? library.challenge;
  const group = groups.findIndex(items => items.includes(item));
  const items = groups[group];
  const index = items.indexOf(item);
  const next = items[index + 1] ?? groups[(group + 1) % groups.length][0];
  document.querySelectorAll('nav a').forEach((link, i) => {
    if (group === i) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  $('library').value = item.id;
  document.title = `${item.title} · slop-lang`;
  $('category').textContent = ['Interactive change review', `Learn slop-lang · ${index + 1} of ${items.length}`, 'Sample app'][group];
  for (const id of ['title', 'intro', 'prompt']) $(id).textContent = item[id];
  $('guide-title').textContent = item.request ? 'Your task' : 'Try this';
  if (item.request) $('request').textContent = item.requestName;
  $('solution').hidden = $('request').hidden = !item.request;
  $('next').href = `#${next.id}`;
  $('next').textContent = `${item.request && !next.request ? 'Start lessons' : next.title} →`;
  $('inputs').hidden = !item.fields;
  $('fields').replaceChildren();
  for (const [label, value] of item.fields ?? []) {
    const input = add(add($('fields'), 'label', label), 'input');
    input.defaultValue = value;
    input.inputMode = 'numeric';
    input.maxLength = 32;
  }
  $('source').textContent = `${item.source.match(/^module (\w+)/)[1]}.slop`;
  show('source');
  run();
}
for (const [i, items] of groups.entries()) {
  const group = add($('library'), 'optgroup');
  group.label = names[i];
  for (const entry of items) add(group, 'option', entry.title).value = entry.id;
}
$('library').onchange = () => { location.hash = $('library').value; };
window.onhashchange = openItem;
openItem();
