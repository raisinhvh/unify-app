/**
 * Voice dictation: commands, the Whisper engine, start, audio and stop.
 *
 * The window with the microphone picks a session id and sends its audio under it. One session records at a time:
 * starting another one anywhere stops the first, which still delivers what was already said under its own id.
 */
import type { Host as ExtensionHost } from '../extension';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { Dictation, normalizeVoiceCommands, VoiceCommand } from '../voice/dictation';
import { installedWhisper, installWhisper, WHISPER_DOWNLOAD_BYTES, WhisperEngine } from '../voice/whisperInstall';
import { WhisperServer } from '../voice/whisperServer';

export function voiceCommands(this: ExtensionHost): VoiceCommand[] {
  return normalizeVoiceCommands(vscode.workspace.getConfiguration('unify').get<unknown>('voice.commands'));
}

/** Downloads local Whisper once, with a progress notification; shared by overlapping starts. */
export function whisperEngine(this: ExtensionHost): Promise<WhisperEngine> {
  const root = join(this.context.globalStorageUri.fsPath, 'whisper');
  const installed = installedWhisper(root);
  if (installed) return Promise.resolve(installed);
  this.whisperInstall ??= Promise.resolve(vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification,
    title: `Downloading local Whisper for voice input (${Math.round(WHISPER_DOWNLOAD_BYTES / 1_000_000)} MB, one time)`,
  }, async progress => {
    let reported = 0;
    return installWhisper(root, fraction => {
      const percent = Math.floor(fraction * 100);
      if (percent > reported) {
        progress.report({ increment: percent - reported, message: `${percent}%` });
        reported = percent;
      }
    });
  })).finally(() => { this.whisperInstall = undefined; });
  return this.whisperInstall;
}

/** Stops the running session gracefully, or cancels one that is still downloading Whisper. */
function endVoice(host: ExtensionHost): void {
  const session = host.voiceSession;
  const dictation = host.dictation;
  host.voiceSession = undefined;
  host.dictation = undefined;
  if (dictation) dictation.stop();
  else if (session) void host.sidebar.postMessage({ type: 'voiceState', session, state: 'off' });
}

export function stopVoice(this: ExtensionHost, session: string): void {
  if (session === this.voiceSession) endVoice(this);
}

/** Audio from the microphone: base64 of little-endian 16-bit samples, 16 kHz mono. */
export function voiceAudio(this: ExtensionHost, session: string, data: string): void {
  if (session !== this.voiceSession || !this.dictation) return;
  const bytes = Buffer.from(data, 'base64');
  const samples = new Int16Array(bytes.length >> 1);
  for (let index = 0; index < samples.length; index++) samples[index] = bytes.readInt16LE(index * 2);
  this.dictation.push(samples);
}

/** Speech from now on belongs to another text box of the same window. */
export function cutVoice(this: ExtensionHost, session: string, target: number): void {
  if (session === this.voiceSession) this.dictation?.cut(target);
}

export async function startVoice(this: ExtensionHost, session: string): Promise<void> {
  endVoice(this);
  this.voiceSession = session;
  const post = (message: Parameters<typeof this.sidebar.postMessage>[0]) => void this.sidebar.postMessage(message);
  let engine = installedWhisper(join(this.context.globalStorageUri.fsPath, 'whisper'));
  if (!engine) {
    post({ type: 'voiceState', session, state: 'downloading' });
    try {
      engine = await this.whisperEngine();
    } catch (error) {
      const message = `Could not download local Whisper: ${error instanceof Error ? error.message : String(error)}`;
      this.output.appendLine(`Voice input stopped: ${message}`);
      if (session !== this.voiceSession) return;
      this.voiceSession = undefined;
      post({ type: 'voiceState', session, state: 'off', error: message });
      return;
    }
    if (session !== this.voiceSession) return;
  }
  this.whisperServer ??= new WhisperServer(engine);
  const server = this.whisperServer;
  server.warm();
  this.dictation = new Dictation(this.voiceCommands(), (samples, live) => server.transcribe(samples, live), {
    onText: (target, utterance, text) => post({ type: 'voiceText', session, target, utterance, text }),
    onResult: (target, utterance, parts) => post({ type: 'voiceResult', session, target, utterance, parts }),
    onStopped: error => {
      if (session === this.voiceSession) {
        this.voiceSession = undefined;
        this.dictation = undefined;
      }
      if (error) this.output.appendLine(`Voice input stopped: ${error}`);
      post({ type: 'voiceState', session, state: 'off', error });
    },
  });
  post({ type: 'voiceState', session, state: 'listening' });
}
