import { createServer, type Server } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { hostname } from 'node:os';
import { basename, join } from 'node:path';
import { mediaFilePath, readMediaIndex } from '../../engine/unify/media/store';
import WebSocket, { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import webpush from 'web-push';
import type { SidebarHostMessage } from '../../engine/sidebar/view';
import { CompanionCache, allowedPost, shouldForward } from './cache';
import { COMPANION_APP_URL, COMPANION_PROTOCOL_VERSION, type CompanionClientEnvelope, type CompanionPushPayload, type CompanionServerEnvelope, type CompanionStatus } from './protocol';
import { QuickTunnel } from './tunnel';
import { deployRelay, publishRelay } from './relay';
interface StoredPairing {
	enabled: boolean;
	token: string;
	vapid: {
		publicKey: string;
		privateKey: string;
	};
	cloudflare?: { accountId: string; accountName: string; relayUrl: string };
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
}
/** Encode the fragment-only pair payload without leaking the token to the Pages origin. */
export function pairUrl(publicUrl: string, token: string, name = hostname(), relayUrl?: string): string {
	const payload = { u: `${publicUrl.replace(/^http/, 'ws')}/ws`, t: token, n: name, v: COMPANION_PROTOCOL_VERSION, ...(relayUrl ? { r: relayUrl } : {}) };
	return `${COMPANION_APP_URL}#pair=${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
}
/** Electron-independent bridge for one desktop process. */
export class CompanionBridge {
	private readonly path: string;
	private readonly cache = new CompanionCache();
	private readonly phones = new Set<Phone>();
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
	constructor(private readonly stateRoot: string, private readonly mediaRoot: string, private readonly version: string, private readonly post: (message: unknown) => void) {
		this.path = join(stateRoot, 'companion.json');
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
			cloudflare: stored.cloudflare,
		};
		this.status = { enabled: this.data.enabled, state: 'off', devices: [], cloudflare: this.cloudflareStatus() };
		this.save();
	}
	private cloudflareStatus(): CompanionStatus['cloudflare'] {
		return this.data.cloudflare ? { state: 'connected', accountName: this.data.cloudflare.accountName, relayUrl: this.data.cloudflare.relayUrl } : { state: 'disconnected' };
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
			this.save();
			this.status.cloudflare = this.cloudflareStatus();
			this.refreshPair();
			this.publish();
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
					createReadStream(path).pipe(response);
				}
				catch {
					response.writeHead(404).end();
				}
			});
			this.webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 15 * 1024 * 1024 });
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
		}
		catch (error) {
			this.stop('disabled');
			this.status.state = 'error';
			this.status.error = String(error);
			this.announce();
		}
		return this.getStatus();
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
		};
		this.phones.add(phone);
		const timeout = setTimeout(() => {
			if (!phone.authenticated) {
				this.close(phone, 'timeout');
			}
		}, 5000);
		socket.on('close', () => {
			clearTimeout(timeout);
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
				if (value.type !== 'hello' || typeof value.token !== 'string' || !this.validToken(value.token)) {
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
				});
				this.announce();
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
				if (value.chatId && chatChanged) {
					this.post({ type: 'loadChat', sessionId: value.chatId });
				}
			}
			else if (value.type === 'post') {
				if (allowedPost(value.message)) {
					this.post(value.message);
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
	/** Tap every engine host message before renderer delivery. */
	forward(value: unknown): void {
		if (!value || typeof value !== 'object' || typeof (value as {
			type?: unknown;
		}).type !== 'string') {
			return;
		}
		const message = value as SidebarHostMessage;
		const previous = this.cache.record(message);
		for (const phone of this.phones) {
			if (phone.authenticated && shouldForward(message, phone.chatId)) {
				this.send(phone, { type: 'host', message });
			}
		}
		const routed = message as SidebarHostMessage & {
			sessionId?: string;
			title?: string;
			detail?: string;
			state?: string;
		};
		const kind = message.type === 'approvalRequest' ? 'approval' : message.type === 'questionRequest' ? 'question' : message.type === 'runState' && routed.state === 'idle' && previous && (previous as {
			state?: string;
		}).state !== 'idle' ? 'done' : undefined;
		if (kind && routed.sessionId && ![...this.phones].some(phone => phone.authenticated && phone.visible && phone.chatId === routed.sessionId)) {
			void this.push({ title: kind === 'done' ? 'Unify turn finished' : routed.title || `Unify ${kind}`, body: routed.detail || 'Open Unify to respond.', chatId: routed.sessionId, kind });
		}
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
