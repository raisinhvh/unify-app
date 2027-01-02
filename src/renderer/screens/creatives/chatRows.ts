/**
 * The rows of a creative's little chat, made from its chat's timeline and its record: the brief, what the agent says,
 * the work in between as short lines, the user's notes where they were sent, and the changes to the style that the agent
 * suggested.
 */
import type { Creative, CreativeNote, StyleChange } from '@engine/creatives/types';
import type { SidebarTimelineItem, SidebarToolEvent } from '../../protocol';

type Entry<Kind extends SidebarTimelineItem['kind']> = Extract<SidebarTimelineItem, { kind: Kind }>;

export interface PastStep {
  id: string;
  label: string;
  failed?: boolean;
}

export type ChatRow =
  | { id: string; kind: 'user'; text: string }
  | { id: string; kind: 'note'; note: CreativeNote }
  | { id: string; kind: 'line'; text: string }
  | { id: string; kind: 'assistant'; entry: Entry<'message'> }
  | { id: string; kind: 'media'; entry: Entry<'media'> }
  | { id: string; kind: 'approval'; entry: Entry<'approval'> }
  | { id: string; kind: 'question'; entry: Entry<'question'> }
  | { id: string; kind: 'work'; tools: SidebarToolEvent[] }
  | { id: string; kind: 'styleChange'; change: StyleChange }
  /** The chat is gone or was cut: the steps the record kept. */
  | { id: string; kind: 'steps'; steps: PastStep[] };

type StyleChangeRow = Extract<ChatRow, { kind: 'styleChange' }>;
type Source = SidebarTimelineItem | StyleChangeRow | { id: string; kind: 'userNote'; note: CreativeNote };
type SourceRecord = Pick<Creative, 'notes' | 'steps' | 'styleChanges'>;

const noteSource = (note: CreativeNote): Source => ({ id: `note:${note.id}`, kind: 'userNote', note });
const styleChangeRow = (change: StyleChange): StyleChangeRow => ({ id: `style:${change.id}`, kind: 'styleChange', change });

/** The calls that leave a step in the record. */
const makesStep = (entry: SidebarTimelineItem): boolean => (
  entry.kind === 'tool'
  && entry.event.kind !== 'edit'
  && /^(creative[ _])?(edit|stage|render|show)$/i.test(entry.event.title)
);

/* Suggested changes to the style --------------------------------------------------------------------------- */

interface SuggestCall {
  /** Place of the entry in the timeline. */
  index: number;
  /** Place among the calls of a batch, when it was made inside one. */
  child?: number;
  /** As the agent wrote it, when the call still has it. */
  title?: string;
  complete: boolean;
}

const suggestsStyle = (title: string): boolean => /^(creative[ _])?suggest[ _]style$/i.test(title);
const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();

function suggestedTitle(full: string | undefined): string | undefined {
  const quoted = /"title"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(full ?? '')?.[1];
  if (!quoted) return undefined;
  try {
    return plain(String(JSON.parse(quoted))) || undefined;
  } catch {
    return undefined;
  }
}

/** The calls that made a suggestion, or may be about to, in the order they were made. Failed ones made none. */
function suggestCalls(timeline: SidebarTimelineItem[]): SuggestCall[] {
  const calls: SuggestCall[] = [];
  const add = (call: Pick<SidebarToolEvent, 'title' | 'full' | 'state'>, index: number, child?: number) => {
    if (!suggestsStyle(call.title) || (call.state !== 'complete' && call.state !== 'running')) return;
    calls.push({ index, child, title: suggestedTitle(call.full), complete: call.state === 'complete' });
  };
  timeline.forEach((entry, index) => {
    if (entry.kind !== 'tool') return;
    if (entry.event.children?.length) entry.event.children.forEach((item, child) => add(item, index, child));
    else add(entry.event, index);
  });
  return calls;
}

/**
 * Which call made which change. The title tells for sure, also when the record is a moment ahead of the chat or behind
 * it. Where it does not, they are counted from the end, because the beginning of a chat may be cut.
 */
