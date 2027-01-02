/** Read-only, ranged streams for a creative's safe pictures and playback copies. */
import { app, protocol } from 'electron';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { CREATIVE_FILE_HEADERS, creativeFile } from './creativeFiles';

const HEADERS = { ...CREATIVE_FILE_HEADERS, 'cache-control': 'public, max-age=31536000, immutable' };

function missing(): Response {
  return new Response(null, { status: 404, headers: HEADERS });
}

async function serve(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname !== 'files' || url.search || url.hash || /%|\\/.test(url.pathname)) return missing();
  const answer = await creativeFile(url.pathname.slice(1), request.headers.get('range'));
  if (!answer) return missing();
  const { status, body } = answer;
  const headers = { ...HEADERS, ...answer.headers };
  if (request.method === 'HEAD' || !body) return new Response(null, { status, headers });
  const stream = Readable.toWeb(createReadStream(body.file, { start: body.start, end: body.end }));
  return new Response(stream as BodyInit, { status, headers });
}

let installed = false;
export function installCreativeProtocol(): void {
  if (installed) return;
  if (!app.isReady()) throw new Error('Video files can only be served after Unify is ready.');
  installed = true;
  protocol.handle('unify-creative', request => serve(request).catch(() => missing()));
}
