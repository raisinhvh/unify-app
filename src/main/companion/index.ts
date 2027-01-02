import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { hostname } from 'node:os';
import { basename, join } from 'node:path';
import { mediaFilePath, readMediaIndex } from '../../engine/unify/media/store';
import WebSocket, { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import webpush from 'web-push';
import type { BrowserState, BrowserUserCommand, BrowserUserInput, BrowserViewport } from '../../engine/browser/contract';
import type { SidebarHostMessage, SidebarWebviewMessage } from '../../engine/sidebar/view';
import { parseByteRange } from '../byteRange';
import { CREATIVE_FILE_HEADERS, creativeFile } from '../creativeFiles';
import { APP_CHANNELS, allowedRequest, appChannel, channelOfMessage, type AppChannel } from './appChannels';
import { CompanionCache, allowedPost, isChatMessage, shouldForward } from './cache';
import { COMPANION_APP_URL, COMPANION_PROTOCOL_VERSION, type CompanionClientEnvelope, type CompanionPushPayload, type CompanionServerEnvelope, type CompanionStatus } from './protocol';
import { QuickTunnel } from './tunnel';
import { deployRelay, publishRelay, relayOutdated } from './relay';
import { CompanionMailbox } from './mailbox';
import { CompanionOutbox } from './outbox';
export interface CompanionBrowserHost {
	state(chatId: string): BrowserState | undefined;
	onState(listener: (state: BrowserState) => void): () => void;
	watchRemote(chatId: string, watcherId: string, send: ((dataUrl: string) => void) | undefined): void;
	setRemoteViewport(chatId: string, watcherId: string, viewport: BrowserViewport | null): void;
	userCommand(chatId: string, command: BrowserUserCommand): void;
	userInput(chatId: string, input: BrowserUserInput): Promise<{ editable?: boolean }>;
}
interface StoredPairing {
	enabled: boolean;
	token: string;
	vapid: {
		publicKey: string;
		privateKey: string;
	};
	cloudflare?: { accountId: string; accountName: string; relayUrl: string };
	/** Chats the phone has acted in (prompt, answer, approval, ...); only these get push notifications. Oldest first. */
	phoneChats: string[];
	subscriptions: Record<string, {
		endpoint: string;
		keys: {
			p256dh: string;
			auth: string;
		};
	}>;
}
interface Phone {
	socket: WebSocket;
	id: string;
	name: string;
	connectedAt: number;
	chatId: string | null;
	visible: boolean;
	authenticated: boolean;
	watches: Set<string>;
	viewports: Set<string>;
	/** The app on its screen. */
	app: string | null;
	/** Requests to an app that are not answered yet: the item each one acts on, when it does. */
	asked: Map<string, { acts: boolean; item?: string }>;
}
/** Encode the fragment-only pair payload without leaking the token to the Pages origin. */
export function pairUrl(publicUrl: string, token: string, name = hostname(), relayUrl?: string): string {
	const payload = { u: `${publicUrl.replace(/^http/, 'ws')}/ws`, t: token, n: name, v: COMPANION_PROTOCOL_VERSION, ...(relayUrl ? { r: relayUrl } : {}) };
	return `${COMPANION_APP_URL}#pair=${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
}
const PHONE_CHAT_LIMIT = 500;
/** Marks a request to an app as a phone's: `phone:<phone id>:<its own request id>`. */
const PHONE_REQUEST = 'phone:';
const MAILBOX_INTERVAL = 5 * 60_000;
const OFFLINE_CHAT_LIMIT = 20;
const OFFLINE_CHAT_SIZE = 4_000_000;
const OFFLINE_CHAT_TIMEOUT = 10_000;
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
function validBrowserChat(chatId: unknown): chatId is string {
	return typeof chatId === 'string' && chatId.length > 0 && chatId.length <= 128;
}
function validBrowserInput(input: unknown): input is BrowserUserInput {
	if (!input || typeof input !== 'object') return false;
	const value = input as Record<string, unknown>;
	const fraction = (number: unknown): boolean => typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= 1;
	if (value.type === 'tap') return fraction(value.x) && fraction(value.y);
	if (value.type === 'scroll') return fraction(value.x) && fraction(value.y) && fraction(value.deltaX) && fraction(value.deltaY);
	if (value.type === 'text') return typeof value.text === 'string' && value.text.length <= 2000;
	return value.type === 'key' && typeof value.key === 'string' && value.key.length > 0 && value.key.length <= 64;
}
/**
 * Chat a phone action belongs to: its explicit chat (sendPrompt/cancel carry chatId, newSession carries id),
 * otherwise the chat the phone has open (approval/question answers, edits, queue changes).
 * Global actions (refreshUsage) and session management elsewhere (rename/delete) do not count.
 */
function postChatId(message: SidebarWebviewMessage, openChatId: string | null): string | undefined {
	const routed = message as SidebarWebviewMessage & {
		chatId?: unknown;
		sessionId?: unknown;
		id?: unknown;
	};
	if (message.type === 'refreshUsage' || message.type === 'renameSession' || message.type === 'deleteSession') {
		return undefined;
	}
	if (message.type === 'newSession') {
		return typeof routed.id === 'string' ? routed.id : undefined;
	}
	if (message.type === 'todoReport') {
		return message.sectionId;
	}
	if (typeof routed.chatId === 'string' && routed.chatId) {
		return routed.chatId;
	}
	if (typeof routed.sessionId === 'string' && routed.sessionId) {
		return routed.sessionId;
	}
	return openChatId || undefined;
}
/** Joins streamed text and drops the oldest history until the copy fits; undefined when it cannot. */
function fitChat(messages: SidebarHostMessage[], limit: number): SidebarHostMessage[] | undefined {
	const joined: SidebarHostMessage[] = [];
	for (const message of messages) {
		const last = joined[joined.length - 1];
		if (message.type === 'assistantDelta' && last?.type === 'assistantDelta' && last.entryId === message.entryId) {
			joined[joined.length - 1] = { ...last, text: last.text + message.text };
		}
		else {
			joined.push(message);
		}
	}
	let size = joined.reduce((total, message) => total + JSON.stringify(message).length, 0);
	// The last message is chatLoaded and always stays.
	for (let index = 0; size > limit && index < joined.length - 1;) {
		const message = joined[index];
		if (message.type === 'timelineState') {
			let drop = 0;
			while (size > limit && drop < message.timeline.length) size -= JSON.stringify(message.timeline[drop++]).length + 1;
			if (drop === message.timeline.length) return undefined;
			joined[index++] = { ...message, timeline: message.timeline.slice(drop) };
		}
		else {
			size -= JSON.stringify(message).length;
			joined.splice(index, 1);
		}
	}
	return size > limit ? undefined : joined;
}
/** Electron-independent bridge for one desktop process. */
export class CompanionBridge {
	private readonly path: string;
	private readonly cache = new CompanionCache();
	private readonly phones = new Set<Phone>();
	/** The chat behind each item of an app, by `<app>:<item id>`. */
	private readonly itemChats = new Map<string, string>();
	private browser?: CompanionBrowserHost;
	private unsubscribeBrowser?: () => void;
	private readonly listeners = new Set<(status: CompanionStatus) => void>();
	private data: StoredPairing;
	private server?: Server;
	private webSocketServer?: WebSocketServer;
	private tunnel?: QuickTunnel;
	private status: CompanionStatus;
	private publicUrl?: string;
	private publishTimer?: ReturnType<typeof setTimeout>;
	private publishGeneration = 0;
	private connectGeneration = 0;
	private outdated?: boolean;
	private readonly outbox: CompanionOutbox;
	private readonly mailbox: CompanionMailbox;
	private mailboxTimer?: ReturnType<typeof setInterval>;
	private unwatchResume?: () => void;
	private offlineQueue: Promise<void> = Promise.resolve();
	private capture?: { chatId: string; messages: SidebarHostMessage[]; done: () => void };
	/** `post` answers false while the engine is not ready to take messages. */
	constructor(private readonly stateRoot: string, private readonly mediaRoot: string, private readonly version: string, private readonly post: (message: unknown) => unknown) {
		this.path = join(stateRoot, 'companion.json');
		this.outbox = new CompanionOutbox(stateRoot, message => this.deliver(message, null));
		this.mailbox = new CompanionMailbox(
			() => this.data.enabled && this.data.cloudflare ? { relayUrl: this.data.cloudflare.relayUrl, token: this.data.token } : undefined,
			async ops => (await this.outbox.apply(ops)).complete,
		);
		let stored: Partial<StoredPairing> = {};
		try {
			stored = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<StoredPairing>;
		}
		catch { /* First launch. */ }
		this.data = {
			enabled: stored.enabled === true,
			token: stored.token || randomBytes(32).toString('base64url'),
			vapid: stored.vapid?.publicKey && stored.vapid.privateKey ? stored.vapid : webpush.generateVAPIDKeys(),
			subscriptions: stored.subscriptions || {},
			phoneChats: Array.isArray(stored.phoneChats) ? stored.phoneChats.filter(id => typeof id === 'string') : [],
			cloudflare: stored.cloudflare,
		};
		this.status = { enabled: this.data.enabled, state: 'off', devices: [], cloudflare: this.cloudflareStatus() };
		this.save();
	}
	/** Attach the Electron-owned browser without importing Electron into the bridge. */
	attachBrowser(host: CompanionBrowserHost): void {
		this.unsubscribeBrowser?.();
		for (const phone of this.phones) this.cleanupBrowser(phone);
		this.browser = host;
		this.unsubscribeBrowser = host.onState(state => {
			for (const phone of this.phones) if (phone.authenticated) this.send(phone, { type: 'browserState', state });
		});
	}
	private cleanupBrowser(phone: Phone): void {
		for (const chatId of phone.watches) this.browser?.watchRemote(chatId, phone.id, undefined);
		for (const chatId of phone.viewports) this.browser?.setRemoteViewport(chatId, phone.id, null);
		phone.watches.clear();
		phone.viewports.clear();
	}
	private cloudflareStatus(): CompanionStatus['cloudflare'] {
		return this.data.cloudflare ? { state: 'connected', accountName: this.data.cloudflare.accountName, relayUrl: this.data.cloudflare.relayUrl, ...(this.outdated ? { outdated: true } : {}) } : { state: 'disconnected' };
	}
	private async checkRelayVersion(): Promise<void> {
		const relayUrl = this.data.cloudflare?.relayUrl;
		if (!relayUrl) return;
		const outdated = await relayOutdated(relayUrl);
		if (outdated === undefined || this.data.cloudflare?.relayUrl !== relayUrl || this.status.cloudflare.state !== 'connected') return;
		this.outdated = outdated;
		this.status.cloudflare = { ...this.status.cloudflare, outdated: outdated || undefined };
		this.announce();
	}
	private startMailbox(): void {
		clearInterval(this.mailboxTimer);
		this.mailboxTimer = setInterval(() => void this.mailbox.check(), MAILBOX_INTERVAL);
		// Electron is absent when the bridge runs on its own (tests).
		if (!this.unwatchResume && process.versions.electron) {
			const { powerMonitor } = require('electron') as typeof import('electron');
			const resume = (): void => void this.mailbox.check();
			powerMonitor.on('resume', resume);
			this.unwatchResume = () => powerMonitor.removeListener('resume', resume);
		}
		void this.checkRelayVersion();
		void this.mailbox.check();
	}
	private refreshPair(): void {
		if (!this.publicUrl) return;
		const url = pairUrl(this.publicUrl, this.data.token, hostname(), this.data.cloudflare?.relayUrl);
		this.status.pairUrl = url;
		void QRCode.toString(url, { type: 'svg' }).then(svg => {
			if (this.status.pairUrl === url) {
				this.status.qrSvg = svg;
				this.announce();
			}
		});
	}
	private cancelPublish(): number {
		clearTimeout(this.publishTimer);
		this.publishTimer = undefined;
		return ++this.publishGeneration;
	}
	private publish(): void {
		const generation = this.cancelPublish();
		const relay = this.data.cloudflare;
		const url = this.publicUrl;
		if (!relay || !url) return;
		const token = this.data.token;
		const wsUrl = `${url.replace(/^http/, 'ws')}/ws`;
		// A new workers.dev address can take several minutes to get DNS and a certificate, so keep
		// retrying (capped at one minute apart) instead of giving up.
		const delays = [2000, 5000, 15000, 30000, 60000];
		const startedAt = Date.now();
		const attempt = async (index: number): Promise<void> => {
			try {
				await publishRelay(relay.relayUrl, token, wsUrl);
				if (generation !== this.publishGeneration) return;
				this.status.cloudflare = { ...this.cloudflareStatus() };
				this.announce();
			} catch (error) {
				if (generation !== this.publishGeneration) return;
				const rejected = error instanceof Error && error.message.startsWith('Relay rejected');
				const stillSettingUp = !rejected && Date.now() - startedAt < 30 * 60 * 1000;
				const detail = error instanceof Error ? error.message : 'Network error.';
				this.status.cloudflare = {
					...this.cloudflareStatus(),
					error: stillSettingUp
						? 'Cloudflare is still setting up the relay address. This can take a few minutes; Unify keeps retrying.'
						: `Could not publish the current tunnel: ${detail} Unify keeps retrying.`,
				};
				this.announce();
				this.publishTimer = setTimeout(() => void attempt(index + 1), delays[Math.min(index, delays.length - 1)]);
			}
		};
		void attempt(0);
	}
	async connectCloudflare(apiToken: string): Promise<CompanionStatus> {
		if (this.status.cloudflare.state === 'connecting') return this.getStatus();
		const previous = this.cloudflareStatus();
		const generation = ++this.connectGeneration;
		this.status.cloudflare = { state: 'connecting', step: 'Checking token' };
		this.announce();
		try {
			const config = await deployRelay(apiToken, step => {
				if (generation !== this.connectGeneration) return;
				this.status.cloudflare = { state: 'connecting', step };
				this.announce();
			});
			if (generation !== this.connectGeneration) return this.getStatus();
			this.data.cloudflare = config;
			// Just deployed; asking now could still reach the previous Worker.
			this.outdated = false;
			this.save();
			this.status.cloudflare = this.cloudflareStatus();
			this.refreshPair();
			this.publish();
			void this.mailbox.check();
		} catch (error) {
			if (generation !== this.connectGeneration) return this.getStatus();
			const message = error instanceof Error ? error.message : 'Could not connect to Cloudflare.';
			this.status.cloudflare = this.data.cloudflare ? { ...previous, error: message } : { state: 'error', error: message };
		}
		this.announce();
		return this.getStatus();
	}
	async disconnectCloudflare(): Promise<CompanionStatus> {
		this.connectGeneration++;
		this.cancelPublish();
		delete this.data.cloudflare;
		this.outdated = undefined;
		this.save();
		this.status.cloudflare = { state: 'disconnected' };
		this.refreshPair();
		this.announce();
		return this.getStatus();
	}
	private save(): void {
		mkdirSync(this.stateRoot, { recursive: true });
		writeFileSync(this.path, JSON.stringify(this.data, null, 2), { mode: 0o600 });
	}
	private announce(): void {
		this.status.devices = [...this.phones].filter(phone => phone.authenticated).map(({ id, name, connectedAt }) => ({ id, name, connectedAt }));
		for (const listener of this.listeners) {
			listener(this.getStatus());
		}
	}
	getStatus(): CompanionStatus {
		return { ...this.status, devices: [...this.status.devices] };
	}
	onStatus(listener: (status: CompanionStatus) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	async setEnabled(enabled: boolean): Promise<CompanionStatus> {
		this.data.enabled = enabled;
		this.status.enabled = enabled;
		this.save();
		if (!enabled) {
			this.stop('disabled');
			return this.getStatus();
		}
		if (this.server) {
			return this.getStatus();
		}
		this.status.state = 'starting';
		this.announce();
		try {
			this.server = createServer((request, response) => {
				const url = new URL(request.url || '/', 'http://localhost');
				response.setHeader('Access-Control-Allow-Origin', COMPANION_APP_URL.slice(0, -1));
				if (url.pathname.startsWith('/apps/')) {
					void this.serveAppFile(request, response, url).catch(() => {
						if (!response.headersSent) response.writeHead(404);
						response.end();
					});
					return;
				}
				if (request.method !== 'GET' || !url.pathname.startsWith('/media/')) {
					response.writeHead(404).end();
					return;
				}
				const token = url.searchParams.get('token') || '';
				if (!this.validToken(token)) {
					response.writeHead(403).end();
					return;
				}
				const file = url.pathname.slice('/media/'.length);
				if (!file || file !== basename(file) || file === '.' || file === '..' || file.includes('%')) {
					response.writeHead(404).end();
					return;
				}
				const hash = file.split('.')[0];
				const entry = /^[a-f0-9]{64}$/.test(hash) ? readMediaIndex(this.mediaRoot)[hash] : undefined;
				if (!entry) {
					response.writeHead(404).end();
					return;
				}
				const path = mediaFilePath(this.mediaRoot, entry);
				try {
					if (!existsSync(path) || !statSync(path).isFile()) {
						response.writeHead(404).end();
						return;
					}
					response.setHeader('Content-Type', entry.mimeType);
					response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
					response.setHeader('X-Content-Type-Options', 'nosniff');
					response.setHeader('Accept-Ranges', 'bytes');
					const size = statSync(path).size;
					const range = parseByteRange(request.headers.range, size);
					if (range === 'unsatisfiable') {
						response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
						return;
					}
					if (range) {
						response.writeHead(206, {
							'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
							'Content-Length': range.end - range.start + 1,
						});
					}
					createReadStream(path, range).pipe(response);
				}
				catch {
					response.writeHead(404).end();
				}
			});
			// One message can carry 20 MB of pictures, which is about 27 MB as base64.
			this.webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
			this.server.on('upgrade', (request, socket, head) => {
				if (request.url !== '/ws') {
					socket.destroy();
					return;
				}
				this.webSocketServer?.handleUpgrade(request, socket, head, client => this.connect(client));
			});
			await new Promise<void>((resolve, reject) => {
				this.server?.once('error', reject);
				this.server?.listen(0, '127.0.0.1', () => resolve());
			});
			const address = this.server.address();
			if (!address || typeof address === 'string') {
				throw new Error('No companion port.');
			}
			this.tunnel = new QuickTunnel(join(this.stateRoot, 'bin'), url => {
				this.publicUrl = url;
				this.status.publicUrl = url;
				this.status.state = 'online';
				this.status.error = undefined;
				this.refreshPair();
				this.publish();
				this.announce();
				void this.mailbox.check();
				if (this.outdated === undefined) void this.checkRelayVersion();
			}, percent => {
				const wholePercent = Math.floor(percent);
				// Progress fires per network chunk; only announce visible changes.
				if (this.status.state === 'downloading' && this.status.downloadPercent === wholePercent) {
					return;
				}
				this.status.state = 'downloading';
				this.status.downloadPercent = wholePercent;
				this.announce();
			}, error => {
				this.status.state = 'error';
				this.status.error = error;
				this.announce();
			});
			void this.tunnel.start(address.port).catch(error => {
				this.status.state = 'error';
				this.status.error = String(error);
				this.announce();
			});
			this.startMailbox();
		}
		catch (error) {
			this.stop('disabled');
			this.status.state = 'error';
			this.status.error = String(error);
			this.announce();
		}
		return this.getStatus();
	}
	/** `/apps/<token>/<app>/<path>`; only Creatives has files so far. */
	private async serveAppFile(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
		const [, , token, app, ...path] = url.pathname.split('/');
		for (const [name, value] of Object.entries(CREATIVE_FILE_HEADERS)) response.setHeader(name, value);
		if (!this.validToken(token || '')) {
			response.writeHead(403).end();
			return;
		}
		const readable = (request.method === 'GET' || request.method === 'HEAD') && app === 'creatives';
		const answer = readable ? await creativeFile(path.join('/'), request.headers.range) : undefined;
		if (!answer) {
			response.writeHead(404).end();
			return;
		}
		response.writeHead(answer.status, { ...answer.headers, 'cache-control': 'private, max-age=31536000, immutable' });
		if (request.method === 'HEAD' || !answer.body) {
			response.end();
			return;
		}
		const { file, start, end } = answer.body;
		const stream = createReadStream(file, { start, end });
		stream.on('error', () => response.destroy());
		// The phone stops a video halfway all the time; the file must not stay open.
		response.on('close', () => stream.destroy());
		stream.pipe(response);
	}
	private validToken(token: string): boolean {
		const providedToken = Buffer.from(token);
		const storedToken = Buffer.from(this.data.token);
		return providedToken.length === storedToken.length && timingSafeEqual(providedToken, storedToken);
	}
	private send(phone: Phone, envelope: CompanionServerEnvelope): void {
		if (phone.socket.readyState === WebSocket.OPEN) {
			phone.socket.send(JSON.stringify(envelope));
		}
	}
	private close(phone: Phone, reason: 'bad-token' | 'protocol' | 'timeout' | 'disabled' | 'replaced'): void {
		this.send(phone, { type: 'denied', reason });
		this.cleanupBrowser(phone);
		phone.socket.close();
	}
	private connect(socket: WebSocket): void {
		const phone: Phone = {
			socket,
			id: randomBytes(12).toString('base64url'),
			name: '',
			connectedAt: Date.now(),
			chatId: null,
			visible: true,
			authenticated: false,
			watches: new Set(),
			viewports: new Set(),
			app: null,
			asked: new Map(),
		};
		this.phones.add(phone);
		const timeout = setTimeout(() => {
			if (!phone.authenticated) {
				this.close(phone, 'timeout');
			}
		}, 5000);
		socket.on('close', () => {
			clearTimeout(timeout);
			this.cleanupBrowser(phone);
			this.phones.delete(phone);
			this.announce();
		});
		socket.on('message', raw => {
			let value: CompanionClientEnvelope;
			try {
				value = JSON.parse(raw.toString()) as CompanionClientEnvelope;
			}
			catch {
				socket.close();
				return;
			}
			if (!phone.authenticated) {
				if (!value || value.type !== 'hello' || typeof value.token !== 'string' || !this.validToken(value.token)) {
					this.close(phone, 'bad-token');
					return;
				}
				if (value.protocol !== COMPANION_PROTOCOL_VERSION) {
					this.close(phone, 'protocol');
					return;
				}
				phone.authenticated = true;
				phone.name = String(value.device || 'Phone').slice(0, 100);
				clearTimeout(timeout);
				this.send(phone, {
					type: 'welcome',
					host: {
						name: hostname(),
						version: this.version,
					},
					snapshot: this.cache.snapshot(),
					mediaBase: `${this.publicUrl}/media`,
					vapidPublicKey: this.data.vapid.publicKey,
					apps: APP_CHANNELS.map(channel => channel.id),
				});
				this.announce();
				return;
			}
			if (value.type === 'hello') {
				this.cleanupBrowser(phone);
				return;
			}
			if (value.type === 'subscribe') {
				if (value.chatId !== null && (typeof value.chatId !== 'string' || value.chatId.length > 128)) {
					return;
				}
				const chatChanged = phone.chatId !== value.chatId;
				phone.chatId = value.chatId;
				phone.visible = value.visible !== false;
				// A subscribe that only reports visibility must not reload the chat.
				if (value.chatId) {
					const state = this.browser?.state(value.chatId);
					if (state) this.send(phone, { type: 'browserState', state });
				}
				if (value.chatId && chatChanged) {
					this.post({ type: 'loadChat', sessionId: value.chatId });
				}
			}
			else if (value.type === 'browserWatch' && validBrowserChat(value.chatId) && typeof value.watching === 'boolean') {
				if (value.watching) {
					phone.watches.add(value.chatId);
					this.browser?.watchRemote(value.chatId, phone.id, dataUrl => {
						if (phone.authenticated && phone.socket.bufferedAmount <= 1_000_000) this.send(phone, { type: 'browserFrame', chatId: value.chatId, dataUrl });
					});
				} else {
					phone.watches.delete(value.chatId);
					this.browser?.watchRemote(value.chatId, phone.id, undefined);
				}
			}
			else if (value.type === 'browserViewport' && validBrowserChat(value.chatId) && (value.viewport === null
				|| (value.viewport && typeof value.viewport.width === 'number' && typeof value.viewport.height === 'number'
					&& Number.isFinite(value.viewport.width) && Number.isFinite(value.viewport.height)
					&& value.viewport.width >= 100 && value.viewport.width <= 4000 && value.viewport.height >= 100 && value.viewport.height <= 4000))) {
				if (value.viewport) phone.viewports.add(value.chatId);
				else phone.viewports.delete(value.chatId);
				this.browser?.setRemoteViewport(value.chatId, phone.id, value.viewport);
			}
			else if (value.type === 'browserCommand' && validBrowserChat(value.chatId) && value.command && typeof value.command === 'object') {
				const command = value.command;
				if (command.type === 'back' || command.type === 'forward' || command.type === 'reload'
					|| command.type === 'stop' || command.type === 'close' || command.type === 'signInDone' || command.type === 'signInCancel'
					|| (command.type === 'navigate' && typeof command.url === 'string' && command.url.length <= 2048)) {
					this.browser?.userCommand(value.chatId, command);
				}
			}
			else if (value.type === 'browserInput' && validBrowserChat(value.chatId) && validBrowserInput(value.input)) {
				const chatId = value.chatId;
				const input = value.input;
				void this.browser?.userInput(chatId, input).then(result => {
					if (input.type === 'tap' && phone.authenticated) this.send(phone, { type: 'browserFocus', chatId, editable: result.editable === true });
				}).catch(() => undefined);
			}
			else if (value.type === 'post') {
				const channel = allowedRequest(value.message);
				if (channel) {
					this.ask(phone, channel, value.message as unknown as Record<string, unknown>);
				}
				else if (allowedPost(value.message)) {
					this.deliver(value.message, phone.chatId);
				}
			}
			else if (value.type === 'watchApp') {
				phone.app = typeof value.app === 'string' && appChannel(value.app) ? value.app : null;
			}
			else if (value.type === 'outbox' && Array.isArray(value.ops)) {
				void this.outbox.apply(value.ops).then(({ ids }) => this.send(phone, { type: 'outboxAck', ids })).catch(() => undefined);
			}
			else if (value.type === 'offlineChats' && Array.isArray(value.chatIds)) {
				for (const chatId of new Set(value.chatIds.filter(validBrowserChat).slice(0, OFFLINE_CHAT_LIMIT))) {
					this.offlineQueue = this.offlineQueue.then(() => this.sendOfflineChat(phone, chatId)).catch(() => undefined);
				}
			}
			else if (value.type === 'push') {
				if (value.subscription === null) {
					delete this.data.subscriptions[phone.name];
				}
				else if (typeof value.subscription?.endpoint === 'string' && value.subscription.endpoint.startsWith('https://') && typeof value.subscription.keys?.p256dh === 'string' && typeof value.subscription.keys.auth === 'string') {
					this.data.subscriptions[phone.name] = value.subscription;
				}
				this.save();
			}
			else if (value.type === 'ping') {
				this.send(phone, { type: 'pong' });
			}
		});
	}
	/** The one way a phone action, live or kept from offline, reaches the engine. False: the engine did not take it. */
	private deliver(message: SidebarWebviewMessage, openChatId: string | null): boolean {
		this.markPhoneChat(postChatId(message, openChatId));
		return this.post(message) !== false;
	}
	/** Passes a phone's request on to an app. The answer finds its way back by the request id. */
	private ask(phone: Phone, channel: AppChannel, message: Record<string, unknown>): void {
		const requestId = message.requestId as string;
		phone.asked.set(requestId, {
			acts: channel.acts?.includes(message.type as string) === true,
			...(typeof message.id === 'string' ? { item: message.id } : {}),
		});
		if (this.post({ ...message, requestId: `${PHONE_REQUEST}${phone.id}:${requestId}` }) !== false) return;
		phone.asked.delete(requestId);
		this.sendApp(phone, { type: channel.reply, requestId, ok: false, message: 'Unify is still starting on your PC. Try again in a moment.' });
	}
	/** App messages are not part of the sidebar's own message types. */
	private sendApp(phone: Phone, message: Record<string, unknown>): void {
		this.send(phone, { type: 'host', message: message as unknown as SidebarHostMessage });
	}
	/** Sends an app's message to the phones it is for. */
	private forwardApp(channel: AppChannel, reply: boolean, message: Record<string, unknown>): void {
		for (const [item, chatId] of channel.itemChats?.(message) || []) this.itemChats.set(`${channel.id}:${item}`, chatId);
		if (reply) {
			const id = typeof message.requestId === 'string' ? message.requestId : '';
			const phone = [...this.phones].find(other => id.startsWith(`${PHONE_REQUEST}${other.id}:`));
			if (!phone) return;
			const requestId = id.slice(PHONE_REQUEST.length + phone.id.length + 1);
			const asked = phone.asked.get(requestId);
			phone.asked.delete(requestId);
			if (asked?.acts && message.ok === true) {
				// Starting one names it in the answer; everything else named it in the request.
				const item = asked.item ?? channel.itemChats?.(message)[0]?.[0];
				if (item) this.markPhoneChat(this.itemChats.get(`${channel.id}:${item}`));
			}
			this.sendApp(phone, { ...message, requestId });
			return;
		}
		for (const phone of this.phones) {
			if (!phone.authenticated || phone.app !== channel.id) continue;
			if (phone.socket.bufferedAmount > 1_000_000 && channel.canSkip?.(message)) continue;
			this.sendApp(phone, message);
		}
	}
	/** Asks the engine to replay one chat and sends what it answers to this phone only. */
	private async sendOfflineChat(phone: Phone, chatId: string): Promise<void> {
		const open = (): boolean => phone.socket.readyState === WebSocket.OPEN;
		// Live frames go first.
		while (open() && phone.socket.bufferedAmount > 1_000_000) await pause(200);
		if (!open()) return;
		const messages: SidebarHostMessage[] = [];
		let finish: (loaded: boolean) => void = () => undefined;
		const answered = new Promise<boolean>(resolve => { finish = resolve; });
		const abort = (): void => finish(false);
		const timeout = setTimeout(abort, OFFLINE_CHAT_TIMEOUT);
		phone.socket.once('close', abort);
		this.capture = { chatId, messages, done: () => finish(true) };
		const ask = async (): Promise<void> => {
			while (this.capture?.messages === messages && this.post({ type: 'loadChat', sessionId: chatId }) === false) await pause(500);
		};
		void ask();
		const loaded = await answered;
		clearTimeout(timeout);
		phone.socket.removeListener('close', abort);
		this.capture = undefined;
		const fitted = loaded ? fitChat(messages, OFFLINE_CHAT_SIZE) : undefined;
		if (fitted) this.send(phone, { type: 'offlineChat', chatId, messages: fitted });
	}
	/** Tap every engine host message before renderer delivery. */
	forward(value: unknown): void {
		if (!value || typeof value !== 'object' || typeof (value as {
			type?: unknown;
		}).type !== 'string') {
			return;
		}
		const app = channelOfMessage((value as { type: string }).type);
		if (app) {
			this.forwardApp(app.channel, app.reply, value as Record<string, unknown>);
			return;
		}
		const message = value as SidebarHostMessage;
		this.cache.record(message);
		if (this.capture && isChatMessage(message, this.capture.chatId)) {
			this.capture.messages.push(message);
			if (message.type === 'chatLoaded') this.capture.done();
		}
		for (const phone of this.phones) {
			if (phone.authenticated && shouldForward(message, phone.chatId)) {
				this.send(phone, { type: 'host', message });
			}
		}
		const routed = message as SidebarHostMessage & {
			sessionId?: string;
			title?: string;
			detail?: string;
		};
		// Not every idle runState is the end: a checkpoint or finished subagents continue the task in a new turn.
		const kind = message.type === 'approvalRequest' ? 'approval' : message.type === 'questionRequest' ? 'question' : message.type === 'turnFinished' ? 'done' : undefined;
		if (kind && routed.sessionId && this.data.phoneChats.includes(routed.sessionId) && ![...this.phones].some(phone => phone.authenticated && phone.visible && phone.chatId === routed.sessionId)) {
			void this.push({ title: kind === 'done' ? 'Unify turn finished' : routed.title || `Unify ${kind}`, body: routed.detail || 'Open Unify to respond.', chatId: routed.sessionId, kind });
		}
	}
	/** Remember a chat the phone acted in so its questions and turn finishes push to the phone. */
	private markPhoneChat(chatId: string | undefined): void {
		if (!chatId || chatId.length > 128) {
			return;
		}
		const chats = this.data.phoneChats.filter(id => id !== chatId);
		chats.push(chatId);
		this.data.phoneChats = chats.slice(-PHONE_CHAT_LIMIT);
		this.save();
	}
	private async push(payload: CompanionPushPayload): Promise<void> {
		webpush.setVapidDetails('mailto:notifications@unify.dev', this.data.vapid.publicKey, this.data.vapid.privateKey);
		for (const [device, subscription] of Object.entries(this.data.subscriptions)) {
			try {
				await webpush.sendNotification(subscription, JSON.stringify(payload));
			}
			catch (error) {
				if ([404, 410].includes((error as {
					statusCode?: number;
				}).statusCode || 0)) {
					delete this.data.subscriptions[device];
					this.save();
				}
			}
		}
	}
	async resetPairing(): Promise<CompanionStatus> {
		this.data.token = randomBytes(32).toString('base64url');
		this.data.subscriptions = {};
		this.save();
		this.mailbox.reset();
		for (const phone of this.phones) {
			this.close(phone, 'bad-token');
		}
		if (this.publicUrl) {
			this.status.pairUrl = pairUrl(this.publicUrl, this.data.token, hostname(), this.data.cloudflare?.relayUrl);
			this.status.qrSvg = await QRCode.toString(this.status.pairUrl, { type: 'svg' });
		}
		this.publish();
		this.announce();
		return this.getStatus();
	}
	stop(reason: 'disabled' | 'replaced' = 'disabled'): void {
		this.cancelPublish();
		clearInterval(this.mailboxTimer);
		this.unwatchResume?.();
		this.unwatchResume = undefined;
		this.outbox.stop();
		this.tunnel?.stop();
		this.tunnel = undefined;
		for (const phone of this.phones) {
			this.close(phone, reason);
		}
		this.webSocketServer?.close();
		this.server?.close();
		this.server = undefined;
		this.webSocketServer = undefined;
		this.publicUrl = undefined;
		this.status = { enabled: this.data.enabled, state: 'off', devices: [], cloudflare: this.cloudflareStatus() };
		this.announce();
	}
}
