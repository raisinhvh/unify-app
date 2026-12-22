import { COMPANION_MAILBOX_ID_PREFIX, COMPANION_MAILBOX_LIMIT, COMPANION_RELAY_VERSION } from './protocol';

/* Deployed into the user's Cloudflare account; no API token is embedded in this source. */
export const RELAY_WORKER_SOURCE = `export default {
  async fetch(request, env) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'content-type, authorization' };
    const reply = (body, status, headers = {}) => new Response(body, { status, headers: { ...cors, ...headers } });
    if (request.method === 'OPTIONS') return reply(null, 204);
    const path = new URL(request.url).pathname;
    if (path === '/v1/health' && request.method === 'GET') return reply('ok', 200);
    const json = value => reply(JSON.stringify(value), 200, { 'Content-Type': 'application/json' });
    const hash = async text => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    if (path === '/v1/version' && request.method === 'GET') return json({ version: ${COMPANION_RELAY_VERSION} });
    const mail = /^\\/v1\\/mail\\/([A-Za-z0-9_-]{43})(?:\\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}))?$/.exec(path);
    if (mail) {
      const [, id, device] = mail;
      const auth = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') || '');
      if (!auth || await hash('${COMPANION_MAILBOX_ID_PREFIX}' + auth[1]) !== id) return reply('Forbidden', 403);
      const prefix = 'mail:' + id + ':';
      if (!device) {
        if (request.method !== 'GET') return reply('Not found', 404);
        const listed = await env.HOSTS.list({ prefix, limit: 20 });
        const boxes = await Promise.all(listed.keys.map(async ({ name }) => ({ device: name.slice(prefix.length), body: await env.HOSTS.get(name) })));
        return json({ boxes: boxes.filter(box => box.body !== null) });
      }
      if (request.method === 'DELETE') {
        await env.HOSTS.delete(prefix + device);
        return reply(null, 204);
      }
      if (request.method !== 'PUT') return reply('Not found', 404);
      if (Number(request.headers.get('content-length')) > ${COMPANION_MAILBOX_LIMIT}) return reply('Too large', 413);
      const box = await request.text();
      if (box.length > ${COMPANION_MAILBOX_LIMIT}) return reply('Too large', 413);
      await env.HOSTS.put(prefix + device, box, { expirationTtl: 2592000 });
      return reply(null, 204);
    }
    const match = /^\\/v1\\/hosts\\/([A-Za-z0-9_-]+)$/.exec(path);
    if (!match) return reply('Not found', 404);
    const key = match[1];
    if (request.method === 'GET') {
      const value = await env.HOSTS.get(key);
      return value === null ? reply('Not found', 404) : reply(value, 200, { 'Content-Type': 'application/json' });
    }
    if (request.method !== 'PUT') return reply('Not found', 404);
    let body;
    try { body = await request.json(); } catch { return reply('Invalid body', 400); }
    if (!body || typeof body.token !== 'string' || typeof body.url !== 'string') return reply('Invalid body', 400);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('unify-relay:' + body.token));
    const computed = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    if (computed !== key) return reply('Forbidden', 403);
    if (!/^wss:\\/\\/[a-z0-9-]+\\.trycloudflare\\.com\\/ws$/.test(body.url)) return reply('Invalid URL', 400);
    await env.HOSTS.put(key, JSON.stringify({ url: body.url, updatedAt: Date.now() }), { expirationTtl: 2592000 });
    return reply(null, 204);
  }
};`;
