/**
 * Types dictated words into one text box, through the same input events as a keyboard, so any box works.
 *
 * The phrase being spoken is a draft: every update replaces it in place. The user can keep typing meanwhile. Edits
 * before or after the draft just move it; an edit inside it (or sending the message) makes the draft theirs, and
 * the rest of that phrase is dropped instead of overwriting them.
 */
import type { VoicePart } from '../../engine/voice/dictation';
import { editBetween, joinParts, moveRange, spaced, type TextEdit, type TextRange } from './draftText';

export type TextField = HTMLInputElement | HTMLTextAreaElement;

const phraseMemory = 20;

/** A plain text box that can be typed in. Number, password and address boxes are left out: speech never fits them. */
export function isTextField(node: unknown): node is TextField {
  if (!(node instanceof HTMLTextAreaElement) && !(node instanceof HTMLInputElement && ['text', 'search'].includes(node.type))) return false;
  if (node.disabled || node.readOnly || !node.isConnected) return false;
  if (node.inputMode === 'none' || node.inputMode === 'numeric' || node.inputMode === 'decimal') return false;
  return !node.closest('.monaco-editor, .xterm, .bc-remote-keyboard, [data-dictation="off"]');
}

export class DictationField {
  private known: string;
  private draft?: TextRange & { utterance: number };
  /** Finished phrases still in the box, newest last, for "scratch that". */
  private phrases: TextRange[] = [];
  private takenOver = false;

  /** `onTakenOver`: the user edited the phrase being spoken, so this object types nothing more. `onStop`: "stop listening" was said. */
  public constructor(public readonly element: TextField, private readonly onTakenOver: () => void, private readonly onStop: () => void) {
    this.known = element.value;
  }

  /** Catches up with edits made by the user or the app. */
  public sync(): void {
    const edit = editBetween(this.known, this.element.value);
    if (!edit) return;
    this.known = this.element.value;
    this.follow(edit);
    if (!this.draft) return;
    const moved = moveRange(this.draft, edit);
    if (moved) {
      this.draft = { ...moved, utterance: this.draft.utterance };
    } else {
      this.draft = undefined;
      this.takenOver = true;
      this.onTakenOver();
    }
  }

  /** Shows the phrase so far. */
  public show(utterance: number, text: string): void {
    this.sync();
    if (this.takenOver) return;
    if (this.draft && this.draft.utterance !== utterance) this.draft = undefined;
    this.draft = { ...this.write(this.draft ?? this.selection(), text), utterance };
  }

  /** The phrase is finished: puts its final text in and runs its commands. */
  public finish(utterance: number, parts: readonly VoicePart[]): void {
    this.sync();
    if (this.takenOver) return;
    const before = this.known;
    let range: TextRange | undefined = this.draft?.utterance === utterance ? this.draft : undefined;
    this.draft = undefined;
    const steps = joinParts(parts);
    // Live text that turned out to be only a command (or nothing) goes away before the command runs.
    if (range && (!steps[0] || !('text' in steps[0]))) {
      this.write(range, '');
      range = undefined;
    }
    for (const step of steps) {
      if ('text' in step) {
        const written = this.write(range ?? this.selection(), step.text);
        range = undefined;
        if (written.end > written.start) this.phrases = [...this.phrases, written].slice(-phraseMemory);
      } else if (step.action === 'stop') {
        this.onStop();
      } else if (step.action === 'send') {
        this.send();
      } else if (step.action === 'clear') {
        this.write({ start: 0, end: this.known.length }, '');
      } else if (step.action === 'deletePhrase') {
        const last = this.phrases.pop();
        if (last) this.write(last, '');
      } else {
        const caret = this.selection().start;
        const kept = this.known.slice(0, caret).replace(/\s*\S+\s*$/, '');
        this.write({ start: kept.length, end: caret }, '');
      }
    }
    this.commit(before);
  }

  private selection(): TextRange {
    const end = this.element.selectionEnd ?? this.known.length;
    return { start: Math.min(this.element.selectionStart ?? end, end), end };
  }

  private follow(edit: TextEdit): void {
    this.phrases = this.phrases.map(phrase => moveRange(phrase, edit)).filter(phrase => phrase !== undefined);
  }

  /** Replaces `range`; returns where the text (with its spaces) ended up. The caret follows when it was there. */
  private write(range: TextRange, text: string): TextRange {
    const field = this.element;
    const value = this.known;
    const multiline = field instanceof HTMLTextAreaElement;
    let inserted = spaced(multiline ? text : text.replace(/\s*\n\s*/g, ' '), value.slice(0, range.start), value.slice(range.end));
    if (field.maxLength >= 0) inserted = inserted.slice(0, Math.max(0, field.maxLength - value.length + range.end - range.start));
    const written = { start: range.start, end: range.start + inserted.length };
    if (value.slice(range.start, range.end) === inserted) return written;

    const shift = inserted.length - (range.end - range.start);
    const caretStart = field.selectionStart ?? value.length;
    const caretEnd = field.selectionEnd ?? caretStart;
    const caretHere = caretEnd >= range.start && caretStart <= range.end;
    const place = (at: number) => (at > range.start ? Math.max(range.start, at + shift) : at);
    const scrolledToEnd = field.scrollHeight - field.scrollTop - field.clientHeight < 40;
    field.setRangeText(inserted, range.start, range.end, 'preserve');
    if (caretHere) field.setSelectionRange(written.end, written.end);
    else field.setSelectionRange(place(caretStart), place(caretEnd));
    this.known = field.value;
    this.follow({ ...range, inserted: inserted.length });
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: inserted }));
    if (scrolledToEnd) field.scrollTop = field.scrollHeight;
    if (!multiline && caretHere && written.end === this.known.length) field.scrollLeft = field.scrollWidth;
    return written;
  }

  private send(): void {
    const field = this.element;
    if (field.form) {
      field.form.requestSubmit();
      return;
    }
    const enter = { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, ctrlKey: field instanceof HTMLTextAreaElement };
    field.dispatchEvent(new KeyboardEvent('keydown', enter));
    field.dispatchEvent(new KeyboardEvent('keyup', enter));
  }

  /** Boxes that save on blur would miss words that arrive after the user has already left them. */
  private commit(before: string): void {
    const field = this.element;
    if (document.activeElement === field || field.value === before) return;
    field.dispatchEvent(new Event('change', { bubbles: true }));
    field.dispatchEvent(new FocusEvent('blur'));
  }
}
