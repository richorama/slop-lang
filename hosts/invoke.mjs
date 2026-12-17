// The browser UI and HTTP adapter share the same exact-integer wire protocol.
import { parseData, reviewJson } from './data.mjs';
import { call, arity } from './entry.mjs';
import { SlopFailure } from './modules/slop-runtime.mjs';

export const maxBytes = 1024 * 1024;
export function failure(status, code) {
  return { status, body: reviewJson({ ok: false, code }) };
}

export async function invoke(text) {
  if (new TextEncoder().encode(text).length > maxBytes) return failure(413, 'INPUT_TOO_LARGE');
  let args;
  try {
    args = parseData(text);
  } catch {
    return failure(400, 'INVALID_JSON_OR_INTEGER');
  }
  if (!Array.isArray(args)) return failure(400, 'EXPECTED_ARGUMENT_ARRAY');
  if (args.length !== arity) return failure(400, 'B_ARITY');
  try {
    const value = await call(...args);
    return { status: 200, body: reviewJson({ ok: true, value }) };
  } catch (error) {
    if (!(error instanceof SlopFailure)) return failure(500, 'INTERNAL');
    if (error.category === 'BoundaryFailure') return failure(400, error.code);
    if (error.category === 'ResourceFailure' || error.code === 'C_REQUIRES') return failure(422, error.code);
    return failure(500, error.code);
  }
}
