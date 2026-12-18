import { formatSource } from './compiler/format.js';
import { run } from './run.js';
import { library } from './library.js';

// The CLI writes two files. A fresh module worker executes the same JS from
// memory, with the runtime import resolved relative to this project site.
async function importModule(mjs) {
  const runtime = new URL('./slop-runtime.mjs', import.meta.url).href;
  const js = mjs.replace('"./slop-runtime.mjs"', JSON.stringify(runtime)).replace(/^\/\/# sourceMappingURL=.*$/m, '');
  const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
  try { return await import(url); } finally { URL.revokeObjectURL(url); }
}

self.onmessage = async ({ data: { id, source, inputs, action } }) => {
  const item = [library.challenge, library.budget, library.scaling, ...library.lessons, ...library.apps].find(entry => entry.id === id);
  try {
    if (action === 'format') {
      self.postMessage(await formatSource('editor.slop', new TextEncoder().encode(source)));
      return;
    }
    self.postMessage(await run(item, source, inputs, importModule));
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
