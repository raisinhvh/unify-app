/**
 * Dev only: the mock's video. A short fight video of generated recordings, and an agent that keeps working on it: it
 * makes clips, trims them, changes their volume and moves the title.
 */
import {
  emptyPicture,
  newLayer,
  newTime,
  type ClipTime,
  type Layer,
  type LayerContent,
  type MotionKey,
  type Picture,
  type PictureChange,
} from '@engine/creatives/picture';
import type { ClipInMaking, Creative, CreativePush } from '@engine/creatives/types';
import type { ChatMock } from './chatMock';
import { placed, textContent } from './layers';
import { effect } from './fightPicture';
import { videoMedia } from './videoMedia';
import c1 from './c1.jpg';
import s1 from './s1.jpg';
import s5 from './s5.jpg';

export const videoId = 'golem-video';

const full = () => placed(960, 540, 1920, 1080);

function recording(name: string): LayerContent {
  const file = `media/${name}.mp4`;
  const { duration, sound } = videoMedia[file];
  return { type: 'video', file, width: 1920, height: 1080, duration, sound };
}

function sound(name: string): LayerContent {
  const file = `media/${name}.m4a`;
  return { type: 'audio', file, duration: videoMedia[file].duration };
}

function clip(id: string, name: string, content: LayerContent, time: Partial<ClipTime> & { start: number; length: number }): Layer {
  const layer = newLayer(id, name, content, full());
  layer.time = { ...newTime(time.start, time.length, time.track ?? 0), ...time };
  return layer;
}

const key = (at: number, values: Partial<MotionKey> = {}): MotionKey => ({
  at,
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  opacity: 1,
  ease: 'smooth',
  ...values,
});

function title(): Layer {
  const content = textContent({ text: 'GIANT VS HERO', font: 'Arial Black', bold: true, size: 170, color: '#fff3d6' });
  const layer = clip('title', 'Title', content, {
    start: 0.5,
    length: 3.5,
    track: 1,
    enter: { type: 'rise', length: 0.5 },
    leave: { type: 'fade', length: 0.4 },
    keys: [key(0, { x: -50 }), key(3.5, { x: 50, scale: 1.08 })],
  });
  layer.placement = placed(960, 880, content.width, content.height);
  return layer;
}

function sparks(): Layer {
  const layer = clip('sparks', 'Sparks', { type: 'image', file: 'layers/sparks.png', width: 900, height: 600 }, {
    start: 12.8,
    length: 2.4,
    track: 1,
    enter: { type: 'fade', length: 0.2 },
    leave: { type: 'fade', length: 0.5 },
    keys: [key(0, { scale: 0.5 }), key(0.5, { scale: 1.2, ease: 'out' }), key(2.4, { scale: 1.5, y: 120, rotation: 14 })],
  });
  layer.placement = placed(960, 480, 900, 600);
  layer.blend = 'screen';
  return layer;
}

/** The video in the order the agent would build it. */
function videoClips(): Layer[] {
  const swing = clip('shot-swing', 'Swing', recording('swing'), {
    start: 8.5,
    length: 4,
    enter: { type: 'fade', length: 0.6 },
  });
  swing.effects.push(effect('swing-color', 'color', { temperature: 0.3, contrast: 1.2 }));
  return [
    clip('shot-charge', 'Charge', recording('charge'), { start: 0, length: 4.5 }),
    clip('shot-rises', 'Golem rises', recording('rises'), { start: 4.5, length: 4 }),
    swing,
    clip('shot-impact', 'Impact', recording('impact'), { start: 12.5, length: 3.5, enter: { type: 'slideLeft', length: 0.5 } }),
    clip('shot-after', 'Aftermath', recording('after'), { start: 16.5, length: 3.5, enter: { type: 'fade', length: 0.6 } }),
    title(),
    sparks(),
    clip('music', 'Battle beat', sound('beat'), { start: 0, length: 20, volume: 0.7, fadeIn: 1, fadeOut: 2 }),
    clip('hit', 'Hit', sound('hit'), { start: 12.8, length: 0.9, track: 1 }),
  ];
}

export function videoCreative(base: Omit<Creative, 'id' | 'chatId' | 'name' | 'brief' | 'format' | 'status' | 'createdAt' | 'frame' | 'revision' | 'subjects' | 'checks' | 'steps' | 'milestones'>, now: number, empty: boolean): Creative {
  const picture = emptyPicture();
  if (!empty) picture.layers.push(...videoClips());
  return {
    ...base,
    kind: 'video',
    scene: false,
    id: videoId,
    chatId: 'chat-video',
    name: 'Golem fight video',
    brief: 'A 20 second video of @Hero charging the giant @Golem.',
    format: { id: 'video-wide', label: 'Video 16:9', width: 1920, height: 1080, fps: 30 },
    status: 'working',
    now: empty ? 'Rendering the first shot' : 'Matching the cuts to the beat',
    createdAt: now - 8 * 60_000,
    picture,
    frame: empty ? undefined : 's5',
    revision: empty ? 0 : 6,
    subjects: [],
    checks: [],
    steps: empty ? [] : [
      { id: 'video-step-0', label: 'Rendered five shots', at: now - 240_000 },
      { id: 'video-step-1', label: 'Added the title and the music', at: now - 120_000 },
    ],
    milestones: [],
  };
}

