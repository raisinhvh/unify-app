import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SidebarWebviewMessage } from '../../engine/sidebar/view';
import { allowedPost } from './cache';
import { COMPANION_OFFLINE_POSTS } from './protocol';

const APPLIED_LIMIT = 2000;
const READY_RETRY = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Runs what phones kept while this PC was unreachable, each op once, however often and by which way it arrives. */
export class CompanionOutbox {
	private readonly path: string;
	private applied: Set<string>;
	private queue: Promise<unknown> = Promise.resolve();
	private generation = 0;

	/** `deliver` answers false while the engine cannot take messages yet. */
	constructor(private readonly stateRoot: string, private readonly deliver: (message: SidebarWebviewMessage) => boolean) {
		this.path = join(stateRoot, 'companion-applied.json');
		let stored: unknown;
		try {
			stored = JSON.parse(readFileSync(this.path, 'utf8'));
		}
		catch { /* Nothing applied yet. */ }
		this.applied = new Set(Array.isArray(stored) ? stored.filter(id => typeof id === 'string') : []);
	}

	/**
	 * Applies ops in order, one batch at a time. `ids` are done or refused; `complete` is false when `stop` cut the
	 * batch short.
	 */
	apply(ops: unknown[]): Promise<{ ids: string[]; complete: boolean }> {
		const generation = this.generation;
		const result = this.queue.then(() => this.run(ops, generation));
		this.queue = result.catch(() => undefined);
		return result;
	}

	/** Leaves what has not run yet for the next time it arrives. */
	stop(): void {
		this.generation++;
	}

	private async run(ops: unknown[], generation: number): Promise<{ ids: string[]; complete: boolean }> {
		const ids: string[] = [];
		for (const value of ops) {
			const op = value as { id?: unknown; message?: unknown } | null;
			if (!op || typeof op.id !== 'string' || !UUID.test(op.id)) continue;
			const message = op.message;
			if (!this.applied.has(op.id) && allowedPost(message) && (COMPANION_OFFLINE_POSTS as readonly string[]).includes(message.type)) {
				// A kept prompt must never interrupt work that started meanwhile.
				const post: SidebarWebviewMessage = message.type === 'sendPrompt' ? { ...message, mode: 'queue' } : message;
				while (true) {
					if (generation !== this.generation) return { ids, complete: false };
					// Recorded first, so a crash cannot run it twice; taken back if the engine was not there.
					this.remember(op.id, true);
					if (this.deliver(post)) break;
					this.remember(op.id, false);
					await new Promise(resolve => setTimeout(resolve, READY_RETRY));
				}
			}
			ids.push(op.id);
		}
		return { ids, complete: true };
	}

	private remember(id: string, applied: boolean): void {
		if (applied) this.applied.add(id);
		else this.applied.delete(id);
		this.applied = new Set([...this.applied].slice(-APPLIED_LIMIT));
		mkdirSync(this.stateRoot, { recursive: true });
		writeFileSync(`${this.path}.tmp`, JSON.stringify([...this.applied]), { mode: 0o600 });
		renameSync(`${this.path}.tmp`, this.path);
	}
}
