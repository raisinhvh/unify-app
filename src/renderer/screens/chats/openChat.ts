/**
 * Opening a chat from a list. Apart from ChatsPanel, so state modules can use it without importing components: in the dev
 * build an edit to a component marks all that imports it as changed, and the next hot reload then loads a second, empty
 * copy of that state (test/renderer-state-imports.test.mjs).
 */
import { post } from '../../bridge';
import { openChat } from '../../shell/layout';
import { markRead } from '../../store';

/** Opens a chat in the focused pane (or beside the others) and tells the engine which chat is active. */
export function openChatFromList(sessionId: string, beside: boolean): void {
  openChat(sessionId, { beside });
  markRead(sessionId);
  post({ type: 'selectSession', sessionId });
}