export interface VideoAgentHost {
  chat: ChatMock;
  send(push: CreativePush): void;
  /** Applies the agent's changes and tells the screen, like the engine. Throws when the user protects something. */
  work(creative: Creative, label: string, changes: PictureChange[]): void;
  changed(creative: Creative): void;
}

const wait = (delay: number) => new Promise<void>(resolve => {
  window.setTimeout(resolve, delay);
});

/** The preview of a clip being made: its own strip when it is a recording, else a slow zoom into the picture. */
async function thumbnails(address: string, tiles: number): Promise<(done: number) => string> {
  const image = new Image();
  image.src = address;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 90;
  const context = canvas.getContext('2d')!;
  return done => {
    if (tiles > 1) {
      const tile = Math.min(tiles - 1, Math.floor(done * tiles));
      context.drawImage(image, tile * 160, 0, 160, 90, 0, 0, 160, 90);
    } else {
      const zoom = 1 + done * 0.3;
      context.drawImage(image, 80 - 80 * zoom, 45 - 45 * zoom, 160 * zoom, 90 * zoom);
    }
    return canvas.toDataURL('image/jpeg', 0.8);
  };
}

/** Shows a clip filling in on the timeline, then lands it. */
async function make(host: VideoAgentHost, creative: Creative, layer: Layer, label: string, picture: string): Promise<void> {
  const strip = layer.content.type === 'video' ? videoMedia[layer.content.file]?.strip : undefined;
  const draw = layer.content.type === 'audio' ? undefined
    : await thumbnails(strip ? `/dev/creatives/video/${creative.id}/${strip.file}` : picture, strip?.count ?? 1);
  const entry: ClipInMaking = {
    id: layer.id,
    name: layer.name,
    label: 'Rendering',
    ...(layer.content.type === 'audio' ? { sound: true } : {}),
    time: { start: layer.time!.start, length: layer.time!.length, track: layer.time!.track },
  };
  creative.now = `Rendering ${layer.name}`;
  host.changed(creative);
  for (let step = 0; step <= 16; step += 1) {
    const done = step / 16;
    host.send({ type: 'creativeMaking', id: creative.id, clips: [{ ...entry, done, ...(draw ? { frame: draw(done) } : {}) }] });
    await wait(220);
  }
  try {
    host.work(creative, label, [{ do: 'add', layer }]);
  } finally {
    host.send({ type: 'creativeMaking', id: creative.id, clips: [] });
  }
}

/** Keeps working on the video for as long as the page lives. */
export async function runVideoAgent(host: VideoAgentHost, find: () => Creative | undefined, building: boolean): Promise<void> {
  const attempt = async (step: (creative: Creative) => void | Promise<void>) => {
    const creative = find();
    if (!creative || creative.status !== 'working') return;
    try {
      await step(creative);
    } catch {
      // The user set this by hand, or took the clip away. The agent leaves it and goes on.
    }
  };
  if (building) {
    await attempt(async creative => {
      await wait(2_000);
      host.chat.start(creative, { title: 'Creative style' });
      await wait(2_500);
      host.chat.say(creative, 'I\'ll record the fight from three angles, then cut it to the music.');
      await wait(2_500);
      host.chat.start(creative, { title: 'Read', kind: 'read', detail: 'models/golem.png' });
      await wait(3_000);
      host.chat.start(creative, { title: 'ffmpeg', kind: 'shell' });
      await wait(3_000);
    });
    for (const layer of videoClips()) {
      await attempt(creative => make(host, creative, layer, `Added ${layer.name}`, layer.content.type === 'video' ? s5 : s1));
      await wait(600);
    }
  }
  const values = (creative: Creative, id: string) => creative.picture!.layers.find(layer => layer.id === id);
  for (let round = 0; ; round += 1) {
    const back = round % 2 === 1;
    await wait(6_000);
    await attempt(creative => host.work(creative, back ? 'Let the impact run longer' : 'Trimmed the impact', [
      { do: 'set', layer: 'shot-impact', values: { time: { length: back ? 3.5 : 2.9 } } },
    ]));
    await wait(5_000);
    await attempt(creative => host.work(creative, back ? 'Brought the music up' : 'Lowered the music', [
      { do: 'set', layer: 'music', values: { time: { volume: back ? 0.7 : 0.4 } } },
    ]));
    await wait(5_000);
    await attempt(creative => {
      const layer = values(creative, 'title');
      if (!layer) return;
      host.work(creative, 'Moved the title', [{ do: 'set', layer: 'title', values: { placement: { y: back ? 880 : 200 } } }]);
    });
    await wait(5_000);
    await attempt(async creative => {
      if (values(creative, 'shot-victory')) {
        host.work(creative, 'Dropped the extra ending', [{ do: 'remove', layer: 'shot-victory' }]);
        return;
      }
      const victory = clip('shot-victory', 'Victory', recording('after'), { start: 20, length: 3, enter: { type: 'fade', length: 0.5 } });
      await make(host, creative, victory, 'Added a victory shot', c1);
    });
  }
}
