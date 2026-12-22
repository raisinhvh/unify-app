import { createDecipheriv, createHash } from 'node:crypto';
import { COMPANION_MAILBOX_AUTH_PREFIX, COMPANION_MAILBOX_ID_PREFIX, COMPANION_MAILBOX_KEY_PREFIX, COMPANION_MAILBOX_LIMIT, type CompanionMailboxBox } from './protocol';
import { relayRequest, type RelayRequest } from './relay';

/** Workers KV can answer with a value up to 60 s old; a box is deleted only after it stayed the same well past that. */
const SETTLED_MS = 2 * 60_000;
const MAX_BOXES = 20;
const MAX_LIST_BYTES = 100_000_000;

export function mailboxKeys(token: string): { auth: string; id: string; key: Buffer } {
	const sha = (text: string): Buffer => createHash('sha256').update(text).digest();
	const auth = sha(COMPANION_MAILBOX_AUTH_PREFIX + token).toString('base64url');
	return { auth, id: sha(COMPANION_MAILBOX_ID_PREFIX + auth).toString('base64url'), key: sha(COMPANION_MAILBOX_KEY_PREFIX + token) };
}

/** The ops in a box, or undefined when it was not sealed with this pairing or is not a box. */
export function openBox(body: string, key: Buffer): unknown[] | undefined {
	try {
		const data = Buffer.from(body, 'base64url');
		const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 });
		decipher.setAuthTag(data.subarray(data.length - 16));
		const text = Buffer.concat([decipher.update(data.subarray(12, data.length - 16)), decipher.final()]).toString('utf8');
		const box = JSON.parse(text) as Partial<CompanionMailboxBox> | null;
		return box?.v === 1 && Array.isArray(box.ops) ? box.ops : undefined;
	}
	catch {
		return undefined;
	}
}

/** Reads the boxes phones left on the relay while this PC was unreachable. */
export class CompanionMailbox {
	private running?: Promise<void>;
	/** Applied boxes by device: what their body hashed to and when that was first read. */
	private readonly seen = new Map<string, { digest: string; at: number }>();

	/** `apply` answers false when it could not finish the ops. */
	constructor(
		private readonly relay: () => { relayUrl: string; token: string } | undefined,
		private readonly apply: (ops: unknown[]) => Promise<boolean>,
		private readonly request: RelayRequest = relayRequest,
	) { }

	/** One check at a time; failures are silent because the next one tries again. */
	check(): Promise<void> {
		this.running ??= this.read().catch(() => undefined).finally(() => { this.running = undefined; });
		return this.running;
	}

	reset(): void {
		this.seen.clear();
	}

	/*
	 * KV has no conditional delete, so a phone may rewrite a box between our list and our delete. Nothing can be lost
	 * by that: the mailbox is only a copy, and the phone keeps every op until an `outboxAck` over the socket. To make
	 * even a delayed op unlikely, a box is applied first and deleted by a later check that still lists the same body
	 * after KV's lag has passed. Reading a box again is harmless since applied ids are remembered.
	 */
	private async read(): Promise<void> {
		const relay = this.relay();
		if (!relay) return;
		const { auth, id, key } = mailboxKeys(relay.token);
		const url = `${relay.relayUrl}/v1/mail/${id}`;
		const headers = { Authorization: `Bearer ${auth}` };
		const reply = await this.request(url, 'GET', { headers, maxBytes: MAX_LIST_BYTES, deadline: 120_000 });
		if (reply.status !== 200) return;
		const boxes = (JSON.parse(reply.body) as { boxes?: unknown } | null)?.boxes;
		if (!Array.isArray(boxes)) return;
		for (const value of boxes.slice(0, MAX_BOXES)) {
			const box = value as { device?: unknown; body?: unknown } | null;
			if (!box || typeof box.device !== 'string' || !/^[0-9a-f-]{36}$/i.test(box.device) || typeof box.body !== 'string' || box.body.length > COMPANION_MAILBOX_LIMIT) continue;
			const digest = createHash('sha256').update(box.body).digest('base64url');
			const before = this.seen.get(box.device);
			if (before?.digest === digest) {
				if (Date.now() - before.at >= SETTLED_MS) await this.request(`${url}/${box.device}`, 'DELETE', { headers });
				continue;
			}
			const ops = openBox(box.body, key);
			// Disconnected or re-paired while waiting: these ops are no longer wanted.
			if (!ops || this.relay()?.token !== relay.token) continue;
			if (await this.apply(ops)) this.seen.set(box.device, { digest, at: Date.now() });
		}
	}
}
