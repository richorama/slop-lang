import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { invoke, failure, maxBytes } from './public/invoke.mjs';

async function route(req) {
  if (req.url !== '/invoke') return failure(404, 'NOT_FOUND');
  if (req.method !== 'POST') return failure(405, 'POST_REQUIRED');
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return failure(415, 'EXPECTED_JSON');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) return failure(413, 'INPUT_TOO_LARGE');
    chunks.push(chunk);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
  } catch {
    return failure(400, 'INVALID_UTF8');
  }
  return invoke(text);
}

export const server = createServer(async (req, res) => {
  const { status, body } = await route(req).catch(() => failure(500, 'INTERNAL'));
  if (status === 405) res.setHeader('Allow', 'POST');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
});

if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  const host = process.env.HOST ?? '127.0.0.1';
  server.listen(Number(process.env.PORT ?? 3000), host, () => {
    console.log(`POST http://${host}:${server.address().port}/invoke`);
  });
}
