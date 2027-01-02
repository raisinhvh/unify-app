/** What is being made right now and not in any record: clips on their way into a video, and exports. */
import { createStore, reconcile } from 'solid-js/store';
import type { ClipInMaking, MediaInfo } from '@engine/creatives/types';
import { creativeRequest, onCreativePush } from './adapter';
import { creativesStore } from './state';

const [making, setMaking] = createStore<Record<string, ClipInMaking[]>>({});
const [exporting, setExporting] = createStore<Record<string, number | undefined>>({});

export const clipsInMaking = (creative: string): readonly ClipInMaking[] => making[creative] ?? [];

/** 0..1 while the video is being exported. */
export const exportProgress = (creative: string): number | undefined => exporting[creative];

onCreativePush(push => {
  if (push.type === 'creativeMaking') setMaking(push.id, reconcile(push.clips, { key: 'id' }));
  if (push.type === 'creativeExporting') setExporting(push.id, push.done);
  if (push.type === 'creativeRemoved') {
    setMaking(push.id, []);
    setExporting(push.id, undefined);
  }
});

/** The address of a file in media/ or layers/, for an <img>, <video> or fetch. */
export const fileUrl = (creative: string, file: string): string => `${creativesStore.mediaBase}${creative}/${file}`;

const infos = new Map<string, Promise<MediaInfo>>();

/** The strip, loudness and length of a recording. A media file never changes, so it is asked for once. */
export function mediaInfo(creative: string, file: string): Promise<MediaInfo> {
  const key = `${creative}/${file}`;
  const known = infos.get(key);
  if (known) return known;
  const asked = creativeRequest('creativeMedia', { id: creative, file });
  infos.set(key, asked);
  asked.catch(() => infos.delete(key));
  return asked;
}
