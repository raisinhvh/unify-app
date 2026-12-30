import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSound, listSoundVoices, parseSoundRequest, rpcReply, wavSeconds } from '../dist/runtime/soundGen.mjs';

const taskId = `ag_${'a'.repeat(32)}`;
const wavLink = 'https://files.oaiusercontent.com/clip.wav?sig=secret';
const stateLink = 'https://files.oaiusercontent.com/clip.dat?sig=secret';

/** A silent PCM WAV: 8 kHz, 16 bit, mono. */
function wavFile(seconds) {
  const data = Buffer.alloc(16000 * seconds);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function jwt(name) {
  const payload = {
    name,
    exp: Math.floor(Date.now() / 1000) + 3600,
    'https://api.openai.com/auth': { chatgpt_account_id: 'acct-1' },
  };
  return `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
}

const rpc = result => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
const links = (wav = wavLink) => ({
  content: [
    { type: 'resource_link', name: 'clip.wav', mimeType: 'audio/wav', _meta: { 'openai/downloadUrl': wav } },
    { type: 'resource_link', name: 'clip.dat', mimeType: 'application/octet-stream', _meta: { 'openai/downloadUrl': stateLink } },
  ],
  structuredContent: { status: 'completed' },
});

/** Runs `work` signed in, with `reply` answering the backend and the signed links answering by themselves. */
async function signedIn(reply, work) {
  const home = await mkdtemp(join(tmpdir(), 'unify-sound-'));
  const realFetch = globalThis.fetch;
  const calls = [];
  try {
    await writeFile(join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: null, tokens: { access_token: jwt('old'), refresh_token: 'r1' } }));
    globalThis.fetch = async (url, init = {}) => {
      const call = { url: String(url), headers: init.headers || {}, body: init.body };
      if (typeof call.body === 'string' && call.body.startsWith('{')) call.json = JSON.parse(call.body);
      calls.push(call);
      if (call.url === wavLink) return new Response(wavFile(2));
      if (call.url === stateLink) return new Response('signed state');
      return reply(call, calls);
    };
    return await work({ home }, calls);
  } finally {
    globalThis.fetch = realFetch;
    await rm(home, { recursive: true, force: true });
  }
}

const request = (args = {}) => parseSoundRequest({ prompt: 'rain', seconds: 2, ...args });

test('validates sound options', () => {
  assert.deepEqual(request({ prompt: ' rain ', seconds: 2.04, genres: ['ambient'], seed: 3 }), {
    body: { caption: { description: 'rain', genres: ['ambient'] }, seconds: 2, seed: 3 },
    prompt: 'rain',
  });
  assert.equal(parseSoundRequest({ seconds: 2 }), '"prompt" is required.');
  assert.equal(parseSoundRequest({ prompt: 'x' }), '"seconds" is required.');
  assert.match(request({ seconds: 181 }), /from 0\.1 to 180/);
  assert.match(request({ genres: ['1', '2', '3', '4', '5', '6'] }), /at most 5/);
  assert.match(request({ voice_id: 'voice_a' }), /needs "transcript"/);
  assert.match(request({ voice_id: 'alloy', transcript: [{ text: 'Hi' }] }), /list_sound_voices/);
  assert.match(request({ voice_id: 'voice_a', extend: 'a.wav', transcript: [{ text: 'Hi' }] }), /not both/);
  assert.match(request({ sections: [{ description: 'thunder', start: 1, end: 5 }] }), /within the 2 s/);
});

test('rows without times cover the whole clip', () => {
  assert.deepEqual(request({ transcript: [{ text: 'Hi' }, { text: 'Bye', start: 1, end: 2 }] }).body.transcript, [
    { text: 'Hi', throughout: true },
    { text: 'Bye', start: 1, end: 2 },
  ]);
});

test('makes a clip, refreshing the sign-in once after a 401', async () => {
  const fresh = jwt('new');
  await signedIn(call => {
    if (call.url.endsWith('/oauth/token')) return new Response(JSON.stringify({ access_token: fresh, refresh_token: 'r2' }));
    if (call.headers.Authorization !== `Bearer ${fresh}`) return new Response('{}', { status: 401 });
    return rpc(links());
  }, async (auth, calls) => {
    const sound = await generateSound(auth, request());
    assert.equal(sound.seconds, 2);
    assert.equal(sound.state.toString(), 'signed state');
    assert.deepEqual(calls.map(call => new URL(call.url).pathname.split('/').pop()), ['mcp', 'token', 'mcp', 'clip.wav', 'clip.dat']);
    assert.equal(calls[2].json.params.name, 'sound.generate_audio');
    // Signed links carry their own access: the sign-in never goes with them.
    assert.deepEqual(calls[3].headers, {});
    assert.deepEqual(calls[4].headers, {});
  });
});

test('polls a running task until it is done', async () => {
  await signedIn(call => {
    if (call.json.params.name === 'sound.generate_audio') {
      return rpc({ structuredContent: { status: 'pending', task_id: taskId, retry_after_seconds: 1 } });
    }
    return rpc(links());
  }, async (auth, calls) => {
    assert.equal((await generateSound(auth, request())).seconds, 2);
    assert.deepEqual(calls[1].json.params, { name: 'sound.get_audio_result', arguments: { task_id: taskId } });
  });
});

test('speech sends the voice, and extending uploads the saved state', async () => {
  await signedIn(call => {
    if (call.url.endsWith('/files')) return new Response(JSON.stringify({ file_id: 'file_1', upload_url: 'https://upload.example/put' }));
    if (call.url.endsWith('/uploaded')) return new Response(JSON.stringify({ status: 'success', download_url: 'https://chatgpt.com/f/1' }));
    if (call.url.startsWith('https://upload.example')) return new Response('');
    return rpc(links());
  }, async (auth, calls) => {
    await generateSound(auth, request({ voice_id: 'voice_a', transcript: [{ text: 'Hi' }] }));
    assert.equal(calls[0].json.params.name, 'sound.extend_audio');
    assert.equal(calls[0].json.params.arguments.voice_id, 'voice_a');

    calls.length = 0;
    await generateSound(auth, request({ extend: 'a.wav' }), Buffer.from('state'));
    const put = calls.find(call => call.url.startsWith('https://upload.example'));
    assert.equal(put.headers.Authorization, undefined);
    const made = calls.find(call => call.json?.params);
    assert.equal(made.json.params.name, 'sound.extend_audio');
    assert.equal(made.json.params.arguments.source_state.file_id, 'file_1');
    await assert.rejects(generateSound(auth, request({ extend: 'a.wav' })), /no saved state/);
  });
});

test('explains refusals without repeating links', async () => {
  const cases = [
    [() => rpc({ structuredContent: { status: 'blocked' } }), /content policy/],
    [() => rpc({ isError: true, content: [{ type: 'text', text: `Limit reached, see ${wavLink}` }] }), /Limit reached, see \(link\)$/],
    [() => rpc({ structuredContent: { status: 'resource_exhausted' } }), /resource_exhausted/],
    [() => new Response(JSON.stringify({ error: { code: -32001, message: 'Unknown tool' } })), /does not have Sound/],
    [() => rpc(links('https://evil.example/oaiusercontent.com/clip.wav')), /not from OpenAI/],
    [() => rpc({ content: [] }), /returned no audio/],
  ];
  for (const [reply, expected] of cases) {
    await signedIn(reply, async (auth, calls) => {
      await assert.rejects(generateSound(auth, request()), expected);
      assert.equal(calls.length, 1, 'nothing is started twice');
    });
  }
});

test('ranks voices by the words they match', async () => {
  const voices = [
    { voice_id: 'voice_a', description: 'Bright young voice' },
    { voice_id: 'voice_b', description: 'Warm older British voice' },
    { voice_id: 'voice_c', description: 'Warm voice' },
    { voice_id: 'bad id', description: 'Warm British' },
  ];
  await signedIn(() => rpc({ content: [{ type: 'text', text: JSON.stringify({ voices }) }] }), async auth => {
    const found = await listSoundVoices(auth, 'warm british');
    assert.equal(found.total, 3);
    assert.deepEqual(found.voices.map(voice => voice.id), ['voice_b', 'voice_c']);
  });
});

test('reads replies sent as JSON or as an event stream', () => {
  const reply = { jsonrpc: '2.0', id: 1, result: { ok: true } };
  assert.deepEqual(rpcReply(JSON.stringify(reply)), reply);
  assert.deepEqual(rpcReply(`event: message\ndata: {"method":"progress"}\n\nevent: message\ndata: ${JSON.stringify(reply)}\n\n`), reply);
  assert.equal(rpcReply('<html>'), undefined);
});

test('reads the length of a WAV', () => {
  assert.equal(wavSeconds(wavFile(3)), 3);
  assert.equal(wavSeconds(Buffer.from('not a wav file')), undefined);
});
