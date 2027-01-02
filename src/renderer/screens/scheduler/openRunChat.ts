/** Shows a run's chat in Chats. Apart from state.ts, which the phone view also uses and has no desktop router. */
import { navigate } from '../../router';
import { openChatFromList } from '../chats/openChat';

export function openRunChat(chatId: string): void {
  navigate('chats');
  openChatFromList(chatId, false);
}
