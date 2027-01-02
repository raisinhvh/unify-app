/** Text another screen wants in the message box of a chat that is about to open. The box takes it once. */
const drafts = new Map<string, string>();

export function setComposerDraft(chatId: string, text: string): void {
  drafts.set(chatId, text);
}

export function takeComposerDraft(chatId: string): string | undefined {
  const text = drafts.get(chatId);
  drafts.delete(chatId);
  return text;
}
