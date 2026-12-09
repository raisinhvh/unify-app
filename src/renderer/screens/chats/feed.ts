import type { SidebarTimelineItem, SidebarToolEvent } from '../../protocol';
import type { MediaItem } from '../../components/media';

export type AgentBubbleItem = { id: string; kind: 'agentBubble'; direction: 'to' | 'from'; name: string; text: string };
export type FeedSource = SidebarTimelineItem | AgentBubbleItem;
export type FeedItem =
  | Exclude<FeedSource, { kind: 'tool' } | { kind: 'diff' }>
  | { id: string; kind: 'toolbatch'; tools: SidebarToolEvent[] }
  | { id: string; kind: 'edit'; event: SidebarToolEvent };

/** Pair a user's separate attachment entry with its message, leaving image-only sends visible. */
export function pairUserMedia(timeline: SidebarTimelineItem[]): { media: Map<string, MediaItem[]>; hidden: Set<string> } {
  const userMessages = new Set(
    timeline.filter(entry => entry.kind === 'message' && entry.role === 'user').map(entry => entry.id),
  );
  const media = new Map<string, MediaItem[]>();
  const hidden = new Set<string>();
  for (const entry of timeline) {
    if (entry.kind !== 'media') continue;
    const match = /^(user|history)-media:(.+)$/.exec(entry.id);
    if (!match) continue;
    const messageId = `${match[1]}:${match[2]}`;
    if (!userMessages.has(messageId)) continue;
    media.set(messageId, [...(media.get(messageId) || []), ...entry.items]);
    hidden.add(entry.id);
  }
  return { media, hidden };
}

interface PendingBatch {
  id: string;
  tools: SidebarToolEvent[];
  last: SidebarToolEvent;
}

/** Cache derived rows by their source event, preserving row identity for unchanged batches. */
const editFeedItems = new WeakMap<SidebarToolEvent, FeedItem>();
const batchFeedItems = new WeakMap<SidebarToolEvent, { id: string; item: FeedItem }>();

export function feedItems(
  timeline: FeedSource[],
  hiddenMedia: ReadonlySet<string>,
  keepSubagentTools = false,
  editRows = true,
): FeedItem[] {
  const items: FeedItem[] = [];
  let batch: PendingBatch | undefined;
  const flushBatch = () => {
    const run = batch;
    if (!run) return;
    const cached = batchFeedItems.get(run.last);
    let reusable: Extract<FeedItem, { kind: 'toolbatch' }> | undefined;
    if (cached?.id === run.id && cached.item.kind === 'toolbatch') {
      const tools = cached.item.tools;
      if (tools.length === run.tools.length && tools.every((tool, index) => tool === run.tools[index])) reusable = cached.item;
    }
    if (reusable) items.push(reusable);
    else {
      const item: FeedItem = { id: run.id, kind: 'toolbatch', tools: run.tools };
      batchFeedItems.set(run.last, { id: run.id, item });
      items.push(item);
    }
    batch = undefined;
  };
  for (const entry of timeline) {
    if (entry.kind === 'tool') {
      if (entry.event.kind === 'subagent' && !keepSubagentTools) continue;
      if (entry.event.kind === 'edit' && editRows) {
        flushBatch();
        let item = editFeedItems.get(entry.event);
        if (!item) {
          item = { id: entry.id, kind: 'edit', event: entry.event };
          editFeedItems.set(entry.event, item);
        }
        items.push(item);
        continue;
      }
      if (batch) {
        batch.tools.push(entry.event);
        batch.last = entry.event;
      } else batch = { id: `batch:${entry.id}`, tools: [entry.event], last: entry.event };
    } else {
      if (entry.kind === 'diff' || hiddenMedia.has(entry.id)) continue;
      flushBatch();
      items.push(entry);
    }
  }
  flushBatch();
  return items;
}
