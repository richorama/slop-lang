// Ship the same precompiled spacing rules in the CLI and the offline playground.
import { writeFile } from 'node:fs/promises';
import { checkFile } from '../dist/src/build.js';
import { generateModule } from '../dist/src/codegen.js';
import { DEFAULT_PROFILE } from '../dist/src/profile.js';
import { generateRuntimeMjs } from '../dist/src/runtime-template.js';

const file = 'tools/formatter.slop';
const { ir, lineIndex, diagnostics } = await checkFile(file);
if (!ir) throw new Error(JSON.stringify(diagnostics));
const { mjs } = generateModule(ir, lineIndex, DEFAULT_PROFILE, file);
await writeFile('dist/src/formatter.mjs', mjs.replace(/^\/\/# sourceMappingURL=.*$/m, ''));
await writeFile('dist/src/slop-runtime.mjs', generateRuntimeMjs());
