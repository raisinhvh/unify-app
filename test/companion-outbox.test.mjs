import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createDecipheriv, createHash } from 'node:crypto';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
async function load(entry) {
	const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false });
	const module = { exports: {} };
	new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, module, module.exports);
	return module.exports;
}
const { squash, ack, editPrompt, overlaySessions, overlayScheduled, mailboxKeys, sealBox, openBox } = await load('src/companion/bridge/offlineCore.ts');
const { applyTodoChanges, reflectsTodoChange } = await load('src/renderer/screens/todo/items.ts');

const project = 'C:\\Games\\Tower';
const op = (id, message, extra) => ({ id, at: Number(id.replace(/\D/g, '')) || 1, message, ...extra });
const tick = (id, itemId, done, extra) => op(id, { type: 'todoTick', project, sectionId: 's', itemId, done }, extra);
const leaf = () => true;
const run = (ops, isLeaf = leaf) => ops.reduce((kept, next) => squash(kept, next, isLeaf), []);
const ids = ops => ops.map(item => item.id);

test('pointless pairs vanish while nothing has left the phone', () => {
	assert.deepEqual(run([tick('1', 'a', true), tick('2', 'a', false)]), []);
	assert.deepEqual(ids(run([tick('1', 'a', true), tick('2', 'a', true)])), ['1']);
	const add = op('3', { type: 'todoAdd', project, text: 'x', itemId: 'new' });
	const remove = op('4', { type: 'todoRemove', project, sectionId: 'user', itemId: 'new' });
	assert.deepEqual(run([add, remove]), []);
	const renamed = run([
		op('5', { type: 'renameSession', sessionId: 'c', name: 'one' }),
		op('6', { type: 'renameSession', sessionId: 'c', name: 'two' }),
	]);
	assert.equal(renamed.length, 1);
	assert.equal(renamed[0].id, '5');
	assert.equal(renamed[0].message.name, 'two');
	const chat = [
		op('7', { type: 'newSession', id: 'n', background: true }),
		op('8', { type: 'sendPrompt', chatId: 'n', prompt: 'hi' }),
		op('9', { type: 'deleteSession', sessionId: 'n' }),
	];
	assert.deepEqual(run(chat), []);
});

test('ops that have been sent are only ever appended to', () => {
	const sent = { exposed: true };
	assert.deepEqual(ids(squash([tick('1', 'a', true, sent)], tick('2', 'a', false), leaf)), ['1', '2']);
	const renamed = op('3', { type: 'renameSession', sessionId: 'c', name: 'one' }, sent);
	assert.deepEqual(ids(squash([renamed], op('4', { type: 'renameSession', sessionId: 'c', name: 'two' }), leaf)), ['3', '4']);
	const created = op('5', { type: 'newSession', id: 'n', background: true }, sent);
	assert.deepEqual(ids(squash([created], op('6', { type: 'deleteSession', sessionId: 'n' }), leaf)), ['5', '6']);
});

test('a parent tick keeps the order of its children', () => {
	const isLeaf = (_, itemId) => itemId !== 'parent';
	const ops = [tick('1', 'child', true), tick('2', 'parent', false), tick('3', 'child', false)];
	assert.deepEqual(ids(run(ops, isLeaf)), ['1', '2', '3']);
});

test('only acked ops are dropped', () => {
	const result = ack([tick('1', 'a', true), tick('2', 'b', true)], ['2', 'unknown']);
	assert.deepEqual(ids(result.kept), ['1']);
	assert.deepEqual(ids(result.done), ['2']);
});

const sha = text => createHash('sha256').update(text, 'utf8').digest();

// Independent of the app: everything here is written from the protocol.ts "Mailbox" text.
function decrypt(token, body) {
	const bytes = Buffer.from(body, 'base64url');
	const decipher = createDecipheriv('aes-256-gcm', sha(`unify-mailbox-key:${token}`), bytes.subarray(0, 12));
	decipher.setAuthTag(bytes.subarray(-16));
	return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8'));
}

test('the mailbox box follows the protocol', async () => {
	const token = 'secret-token';
	const keys = await mailboxKeys(token);
	assert.equal(keys.auth, sha(`unify-mailbox-auth:${token}`).toString('base64url'));
	assert.equal(keys.id, sha(`unify-mailbox:${keys.auth}`).toString('base64url'));
	const ops = [tick('1', 'a', true, { exposed: true })];
	const body = await sealBox(keys.key, ops);
	assert.match(body, /^[A-Za-z0-9_-]+$/);
	assert.deepEqual(decrypt(token, body), { v: 1, ops: [{ id: '1', at: 1, message: ops[0].message }] });
	assert.deepEqual(await openBox(keys.key, body), decrypt(token, body));
	assert.notEqual(await sealBox(keys.key, ops), body);
});

test('a rewritten box carries edits and leaves out acked ops', async () => {
	const keys = await mailboxKeys('t');
	const ops = [
		op('1', { type: 'sendPrompt', chatId: 'c', prompt: 'old' }, { exposed: true }),
		tick('2', 'a', true, { exposed: true }),
	];
	const rewritten = ack(editPrompt(ops, '1', 'new'), ['2']).kept;
	const box = decrypt('t', await sealBox(keys.key, rewritten));
	assert.deepEqual(box.ops.map(item => [item.id, item.message.prompt]), [['1', 'new']]);
});

test('waiting ops overlay the chat list and schedule', () => {
	const sessions = [{ id: 'a', name: 'A', updatedAt: 1 }, { id: 'b', name: 'B', updatedAt: 1 }];
	const ops = [
		op('5', { type: 'newSession', id: 'n', background: true }),
		op('6', { type: 'renameSession', sessionId: 'n', name: 'Fresh' }),
		op('7', { type: 'deleteSession', sessionId: 'b' }),
		op('8', { type: 'sendPrompt', chatId: 'a', prompt: 'hi' }),
	];
	const shown = overlaySessions(sessions, ops);
	assert.deepEqual(shown.map(item => [item.id, item.name, item.updatedAt]), [['n', 'Fresh', 5], ['a', 'A', 8]]);
	assert.deepEqual(overlaySessions(shown, ops).map(item => item.id), ['n', 'a']);
	const prompts = [{ id: 'p' }, { id: 'q' }];
	assert.deepEqual(overlayScheduled(prompts, [op('9', { type: 'cancelScheduledPrompt', id: 'p' })]), [{ id: 'q' }]);
});

test('waiting to-do changes merge over the PC board until it includes them', () => {
	const boards = [{ project: 'c:/games/tower', sections: [{ id: 's', title: 'Turrets', items: [{ id: 'a', text: 'A', done: false, children: [] }] }] }];
	const changes = [
		{ type: 'todoTick', project, sectionId: 's', itemId: 'a', done: true },
		{ type: 'todoAdd', project, text: 'Mine', itemId: 'new' },
	];
	for (const change of changes) assert.equal(reflectsTodoChange(boards, change), false, change.type);
	const merged = applyTodoChanges(boards, changes);
	assert.equal(merged.length, 1);
	for (const change of changes) assert.equal(reflectsTodoChange(merged, change), true, change.type);
	assert.equal(applyTodoChanges(merged, changes).flatMap(board => board.sections).flatMap(section => section.items).length, 2);
});
