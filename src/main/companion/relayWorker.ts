/* Deployed into the user's Cloudflare account; no API token is embedded in this source. */
export const RELAY_WORKER_SOURCE = `export default {
  async fetch(request, env) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' };
    const reply = (body, status, headers = {}) => new Response(body, { status, headers: { ...cors, ...headers } });
    if (request.method === 'OPTIONS') return reply(null, 204);
    const path = new URL(request.url).pathname;
    if (path === '/v1/health' && request.method === 'GET') return reply('ok', 200);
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