function matchChanges(timeline: SidebarTimelineItem[], changes: StyleChange[]): Map<StyleChange, SuggestCall> {
  const matched = new Map<StyleChange, SuggestCall>();
  if (!changes.length) return matched;
  const calls = suggestCalls(timeline).reverse();
  const newest = [...changes].reverse();
  const used = new Set<SuggestCall>();
  for (const call of calls) {
    const change = call.title && newest.find(item => !matched.has(item) && plain(item.title) === call.title);
    if (!change) continue;
    matched.set(change, call);
    used.add(call);
  }
  const unknown = calls.filter(call => call.complete && !used.has(call));
  for (const change of newest) {
    if (matched.has(change)) continue;
    const call = unknown.shift();
    if (!call) break;
    matched.set(change, call);
  }
  return matched;
}

/** The entry without the calls that are shown as a suggestion, or nothing when that was all of it. */
function withoutCalls(entry: Entry<'tool'>, calls: SuggestCall[]): Entry<'tool'> | undefined {
  if (!calls.length) return entry;
  const taken = new Set(calls.map(call => call.child));
  const children = entry.event.children?.filter((_, child) => !taken.has(child));
  return children?.length ? { ...entry, event: { ...entry.event, children } } : undefined;
}

/* Notes ---------------------------------------------------------------------------------------------------- */

/** How many of the waiting notes, from `from` on, a message of the user consists of. */
function notesInMessage(text: string, notes: CreativeNote[], from: number): number {
  let rest = text.trim();
  let count = 0;
  while (from + count < notes.length) {
    const words = notes[from + count].text.trim();
    if (!words || !rest.startsWith(words)) break;
    rest = rest.slice(words.length).trimStart();
    count += 1;
  }
  return count;
}

/**
 * The timeline with the notes and the suggested changes in it. Notes that reached the agent in the middle of its work
 * have no message there.
 */
function withRecord(
  timeline: SidebarTimelineItem[],
  creative: SourceRecord,
  anchors: Record<string, string>,
): Source[] {
  const { notes } = creative;
  const message = new Map<string, CreativeNote[]>();
  const place = new Map<string, number>();
  timeline.forEach((entry, index) => {
    if (entry.kind !== 'message' || entry.role !== 'user') return;
    for (let from = 0; from < notes.length; from += 1) {
      if (place.has(notes[from].id)) continue;
      const count = notesInMessage(entry.text, notes, from);
      if (!count) continue;
      const found = notes.slice(from, from + count);
      message.set(entry.id, found);
      for (const note of found) place.set(note.id, index);
      return;
    }
  });

  const stepPlaces = timeline.flatMap((entry, index) => (makesStep(entry) ? [index] : []));
  /** Before which entry something from `at` belongs, by the steps that were made after it. */
  const placeByTime = (at: number): number => {
    const later = creative.steps.filter(step => step.at > at).length;
    return later ? stepPlaces[Math.max(0, stepPlaces.length - later)] ?? timeline.length : timeline.length;
  };
  const before = new Map<number, CreativeNote[]>();
  let earliest = 0;
  notes.forEach((note, index) => {
    const known = place.get(note.id);
    if (known !== undefined) {
      earliest = Math.max(earliest, known + 1);
      return;
    }
    const anchor = anchors[note.id] ? timeline.findIndex(entry => entry.id === anchors[note.id]) : -1;
    const at = anchor < 0 ? placeByTime(note.at) : anchor + 1;
    const next = notes.slice(index + 1).find(item => place.has(item.id));
    const latest = next ? place.get(next.id)! : timeline.length;
    earliest = Math.max(earliest, Math.min(at, latest));
    before.set(earliest, [...(before.get(earliest) ?? []), note]);
  });

  const changes = creative.styleChanges ?? [];
  const calls = matchChanges(timeline, changes);
  const suggested = new Map<number, StyleChange[]>();
  const changesBefore = new Map<number, StyleChange[]>();
  earliest = 0;
  changes.forEach((change, index) => {
    const call = calls.get(change);
    if (call) {
      suggested.set(call.index, [...(suggested.get(call.index) ?? []), change]);
      earliest = Math.max(earliest, call.index + 1);
      return;
    }
    const next = changes.slice(index + 1).find(item => calls.has(item));
    const latest = next ? calls.get(next)!.index : timeline.length;
    earliest = Math.max(earliest, Math.min(placeByTime(change.at), latest));
    changesBefore.set(earliest, [...(changesBefore.get(earliest) ?? []), change]);
  });

  const sources: Source[] = [];
  const addBefore = (index: number) => {
    const placed = [
      ...(before.get(index) ?? []).map(note => ({ at: note.at, source: noteSource(note) })),
      ...(changesBefore.get(index) ?? []).map(change => ({ at: change.at, source: styleChangeRow(change) })),
    ];
    sources.push(...placed.sort((first, second) => first.at - second.at).map(item => item.source));
  };
  timeline.forEach((entry, index) => {
    addBefore(index);
    const found = message.get(entry.id);
    if (found) {
      sources.push(...found.map(noteSource));
      return;
    }
    const made = suggested.get(index) ?? [];
    const rest = entry.kind === 'tool' ? withoutCalls(entry, made.map(change => calls.get(change)!)) : entry;
    if (rest) sources.push(rest);
    sources.push(...made.map(styleChangeRow));
  });
  addBefore(timeline.length);
  return sources;
}

