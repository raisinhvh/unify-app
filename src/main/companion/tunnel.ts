import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const VERSION = '2025.8.1';
// Pinned official 2025.8.1 GitHub release asset SHA-256 digests (the release notes' macOS digests differ from asset metadata).
const hashes: Record<string, string> = {
	'cloudflared-windows-amd64.exe': 'b5d598b00cc3a28cabc5812d9f762819334614bae452db4e7f23eefe7b081556',
	'cloudflared-darwin-amd64.tgz': 'f64ad6bddc99053e2c69ff8ec40232bed7826ed495ecbd93be20632b7894b0a1',
	'cloudflared-darwin-arm64.tgz': '2802da687e731e35bbf0edc86645ae6618135f0334c488dd7e0366c7f59ab1ed',
	'cloudflared-linux-amd64': 'a66353004197ee4c1fcb68549203824882bba62378ad4d00d234bdb8251f1114',
	'cloudflared-linux-arm64': '9e2088063c8b8f71ce4b15d65e6f4b1ef345f90c9c15e762cfd2bc8fc63cf22a',
};
const assets: Record<string, string> = {
	'win32-x64': 'cloudflared-windows-amd64.exe',
	// Cloudflare does not publish a native Windows ARM64 asset; Windows runs the x64 build under emulation.
	'win32-arm64': 'cloudflared-windows-amd64.exe',
	'darwin-x64': 'cloudflared-darwin-amd64.tgz',
	'darwin-arm64': 'cloudflared-darwin-arm64.tgz',
	'linux-x64': 'cloudflared-linux-amd64',
	'linux-arm64': 'cloudflared-linux-arm64',
};
/** Owns the quick-tunnel subprocess and its retry timer. */
export class QuickTunnel {
	private child?: ChildProcess;
	private retry?: NodeJS.Timeout;
	private stopped = false;
	private delay = 1000;
	constructor(
		private readonly directory: string,
		private readonly onUrl: (url: string) => void,
		private readonly onProgress: (percent: number) => void,
		private readonly onError: (error: string) => void,
	) {}
	async start(port: number): Promise<void> {
		this.stopped = false;
		const asset = assets[`${process.platform}-${process.arch}`];
		if (!asset) {
			throw new Error('Cloudflared is not available for this platform.');
		}
		mkdirSync(this.directory, { recursive: true });
		const binary = join(this.directory, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
		if (!existsSync(binary)) {
			const download = await fetch(`https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${asset}`);
			if (!download.ok) {
				throw new Error(`Cloudflared download: ${download.status}`);
			}
			const chunks: Uint8Array[] = [];
			const reader = download.body?.getReader();
			if (!reader) {
				throw new Error('Cloudflared download has no body.');
			}
			const length = Number(download.headers.get('content-length'));
			let received = 0;
			while (true) {
				const chunk = await reader.read();
				if (chunk.done) {
					break;
				}
				chunks.push(chunk.value);
				received += chunk.value.length;
				if (length) {
					this.onProgress(Math.min(100, Math.round(received / length * 100)));
				}
			}
			const bytes = Buffer.concat(chunks);
			if (createHash('sha256').update(bytes).digest('hex') !== hashes[asset]) {
				throw new Error('Cloudflared SHA-256 mismatch.');
			}
			if (asset.endsWith('.tgz')) {
				const { gunzipSync } = await import('node:zlib');
				const archive = gunzipSync(bytes);
				// The official darwin tarball contains one cloudflared binary; inspect the tar header and extract only that member.
				let found = false;
				for (let offset = 0; offset + 512 <= archive.length;) {
					const header = archive.subarray(offset, offset + 512);
					const name = header.subarray(0, 100).toString().replace(/\0.*$/, '');
					const size = parseInt(header.subarray(124, 136).toString().replace(/\0.*$/, '').trim(), 8) || 0;
					if (name.endsWith('cloudflared') && size) {
						writeFileSync(binary, archive.subarray(offset + 512, offset + 512 + size), { mode: 0o755 });
						found = true;
						break;
					}
					offset += 512 + Math.ceil(size / 512) * 512;
				}
				if (!found) {
					throw new Error('Cloudflared binary missing from archive.');
				}
			}
			else {
				writeFileSync(binary, bytes, { mode: 0o755 });
			}
		}
		if (!this.stopped) {
			this.launch(binary, port);
		}
	}
	private launch(binary: string, port: number): void {
		if (this.stopped) {
			return;
		}
		this.child = spawn(binary, ['tunnel', '--url', `http://127.0.0.1:${port}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
		let output = '';
		let announced = false;
		const parse = (chunk: Buffer): void => {
			// cloudflared keeps logging after it prints the URL; announce it once per launch.
			if (announced) {
				return;
			}
			output = (output + chunk.toString()).slice(-8192);
			const url = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i)?.[0];
			if (!url) {
				return;
			}
			announced = true;
			this.delay = 1000;
			this.onUrl(url);
		};
		this.child.stdout?.on('data', parse);
		this.child.stderr?.on('data', parse);
		this.child.on('error', error => this.onError(error.message));
		this.child.on('exit', () => {
			this.child = undefined;
			if (!this.stopped) {
				this.onError('Quick tunnel disconnected; reconnecting.');
				this.retry = setTimeout(() => this.launch(binary, port), this.delay);
				this.delay = Math.min(this.delay * 2, 30000);
			}
		});
	}
	stop(): void {
		this.stopped = true;
		if (this.retry) {
			clearTimeout(this.retry);
		}
		this.child?.kill();
	}
}
