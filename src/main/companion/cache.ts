import { COMPANION_ALLOWED_POSTS } from './protocol';
import type { SidebarHostMessage, SidebarWebviewMessage } from '../../engine/sidebar/view';

const snapshotTypes = [
	'sessionState',
	'accountState',
	'accountsState',
	'usageState',
	'agentRoster',
	'approvalState',
	'modelState',
	'slashCommandsState',
	'scheduledPromptsState',
	'subagentProfilesState',
	'toolpacksState',
	'instructionsState',
	'customizeState',
	'syncState',
	'unifyFeaturesState',
	'githubState',
] as const;
const globalTypes = new Set<string>([
	...snapshotTypes,
	'sessionDeleted',
	'runState',
	'queueState',
	'approvalRequest',
	'approvalResolved',
	'questionRequest',
	'questionResolved',
	'error',
	'progressNotice',
	'shutdownArmed',
	'shutdownCountdown',
	'shutdownWaiting',
	'shutdownCancelled',
	'shutdownFailed',
]);
const chatTypes = new Set([
	'timelineState',
	'chatLoaded',
	'userMessage',
	'assistantDelta',
	'assistantMessage',
	'toolEvent',
	'subagentEvent',
	'mediaMessage',
	'noteMessage',
	'workflowEvent',
	'jobState',
	'backgroundProcesses',
	'chatDiffState',
	'agentMessage',
]);

/** Check the exact forwarding allowlist and subscribed chat. */
export function shouldForward(message: SidebarHostMessage, chatId: string | null): boolean {
	if (globalTypes.has(message.type)) {
		return true;
	}
	if (!chatId || !chatTypes.has(message.type)) {
		return false;
	}
	const routed = message as SidebarHostMessage & { sessionId?: string; chatId?: string };
	return (routed.sessionId ?? routed.chatId) === chatId;
}

/** Reject unknown phone actions and actions that could navigate the desktop. */
export function allowedPost(value: unknown): value is SidebarWebviewMessage {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const message = value as Record<string, unknown>;
	if (typeof message.type !== 'string' || !(COMPANION_ALLOWED_POSTS as readonly string[]).includes(message.type)) {
		return false;
	}
	if (message.type === 'newSession') {
		return message.background === true && typeof message.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(message.id);
	}
	if (message.type === 'renameSession' && (typeof message.name !== 'string' || !message.name.trim())) {
		return false;
	}
	if ((message.type === 'sendPrompt' || message.type === 'cancel') && (typeof message.chatId !== 'string' || !message.chatId)) {
		return false;
	}
	return true;
}

/** Latest global state and unresolved interruptions in protocol snapshot order. */
export class CompanionCache {
	private readonly globals = new Map<string, SidebarHostMessage>();
	private readonly runs = new Map<string, SidebarHostMessage>();
	private readonly queues = new Map<string, SidebarHostMessage>();
	private readonly pending = new Map<string, SidebarHostMessage>();

	record(message: SidebarHostMessage): SidebarHostMessage | undefined {
		const routed = message as SidebarHostMessage & { sessionId?: string; id?: string };
		if ((snapshotTypes as readonly string[]).includes(message.type)) {
			this.globals.set(message.type, message);
		}
		if (message.type === 'runState' && routed.sessionId) {
			const previous = this.runs.get(routed.sessionId);
			this.runs.set(routed.sessionId, message);
			return previous;
		}
		if (message.type === 'queueState' && routed.sessionId) {
			this.queues.set(routed.sessionId, message);
		}
		if ((message.type === 'approvalRequest' || message.type === 'questionRequest') && routed.id) {
			this.pending.set(`${message.type}:${routed.id}`, message);
		}
		if ((message.type === 'approvalResolved' || message.type === 'questionResolved') && routed.id) {
			const requestType = message.type === 'approvalResolved' ? 'approvalRequest' : 'questionRequest';
			this.pending.delete(`${requestType}:${routed.id}`);
		}
		return undefined;
	}

	snapshot(): SidebarHostMessage[] {
		const globals = snapshotTypes.map(type => this.globals.get(type)).filter((message): message is SidebarHostMessage => !!message);
		return [...globals, ...this.runs.values(), ...this.queues.values(), ...this.pending.values()];
	}
}