/** Steps, notes and suggested changes in the order they happened. */
function fromRecord(creative: SourceRecord): ChatRow[] {
  const rows: ChatRow[] = [];
  const others: { at: number; row: ChatRow }[] = [
    ...creative.notes.map(note => ({ at: note.at, row: { id: `note:${note.id}`, kind: 'note', note } as const })),
    ...(creative.styleChanges ?? []).map(change => ({ at: change.at, row: styleChangeRow(change) })),
  ].sort((first, second) => first.at - second.at);
  const addOthers = (until: number) => {
    while (others.length && others[0].at <= until) rows.push(others.shift()!.row);
  };
  for (const step of creative.steps) {
    addOthers(step.at);
    const last = rows.at(-1);
    if (last?.kind === 'steps') last.steps.push(step);
    else rows.push({ id: `steps:${step.id}`, kind: 'steps', steps: [step] });
  }
  addOthers(Infinity);
  return rows;
}

export function chatRows(
  timeline: SidebarTimelineItem[],
  creative: SourceRecord & Pick<Creative, 'brief'>,
  anchors: Record<string, string>,
): ChatRow[] {
  const rows: ChatRow[] = [];
  const brief = creative.brief.trim();
  if (brief) rows.push({ id: 'brief', kind: 'user', text: brief });
  if (!timeline.some(entry => entry.kind === 'tool' || (entry.kind === 'message' && entry.role === 'assistant'))) {
    const waiting = timeline.filter((entry): entry is Entry<'question'> | Entry<'approval'> => (
      entry.kind === 'question' || entry.kind === 'approval'
    ));
    return [...rows, ...fromRecord(creative), ...waiting.map(entry => ({ id: entry.id, kind: entry.kind, entry }) as ChatRow)];
  }

  let first = true;
  let work: Extract<ChatRow, { kind: 'work' }> | undefined;
  const add = (row: ChatRow) => {
    work = undefined;
    rows.push(row);
  };
  for (const entry of withRecord(timeline, creative, anchors)) {
    switch (entry.kind) {
      case 'userNote':
        add({ id: entry.id, kind: 'note', note: entry.note });
        break;
      case 'styleChange':
        add(entry);
        break;
      case 'message': {
        if (entry.role === 'assistant') {
          add({ id: entry.id, kind: 'assistant', entry });
          break;
        }
        const text = entry.text.trim();
        // The first message is the brief, which is there already.
        if (!first || !brief) {
          add(text === 'Continue'
            ? { id: entry.id, kind: 'line', text: 'Resumed' }
            : { id: entry.id, kind: 'user', text });
        }
        first = false;
        break;
      }
      case 'tool':
        if (work) work.tools.push(entry.event);
        else {
          work = { id: `work:${entry.id}`, kind: 'work', tools: [entry.event] };
          rows.push(work);
        }
        break;
      case 'media':
      case 'approval':
      case 'question':
        add({ id: entry.id, kind: entry.kind, entry } as ChatRow);
        break;
      // Lines of Unify itself, changed files, helpers and cards of other tools have no place here.
      default:
        break;
    }
  }
  return rows;
}
